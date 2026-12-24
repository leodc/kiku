import { containsSecret, redactPartial, redactSecrets } from './secrets.js';

const model = 'gpt-live-transcribe';
const interrupted = 'Transcription was interrupted. Start listening again.';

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
function transcriptEvents({ apiKey, onPartial, onFinal, onItem, onPause }, noteSpeech) {
  const unacknowledged = [];
  const commits = [];
  const items = new Map();
  // Keep only the item IDs for replay protection after a commit drains.
  const finished = new Set();
  let latest;

  function commit() {
    latest = {};
    unacknowledged.push(latest);
  }

  // A pause belongs to the audio that preceded it, even if that commit
  // hasn't been acknowledged or its transcript hasn't finished yet.
  function pause() {
    if (latest && !latest.done) latest.pause = true;
    else onPause?.();
  }

  function receive(event) {
    const id = event.item_id;
    const speaker = redactSecrets(event.speaker, apiKey);
    if (!id || finished.has(id)) return;
    const item = items.get(id) ?? { id, text: '', segments: [], events: new Set() };
    if (event.event_id && item.events.has(event.event_id)) return;
    switch (event.type) {
      case 'input_audio_buffer.committed':
        if (item.commit) return;
        if (!unacknowledged.length) commit();
        item.commit = unacknowledged.shift();
        commits.push(item);
        break;
      case 'conversation.item.input_audio_transcription.delta':
        if (item.final !== undefined || !event.delta) return;
        item.text += event.delta;
        if (!item.commit && !unacknowledged.length) noteSpeech();
        break;
      case 'conversation.item.input_audio_transcription.segment':
        if (!speaker || !event.text?.trim()) return;
        item.segments.push({ start: event.start, speaker, text: redactSecrets(event.text.trim(), apiKey) });
        break;
      case 'conversation.item.input_audio_transcription.completed':
        if (item.final !== undefined) return;
        item.final = redactSecrets(event.transcript.trim(), apiKey);
        if (speaker) item.speaker = speaker;
        break;
      default:
        return;
    }
    if (event.event_id) item.events.add(event.event_id);
    item.speaker ??= speaker;
    items.set(id, item);

    while (commits.length && commits[0].final !== undefined) {
      const next = commits.shift();
      items.delete(next.id);
      finished.add(next.id);
      if (onItem) {
        for (const part of finalItems(next)) onItem(part);
      }
      if (next.final) onFinal?.(next.final);
      next.commit.done = true;
      if (next.commit.pause) onPause?.();
    }

    // Only the first unresolved item can update the active meeting card.
    const head = commits[0] ?? items.values().next().value;
    if (onItem && head?.text && head.final === undefined) {
      const text = redactPartial(head.text, apiKey);
      if (text && text !== head.preview) {
        head.preview = text;
        onItem({ id: head.id, text, final: false, speaker: head.speaker });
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

  return { receive, commit, pause };
}

// gpt-live-transcribe does not support server VAD. Commit short buffers
// for fast transcription, but report sustained silence separately.
function detectTurns(stream, context, channel, fail, video, events) {
  const pause = video ? 0.3 : 0.35;
  const limit = video ? 3 : 4;
  const analyser = context.createAnalyser();
  analyser.fftSize = 2048;
  const source = context.createMediaStreamSource(stream);
  source.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  let opened = context.currentTime;
  let firstVoice, lastVoice;

  function noteSpeech() {
    firstVoice ??= context.currentTime;
    lastVoice = context.currentTime;
  }

  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    let power = 0;
    for (const sample of samples) power += sample * sample;
    if (Math.sqrt(power / samples.length) >= 0.005) noteSpeech();

    const now = context.currentTime;
    const silent = firstVoice === undefined;
    if (!video && silent && lastVoice !== undefined && now - lastVoice >= 1.2) {
      events.pause();
      lastVoice = undefined;
    }
    if (silent && now - opened < 15) return;
    if (!silent && now - lastVoice < pause && now - firstVoice < limit) return;
    try {
      const type = silent ? 'input_audio_buffer.clear' : 'input_audio_buffer.commit';
      if (!silent) events.commit();
      channel.send(JSON.stringify({ type }));
      opened = now;
      firstVoice = undefined;
    } catch {
      fail();
    }
  }, 50);

  return {
    // Transcription deltas lag behind the audio. A late word must not
    // restart the pause timer when the analyser already detected speech.
    noteSpeech() {
      if (firstVoice === undefined) noteSpeech();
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
  onPartial, onFinal, onItem, onPause, onError, signal,
}) {
  signal?.throwIfAborted();
  const [track] = stream.getAudioTracks();
  if (!track || track.readyState === 'ended') throw new Error('No audio is available from this tab.');

  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    let peer, channel, detector, disconnectTimer;
    const timeout = setTimeout(() => fail(new Error('The connection to OpenAI timed out.')), 20000);

    function stop() {
      if (controller.signal.aborted) return;
      signal?.removeEventListener('abort', cancel);
      controller.abort();
      clearTimeout(timeout);
      clearTimeout(disconnectTimer);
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
      const events = transcriptEvents({ apiKey, onPartial, onFinal, onItem, onPause }, () => detector?.noteSpeech());
      channel.onopen = () => {
        if (controller.signal.aborted) return;
        clearTimeout(timeout);
        try {
          detector = detectTurns(stream, audioContext, channel, fail, source === 'video', events);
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
            events.receive(event);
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
