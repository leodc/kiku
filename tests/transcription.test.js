import assert from 'node:assert/strict';
import test from 'node:test';
import { startTranscription } from '../extension/lib/transcription.js';

function setup(t) {
  const sent = [], partial = [], final = [], errors = [];
  const controller = new AbortController();
  const track = { readyState: 'live', stop: t.mock.fn() };
  const stream = { getAudioTracks: () => [track] };
  const channel = {
    send: data => sent.push(JSON.parse(data).type),
    close: t.mock.fn(() => channel.onclose()),
  };
  const peer = {
    addTrack: t.mock.fn(),
    createDataChannel: t.mock.fn(() => channel),
    createOffer: async () => ({ type: 'offer', sdp: 'offer-sdp' }),
    setLocalDescription: t.mock.fn(),
    setRemoteDescription: t.mock.fn(() => channel.onopen()),
    close: t.mock.fn(),
  };
  const source = { connect() {}, disconnect: t.mock.fn() };
  const analyser = { volume: 0, getFloatTimeDomainData(samples) { samples.fill(this.volume); } };
  const audioContext = {
    currentTime: 0,
    createAnalyser: () => analyser,
    createMediaStreamSource: () => source,
  };
  const interval = t.mock.method(globalThis, 'setInterval', () => 123);
  const clear = t.mock.method(globalThis, 'clearInterval', () => {});
  const http = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/client_secrets')) {
      return Response.json({ value: 'short-lived', ...JSON.parse(options.body) });
    }
    return new Response('answer-sdp');
  });
  globalThis.RTCPeerConnection = class { constructor() { return peer; } };
  t.after(() => {
    controller.abort();
    delete globalThis.RTCPeerConnection;
  });

  const start = options => startTranscription({
    stream, audioContext, apiKey: 'private', signal: controller.signal,
    onPartial: value => partial.push(value),
    onFinal: value => final.push(value),
    onError: error => errors.push(error),
    ...options,
  });
  const emit = (type, id, fields = {}) => channel.onmessage({
    data: JSON.stringify({ type, item_id: id, ...fields }),
  });
  const tick = (time, volume = 0) => {
    audioContext.currentTime = time;
    analyser.volume = volume;
    interval.mock.calls[0].arguments[0]();
  };
  return {
    start, emit, tick, sent, partial, final, errors, peer, channel, stream,
    http, controller, source, clear, track,
  };
}

test('opens a Japanese transcription session with an ephemeral WebRTC credential', async t => {
  const f = setup(t);
  const stop = await f.start({ keywords: ['玲央', ' <token>', 'too\nlong', ' DEV-23 ', ''] });
  const [[auth, request], [call, offer]] = f.http.mock.calls.map(c => c.arguments);
  assert.equal(auth, 'https://api.openai.com/v1/realtime/client_secrets');
  assert.equal(request.headers.Authorization, 'Bearer private');
  assert.equal(request.redirect, 'error');
  assert.deepEqual(JSON.parse(request.body).session, {
    type: 'transcription',
    audio: {
      input: {
        transcription: { model: 'gpt-live-transcribe', languages: ['ja'], delay: 'low', keywords: ['玲央', 'DEV-23'] },
        turn_detection: null,
      },
    },
  });
  assert.equal(call, 'https://api.openai.com/v1/realtime/calls');
  assert.equal(offer.headers.Authorization, 'Bearer short-lived');
  assert.equal(offer.headers['Content-Type'], 'application/sdp');
  assert.equal(offer.body, 'offer-sdp');
  assert.deepEqual(f.peer.addTrack.mock.calls[0].arguments, [f.track, f.stream]);
  assert.deepEqual(f.peer.createDataChannel.mock.calls[0].arguments, ['oai-events']);
  assert.deepEqual(f.peer.setRemoteDescription.mock.calls[0].arguments, [{ type: 'answer', sdp: 'answer-sdp' }]);
  stop();
  stop();
  f.emit('error');
  assert.deepEqual(f.errors, []);
  assert.equal(f.source.disconnect.mock.callCount(), 1);
  assert.equal(f.peer.close.mock.callCount(), 1);
  assert.equal(f.track.stop.mock.callCount(), 0);
  assert.deepEqual(f.clear.mock.calls[0].arguments, [123]);
});

for (const [source, pause, limit] of [['meet', 0.35, 4], ['video', 0.3, 3]]) {
  test(source + ' ends a turn promptly and bounds continuous speech', async t => {
    const f = setup(t);
    await f.start({ source, keywords: ['Private'] });
    const request = JSON.parse(f.http.mock.calls[0].arguments[1].body);
    const transcription = request.session.audio.input.transcription;
    assert.equal(transcription.delay, 'low');
    assert.deepEqual(transcription.keywords, source === 'video' ? undefined : ['Private']);
    f.tick(1);
    f.tick(2, 0.07);
    f.tick(2.2);
    f.tick(2.25, 0.03);
    f.tick(2.25 + pause - 0.01);
    f.emit('conversation.item.input_audio_transcription.delta', 'a', { delta: '朝' });
    assert.deepEqual(f.sent, []);
    f.tick(2.25 + pause + 0.01);
    assert.deepEqual(f.sent, ['input_audio_buffer.commit']);
    f.tick(4, 0.1);
    f.tick(4 + limit - 0.01, 0.1);
    assert.equal(f.sent.length, 1);
    f.tick(4 + limit + 0.01, 0.1);
    f.tick(4 + limit + 16);
    assert.deepEqual(f.sent, ['input_audio_buffer.commit', 'input_audio_buffer.commit', 'input_audio_buffer.clear']);
  });
}

test('uses deltas for quiet speech, joins partial text and orders out-of-sequence completions', async t => {
  const f = setup(t);
  await f.start();
  const delta = 'conversation.item.input_audio_transcription.delta';
  const complete = 'conversation.item.input_audio_transcription.completed';
  f.emit(delta, 'a', { delta: 'おは' });
  f.emit(delta, 'a', { delta: 'よう' });
  assert.equal(f.partial.at(-1), 'おはよう');
  f.tick(0.6);
  assert.deepEqual(f.sent, ['input_audio_buffer.commit']);
  f.emit('input_audio_buffer.committed', 'a');
  f.emit('input_audio_buffer.committed', 'b');
  f.emit(complete, 'b', { transcript: '元気？' });
  assert.deepEqual(f.final, []);
  f.emit(complete, 'a', { transcript: ' おはよう。' });
  f.emit(complete, 'c', { transcript: ' ' });
  f.emit('input_audio_buffer.committed', 'c');
  assert.deepEqual(f.final, ['おはよう。', '元気？']);
  assert.equal(f.partial.at(-1), '');
});

test('aborting startup cancels the HTTP request and never signals a fatal error', async t => {
  const f = setup(t);
  const pending = f.start();
  f.controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(f.http.mock.callCount(), 1);
  assert.equal(f.http.mock.calls[0].arguments[1].signal.aborted, true);
  assert.equal(f.peer.close.mock.callCount(), 1);
  assert.deepEqual(f.errors, []);
});

test('does not expose secrets in HTTP or data channel failures', async t => {
  const f = setup(t);
  f.http.mock.mockImplementationOnce(async () => new Response('private', { status: 401 }));
  await assert.rejects(f.start(), error => /API key/.test(error.message) && !error.message.includes('private'));
  assert.equal(f.http.mock.callCount(), 1);
  assert.deepEqual(f.errors, []);
  await f.start();
  f.emit('error', 'x', { error: { message: 'private' } });
  f.channel.onerror();
  assert.equal(f.errors.length, 1);
  assert.doesNotMatch(f.errors[0].message, /private/);
  assert.equal(f.peer.close.mock.callCount(), 2);
});
