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
    .map(word => word.trim()).filter(word => word && word.length <= 64).slice(0, 20);
  const transcription = { model, languages: ['ja'], delay: 'low' };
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

// Final events can arrive out of order. The ordered data channel reports the
// commits in speaking order, so use them to release completed turns.
function transcriptEvents(onPartial, onFinal, noteSpeech) {
  const commits = [];
  const turns = new Map();
  return event => {
    const id = event.item_id;
    if (!id) return;
    const turn = turns.get(id) ?? { text: '' };
    switch (event.type) {
      case 'input_audio_buffer.committed':
        commits.push(id);
        break;
      case 'conversation.item.input_audio_transcription.delta':
        turn.text += event.delta;
        if (!commits.includes(id)) noteSpeech();
        break;
      case 'conversation.item.input_audio_transcription.completed':
        turn.final = event.transcript.trim();
        break;
      default:
        return;
    }
    turns.set(id, turn);
    while (commits.length && turns.get(commits[0]).final !== undefined) {
      const next = commits.shift();
      const { final } = turns.get(next);
      turns.delete(next);
      if (final) onFinal(final);
    }
    onPartial(Array.from(turns.values(), item => item.final ?? item.text).join(''));
  };
}

// gpt-live-transcribe does not support server VAD. End a turn on a pause
// or split continuous speech so translations don't wait for a long monologue.
function detectTurns(stream, context, channel, fail, video) {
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
    if (silent && now - opened < 15) return;
    if (!silent && now - lastVoice < pause && now - firstVoice < limit) return;
    try {
      const type = silent ? 'input_audio_buffer.clear' : 'input_audio_buffer.commit';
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
  stream, audioContext, apiKey, keywords = [], source = 'meet', onPartial, onFinal, onError, signal,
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
      channel.onopen = () => {
        if (controller.signal.aborted) return;
        clearTimeout(timeout);
        try {
          detector = detectTurns(stream, audioContext, channel, fail, source === 'video');
          resolve(stop);
        } catch {
          fail(new Error('Kiku couldn’t analyze the audio from this tab.'));
        }
      };
      const receive = transcriptEvents(onPartial, onFinal, () => detector?.noteSpeech());
      channel.onmessage = ({ data }) => {
        if (controller.signal.aborted) return;
        try {
          const event = JSON.parse(data);
          if (event.type === 'error' || event.type === 'conversation.item.input_audio_transcription.failed') {
            fail();
          } else {
            receive(event);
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
