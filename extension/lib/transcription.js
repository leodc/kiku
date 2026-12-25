import { speakerNumber } from './meet-speakers.js';
import { containsSecret, redactPartial, redactSecrets } from './secrets.js';

const model = 'gpt-live-transcribe';
const interrupted = 'Transcription was interrupted. Start listening again.';
const acknowledgementTimeout = 10_000;
const finalTimeout = 20_000;
const maxPending = 32;
const maxItemCharacters = 256 * 1024;
const replayWindow = 1024;

class ConnectionError extends Error {}

async function post(path, token, contentType, body, signal) {
  const response = await fetch(`https://api.openai.com/v1/realtime/${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': contentType },
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    body,
    signal,
  });
  if (response.ok) return response;
  // Never display the service's error body, which may echo part of a key.
  if (response.status === 401 || response.status === 403) {
    throw new ConnectionError('Check your OpenAI API key and your access to Realtime.');
  }
  if (response.status === 429) {
    throw new ConnectionError('Check your OpenAI account balance and rate limits.');
  }
  throw new ConnectionError(`OpenAI couldn’t start transcription (HTTP ${response.status}).`);
}

async function negotiate(peer, apiKey, keywords, signal) {
  const hints = keywords.filter(word => typeof word === 'string' && !/[<>\r\n]/.test(word))
    .map(word => word.trim())
    .filter(word => word && word.length <= 64 && !containsSecret(word, apiKey)).slice(0, 20);
  // Leave language hints unset so speakers can switch languages mid-session.
  const transcription = { model, delay: 'low' };
  if (hints.length) transcription.keywords = hints;
  const session = {
    type: 'transcription',
    audio: { input: { transcription, turn_detection: null } },
  };
  const response = await post('client_secrets', apiKey, 'application/json', JSON.stringify({ session }), signal);
  const secret = await response.json();
  if (!secret.value || secret.session?.type !== 'transcription' ||
      secret.session.audio?.input?.transcription?.model !== model) {
    throw new ConnectionError('OpenAI didn’t confirm the transcription session.');
  }

  signal.throwIfAborted();
  const offer = await peer.createOffer();
  await peer.setLocalDescription(offer);
  const answer = await post('calls', secret.value, 'application/sdp', offer.sdp, signal);
  const sdp = await answer.text();
  signal.throwIfAborted();
  await peer.setRemoteDescription({ type: 'answer', sdp });
}

// Only join distinct audio items. Deltas within an item can split a word.
export function joinSpeech(prefix, text) {
  // A buffer can end on the separator in a time, price or quantity.
  if (/\p{Nd}[,.:]$/u.test(prefix) && /^\p{Nd}/u.test(text)) return prefix + text;
  const space = /[\p{Script=Latin}\p{N}\p{M},.:;)”»]$/u.test(prefix) &&
    /^[\p{Script=Latin}\p{N}¿¡(“«]/u.test(text);
  return prefix + (space ? ' ' : '') + text;
}

// A labelled segment supplements the transcript. Split on a speaker change
// only where a segment matches the corrected text, never append both sources.
function finalItems({ id, final, speaker, segments }) {
  const parts = [{ id, speaker, start: 0 }];
  let cursor = 0;
  for (const segment of segments.sort((a, b) => a.start - b.start)) {
    const index = final.indexOf(segment.text, cursor);
    if (index < 0) continue;
    cursor = index + segment.text.length;
    if (!index) parts[0].speaker = segment.speaker;
    if (parts.at(-1).speaker !== segment.speaker) {
      parts.push({ id: `${id}:${index}`, speaker: segment.speaker, start: index });
    }
  }
  return parts.map(({ id, speaker, start }, i) => ({
    id, speaker, text: final.slice(start, parts[i + 1]?.start).trim(), final: true,
  }));
}

// The ordered channel acknowledges commits in speaking order. Transcripts
// may arrive before their acknowledgement or finish in a different order.
function transcriptEvents({ apiKey, onPartial, onFinal, onItem, onPause }, detector, fail) {
  const unacknowledged = [];
  const commits = [];
  const items = new Map();
  // Keep only the item IDs for replay protection after a commit drains.
  const finished = new Set();
  let latest;

  const expired = () => fail(new Error('Transcription stalled. Start listening again.'));
  const overloaded = () => fail(new Error('Kiku couldn’t keep up with transcription. Start listening again.'));

  function stop() {
    for (const audio of unacknowledged) clearTimeout(audio.timeout);
    for (const item of items.values()) clearTimeout(item.timeout);
    unacknowledged.length = commits.length = 0;
    items.clear();
    finished.clear();
    latest = undefined;
  }

  // Deadlines belong to individual buffers. A later result cannot hide a
  // missing earlier one, and silence alone never starts a deadline.
  function commit(speaker) {
    if (unacknowledged.length + commits.length >= maxPending) {
      overloaded();
      return false;
    }
    latest = { speaker, timeout: setTimeout(expired, acknowledgementTimeout) };
    unacknowledged.push(latest);
    return true;
  }

  // A pause belongs to the audio that preceded it, even if that commit
  // hasn't been acknowledged or its transcript hasn't finished yet.
  function pause() {
    if (latest && !latest.done) latest.pause = true;
    else onPause?.();
  }

  function receive(event, characters) {
    const id = event.item_id;
    // Keep provider identities in a separate namespace from local Meet numbers.
    const speaker = Number.isInteger(event.speaker) ? String(event.speaker) :
      typeof event.speaker === 'string' ? redactSecrets(event.speaker, apiKey) : undefined;
    if (!id || finished.has(id)) return;
    const item = items.get(id) ?? { id, text: '', segments: [], events: new Set(), characters: 0 };
    if (event.event_id && item.events.has(event.event_id)) return;
    switch (event.type) {
      case 'input_audio_buffer.committed':
        if (item.commit) return;
        if (!unacknowledged.length && !commit(detector()?.snapshot())) return;
        item.commit = unacknowledged.shift();
        clearTimeout(item.commit.timeout);
        clearTimeout(item.timeout);
        if (item.final === undefined) item.timeout = setTimeout(expired, finalTimeout);
        commits.push(item);
        break;
      case 'conversation.item.input_audio_transcription.delta':
        if (item.final !== undefined || !event.delta) return;
        if (!item.commit && !item.text) item.quietSample = detector()?.quietSample();
        item.text += event.delta;
        break;
      case 'conversation.item.input_audio_transcription.segment':
        if (!speaker || !event.text?.trim()) return;
        item.segments.push({ start: event.start, speaker, text: redactSecrets(event.text.trim(), apiKey) });
        break;
      case 'conversation.item.input_audio_transcription.completed':
        if (item.final !== undefined) return;
        item.final = redactSecrets(event.transcript.trim(), apiKey);
        if (item.commit) clearTimeout(item.timeout);
        if (speaker) item.speaker = speaker;
        break;
      default:
        return;
    }
    if (event.event_id) item.events.add(event.event_id);
    item.speaker ??= speaker;
    // An early transcript may never receive a matching acknowledgement.
    if (!item.commit && !items.has(id)) {
      item.timeout = setTimeout(expired, acknowledgementTimeout + finalTimeout);
    }
    item.characters += characters;
    items.set(id, item);
    if (items.size > maxPending || item.characters > maxItemCharacters) return overloaded();

    // A delta can belong to a buffer we already sent. Once its acknowledgement
    // identifies that buffer, any remaining quiet speech needs its own commit.
    if (!unacknowledged.length) {
      for (const pending of items.values()) {
        if (!pending.commit && pending.quietSample && pending.final === undefined) {
          detector()?.noteSpeech(pending.quietSample);
          break;
        }
      }
    }

    while (commits.length && commits[0].final !== undefined) {
      const next = commits.shift();
      items.delete(next.id);
      finished.add(next.id);
      if (finished.size > replayWindow) finished.delete(finished.values().next().value);
      if (onItem) {
        const parts = finalItems(next);
        // A single Meet indicator cannot label two distinct provider segments.
        if (parts.length === 1 && next.commit.speaker) parts[0].speaker = next.commit.speaker;
        for (const part of parts) onItem(part);
      }
      if (next.final) onFinal?.(next.final);
      next.commit.done = true;
      if (next.commit.pause) onPause?.();
    }

    // Only the first unresolved item can update the active meeting card.
    const head = commits[0] ?? items.values().next().value;
    if (onItem && head?.text && head.final === undefined) {
      const text = redactPartial(head.text, apiKey);
      // Until an acknowledgement identifies the buffer, the delta could be
      // from the next speaker. Show its text without guessing a Meet number.
      let speaker = head.speaker;
      if (head.commit) speaker = head.commit.speaker ?? speaker;
      else if (!unacknowledged.length) speaker = detector()?.speaker() ?? speaker;
      if (text && (text !== head.preview || speaker !== head.previewSpeaker)) {
        head.preview = text;
        head.previewSpeaker = speaker;
        onItem({ id: head.id, text, final: false, speaker });
      }
    }
    if (onPartial) {
      const parts = Array.from(items.values(), part => part.final ?? redactPartial(part.text, apiKey));
      // Check for secrets spanning two items before inserting word spaces.
      const raw = parts.join('');
      const safe = redactPartial(raw, apiKey);
      onPartial(safe === raw ? parts.reduce(joinSpeech, '') : safe);
    }
  }

  return { receive, commit, pause, stop };
}

// gpt-live-transcribe does not support server VAD. Commit short buffers
// for fast transcription, but report sustained silence separately.
function detectTurns(stream, context, channel, fail, video, events, getSpeaker) {
  const pause = video ? 0.3 : 0.35;
  const limit = video ? 3 : 4;
  const analyser = context.createAnalyser();
  analyser.fftSize = 2048;
  const source = context.createMediaStreamSource(stream);
  source.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  let opened = context.currentTime;
  let firstVoice, lastVoice;

  // Vote only while the tab is audible. Count ambiguous frames in the
  // denominator so overlap or a stale indicator can't win by default.
  const votes = new Map();
  let voiced = 0;
  let leader, challenger;

  function readSpeaker() {
    if (video || !getSpeaker) return;
    try {
      return speakerNumber(getSpeaker());
    } catch {
      // Losing access to Meet metadata must not interrupt transcription.
      return undefined;
    }
  }

  function speaker() {
    if (!voiced) return leader;
    return (votes.get(leader) ?? 0) * 3 >= voiced * 2 ? leader : undefined;
  }

  function sampleSpeaker() {
    const current = readSpeaker();
    if (!voiced) leader = undefined;
    voiced++;
    // Require two consecutive voiced samples of the new speaker and
    // enough audio to commit. A flickering tile shouldn't fragment a turn.
    const changed = current && leader && current !== leader;
    const cut = changed && current === challenger && context.currentTime - firstVoice >= 0.15;
    challenger = changed ? current : undefined;
    if (current) {
      votes.set(current, (votes.get(current) ?? 0) + 1);
      if (!leader || votes.get(current) > votes.get(leader)) leader = current;
    }
    return cut;
  }

  function snapshot() {
    const number = firstVoice === undefined ? readSpeaker() : speaker();
    firstVoice = leader = challenger = undefined;
    voiced = 0;
    votes.clear();
    return number;
  }

  function noteSpeech() {
    firstVoice ??= context.currentTime;
    lastVoice = context.currentTime;
  }

  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    let power = 0;
    for (const sample of samples) power += sample * sample;
    let changed = false;
    if (Math.sqrt(power / samples.length) >= 0.005) {
      noteSpeech();
      if (!video && getSpeaker) changed = sampleSpeaker();
    } else {
      challenger = undefined;
    }

    const now = context.currentTime;
    const silent = firstVoice === undefined;
    if (!video && silent && lastVoice !== undefined && now - lastVoice >= 1.2) {
      events.pause();
      lastVoice = undefined;
    }
    if (silent && now - opened < 15) return;
    if (!silent && !changed && now - lastVoice < pause && now - firstVoice < limit) return;
    try {
      const type = silent ? 'input_audio_buffer.clear' : 'input_audio_buffer.commit';
      if (!silent && !events.commit(snapshot())) return;
      channel.send(JSON.stringify({ type }));
      opened = now;
    } catch {
      fail();
    }
  }, 50);

  return {
    speaker, snapshot,
    quietSample: () => ({ time: context.currentTime, speaker: readSpeaker() }),
    // Transcription deltas lag behind the audio. A late word must not
    // restart the pause timer when the analyser already detected speech.
    noteSpeech(sample) {
      if (firstVoice === undefined) {
        leader = sample.speaker;
        firstVoice = lastVoice = sample.time;
      }
    },
    stop() {
      clearInterval(timer);
      source.disconnect();
    },
  };
}

// The caller owns the tab's stream and playback context. Only tear down the
// WebRTC session and our analysis branch, never the shared playback graph.
export async function startTranscription({
  stream, audioContext, apiKey, keywords = [], source = 'meet',
  onPartial, onFinal, onItem, onPause, onError, signal, getSpeaker,
}) {
  signal?.throwIfAborted();
  const [track] = stream.getAudioTracks();
  if (!track || track.readyState === 'ended') throw new Error('No audio is available from this tab.');

  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    let peer, channel, detector, disconnectTimer;
    const events = transcriptEvents({ apiKey, onPartial, onFinal, onItem, onPause }, () => detector, fail);
    const timeout = setTimeout(() => fail(new Error('The connection to OpenAI timed out.')), 20000);

    function stop() {
      if (controller.signal.aborted) return;
      signal?.removeEventListener('abort', cancel);
      controller.abort();
      clearTimeout(timeout);
      clearTimeout(disconnectTimer);
      events.stop();
      detector?.stop();
      channel?.close();
      peer?.close();
    }

    function cancel() {
      stop();
      reject(signal.reason);
    }

    function fail(error = new Error(interrupted)) {
      if (controller.signal.aborted) return;
      stop();
      if (detector) onError(error);
      else reject(error);
    }

    signal?.addEventListener('abort', cancel, { once: true });
    try {
      peer = new RTCPeerConnection();
      peer.addTrack(track, stream);
      channel = peer.createDataChannel('oai-events');
      peer.onconnectionstatechange = () => {
        if (controller.signal.aborted) return;
        clearTimeout(disconnectTimer);
        if (peer.connectionState === 'disconnected') disconnectTimer = setTimeout(fail, 8000);
        if (['failed', 'closed'].includes(peer.connectionState)) fail();
      };
      channel.onclose = channel.onerror = () => fail();
      channel.onopen = () => {
        if (controller.signal.aborted) return;
        clearTimeout(timeout);
        try {
          detector = detectTurns(stream, audioContext, channel, fail, source === 'video', events, getSpeaker);
          resolve(stop);
        } catch {
          fail(new Error('Kiku couldn’t analyze the audio from this tab.'));
        }
      };
      channel.onmessage = ({ data }) => {
        if (controller.signal.aborted) return;
        try {
          const event = JSON.parse(data);
          if (event.type === 'error' || event.type === 'conversation.item.input_audio_transcription.failed') {
            fail();
          } else {
            events.receive(event, data.length);
          }
        } catch {
          fail();
        }
      };
      negotiate(peer, apiKey, source === 'video' ? [] : keywords, controller.signal).catch(error => {
        fail(error instanceof ConnectionError ? error : new Error('Kiku couldn’t reach OpenAI. Check your internet connection.'));
      });
    } catch {
      fail(new Error('Kiku couldn’t start WebRTC in this browser.'));
    }
  });
}
