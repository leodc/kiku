import assert from 'node:assert/strict';
import test from 'node:test';
import { conversation } from '../extension/lib/conversation.js';
import { joinSpeech, startTranscription } from '../extension/lib/transcription.js';

test('joins split times and numbers without removing ordinary word spacing', () => {
  assert.equal(joinSpeech('Meet at 10:', '30 AM'), 'Meet at 10:30 AM');
  assert.equal(joinSpeech('Cost: 1,', '250 pesos'), 'Cost: 1,250 pesos');
  assert.equal(joinSpeech('Version 2.', '5'), 'Version 2.5');
  assert.equal(joinSpeech('Total:', '250'), 'Total: 250');
  assert.equal(joinSpeech('Page 1,', 'please'), 'Page 1, please');
});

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

test('opens an automatic transcription session with an ephemeral WebRTC credential', async t => {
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
        transcription: { model: 'gpt-live-transcribe', delay: 'low', keywords: ['玲央', 'DEV-23'] },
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
    assert.ok(!('languages' in transcription) && !('language' in transcription));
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

const committed = 'input_audio_buffer.committed';
const delta = 'conversation.item.input_audio_transcription.delta';
const segment = 'conversation.item.input_audio_transcription.segment';
const completed = 'conversation.item.input_audio_transcription.completed';

test('a missing audio acknowledgement stops a connected session even with early text', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = setup(t);
  await f.start();
  f.tick(0, 0.1);
  f.tick(0.4);
  t.mock.timers.tick(9_999);
  f.emit(completed, 'a', { transcript: 'Early.' });
  assert.deepEqual(f.errors, []);
  t.mock.timers.tick(1);
  f.emit(committed, 'a');
  t.mock.timers.tick(60_000);
  assert.deepEqual(f.final, []);
  assert.equal(f.errors.length, 1);
  assert.match(f.errors[0].message, /stalled/);
  assert.equal(f.peer.close.mock.callCount(), 1);
  assert.equal(f.channel.close.mock.callCount(), 1);
  assert.equal(f.source.disconnect.mock.callCount(), 1);
  assert.equal(f.clear.mock.callCount(), 1);
});

test('later results and repeated acknowledgements cannot hide a missing final transcript', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = setup(t);
  await f.start({ source: 'video' });
  f.tick(0, 0.1);
  f.tick(0.4);
  t.mock.timers.tick(9_000);
  f.emit(committed, 'a');
  t.mock.timers.tick(19_999);
  f.emit(committed, 'a');
  f.emit(delta, 'a', { delta: 'Never finished' });
  f.emit(committed, 'b');
  f.emit(completed, 'b', { transcript: 'Later.' });
  assert.deepEqual(f.errors, []);
  t.mock.timers.tick(1);
  f.emit(completed, 'a', { transcript: 'Too late.' });
  assert.deepEqual(f.final, []);
  assert.equal(f.errors.length, 1);
  assert.match(f.errors[0].message, /stalled/);
  assert.equal(f.peer.close.mock.callCount(), 1);
});

test('silence, empty corrections and completed buffers leave no active deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = setup(t);
  await f.start();
  for (let time = 15; time <= 120; time += 15) {
    f.tick(time);
    t.mock.timers.tick(15_000);
  }
  assert.deepEqual(f.sent, Array(8).fill('input_audio_buffer.clear'));
  f.tick(121, 0.1);
  f.tick(121.4);
  f.emit(committed, 'a');
  f.emit(completed, 'b', { transcript: 'Ready.' });
  f.emit(committed, 'b');
  t.mock.timers.tick(19_999);
  f.emit(completed, 'a', { transcript: '' });
  t.mock.timers.tick(60_000);
  assert.deepEqual(f.final, ['Ready.']);
  assert.deepEqual(f.errors, []);
  assert.equal(f.peer.close.mock.callCount(), 0);
});

test('an orphaned transcript expires even without a local speech detection', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = setup(t);
  await f.start();
  f.emit(completed, 'orphan', { transcript: 'Early.' });
  t.mock.timers.tick(29_999);
  assert.deepEqual(f.errors, []);
  t.mock.timers.tick(1);
  assert.equal(f.errors.length, 1);
  assert.match(f.errors[0].message, /stalled/);
});

test('aborting clears acknowledgement, final and early transcript timers and ignores late arrivals', async t => {
  const f = setup(t);
  const active = new Set();
  t.mock.method(globalThis, 'setTimeout', () => {
    const handle = {};
    active.add(handle);
    return handle;
  });
  t.mock.method(globalThis, 'clearTimeout', handle => active.delete(handle));
  await f.start();
  f.emit(committed, 'a');
  f.tick(0, 0.1);
  f.tick(0.4);
  f.emit(delta, 'b', { delta: 'Later' });
  assert.equal(active.size, 3);
  f.controller.abort();
  f.emit(completed, 'a', { transcript: 'Done.' });
  assert.equal(active.size, 0);
  assert.deepEqual(f.final, []);
  assert.deepEqual(f.errors, []);
  assert.equal(f.peer.close.mock.callCount(), 1);
});

test('bounds both waiting results and unacknowledged audio before sending another commit', async t => {
  const f = setup(t);
  await f.start();
  for (let i = 0; i < 32; i++) {
    f.tick(i, 0.1);
    f.tick(i + 0.4);
    if (i < 16) f.emit(committed, 'a' + i);
  }
  assert.deepEqual(f.errors, []);
  f.tick(32, 0.1);
  f.tick(32.4);
  assert.equal(f.sent.length, 32);
  assert.equal(f.errors.length, 1);
  assert.match(f.errors[0].message, /keep up/);
  assert.equal(f.peer.close.mock.callCount(), 1);
});

test('bounds early transcripts even if no acknowledgements arrive', async t => {
  const f = setup(t);
  await f.start();
  for (let i = 0; i < 32; i++) f.emit(delta, 'a' + i, { delta: 'Hi' });
  assert.deepEqual(f.errors, []);
  f.emit(delta, 'overflow', { delta: 'Later' });
  assert.equal(f.errors.length, 1);
  assert.match(f.errors[0].message, /keep up/);
});

test('bounds accumulated event data for a single unfinished transcript', async t => {
  const f = setup(t);
  await f.start({ onPartial: undefined });
  f.emit(committed, 'a');
  const text = 'あ'.repeat(64 * 1024);
  for (let i = 0; i < 4; i++) f.emit(delta, 'a', { delta: text });
  assert.equal(f.errors.length, 1);
  assert.match(f.errors[0].message, /keep up/);
});

test('long sessions continue draining in order and ignore replays in the recent window', async t => {
  const f = setup(t);
  await f.start();
  for (let i = 0; i < 1030; i++) {
    f.emit(committed, 'a' + i);
    f.emit(completed, 'a' + i, { transcript: String(i) });
  }
  f.emit(committed, 'a6');
  f.emit(completed, 'a6', { transcript: 'Duplicate.' });
  assert.equal(f.final.length, 1030);
  assert.equal(f.final.at(-1), '1029');
  assert.deepEqual(f.errors, []);
});

test('quiet speech before a previous acknowledgement gets its own commit and original speaker', async t => {
  const f = setup(t);
  let speaker = 1;
  const items = [];
  await f.start({ getSpeaker: () => speaker, onItem: item => items.push(item) });
  f.tick(0, 0.1);
  f.tick(0.4);
  speaker = 2;
  f.tick(0.5);
  f.emit(delta, 'b', { delta: 'はい' });
  assert.deepEqual(items, [{ id: 'b', text: 'はい', final: false, speaker: undefined }]);
  speaker = 3;
  f.tick(0.9);
  assert.deepEqual(f.sent, ['input_audio_buffer.commit']);
  f.emit(committed, 'a');
  f.tick(0.95);
  assert.deepEqual(f.sent, ['input_audio_buffer.commit', 'input_audio_buffer.commit']);
  f.emit(committed, 'b');
  f.emit(completed, 'b', { transcript: 'はい。' });
  f.emit(completed, 'a', { transcript: 'いいですか？' });
  assert.deepEqual(items.filter(item => item.final).map(item => [item.text, item.speaker]),
    [['いいですか？', 1], ['はい。', 2]]);
  assert.deepEqual(f.errors, []);
});

test('a late delta for an already sent buffer never creates another commit', async t => {
  const f = setup(t);
  await f.start();
  f.tick(0, 0.1);
  f.tick(0.4);
  f.emit(delta, 'a', { delta: 'OK' });
  f.emit(committed, 'a');
  f.tick(1);
  f.emit(completed, 'a', { transcript: 'OK.' });
  f.tick(16);
  assert.deepEqual(f.sent, ['input_audio_buffer.commit', 'input_audio_buffer.clear']);
});

test('speaker numbers follow the audio through delayed acknowledgements, replay and reordered finals', async t => {
  const f = setup(t);
  const items = [];
  let speaker = 1;
  await f.start({ getSpeaker: () => speaker, onItem: item => items.push(item) });
  f.tick(0, 0.1);
  speaker = 2;
  f.tick(0.4);
  f.tick(0.5, 0.1);
  f.tick(0.9);
  speaker = 3;
  f.emit(delta, 'a', { delta: '昨日' });
  assert.deepEqual(items, [{ id: 'a', text: '昨日', final: false, speaker: undefined }]);
  f.emit(committed, 'a');
  assert.deepEqual(items.at(-1), { id: 'a', text: '昨日', final: false, speaker: 1 });
  f.emit(committed, 'a');
  f.emit(committed, 'b');
  f.emit(completed, 'b', { transcript: 'Got it.' });
  f.emit(completed, 'a', { transcript: '昨日です。' });
  f.emit(completed, 'a', { transcript: '昨日です。' });
  assert.deepEqual(items.map(({ text, speaker }) => [text, speaker]), [
    ['昨日', undefined], ['昨日', 1], ['昨日です。', 1], ['Got it.', 2],
  ]);
  assert.deepEqual(f.errors, []);
});

test('a sustained switch cuts continuous audio but a brief flicker does not', async t => {
  const f = setup(t);
  const items = [];
  let speaker = 4;
  await f.start({ getSpeaker: () => speaker, onItem: item => items.push(item) });
  for (const time of [0, 0.05, 0.1, 0.15, 0.2]) f.tick(time, 0.1);
  speaker = 2;
  f.tick(0.25, 0.1);
  speaker = 4;
  f.tick(0.3, 0.1);
  speaker = 2;
  f.tick(0.35, 0.1);
  assert.deepEqual(f.sent, []);
  f.tick(0.4, 0.1);
  assert.deepEqual(f.sent, ['input_audio_buffer.commit']);
  f.tick(0.45, 0.1);
  f.tick(0.5, 0.1);
  f.tick(0.9);
  assert.equal(f.sent.length, 2);
  f.emit(committed, 'a');
  f.emit(committed, 'b');
  f.emit(completed, 'a', { transcript: 'それで' });
  f.emit(completed, 'b', { transcript: 'すみません' });
  assert.deepEqual(items.map(item => item.speaker), [4, 2]);
});

test('overlap after a buffer boundary keeps one corrected turn without a speaker', async t => {
  const f = setup(t);
  const turns = new Set();
  const translations = [];
  const chat = conversation({
    options: { source: 'meet', previews: false }, signal: f.controller.signal,
    onChange: turn => turns.add(turn),
    translate: async ({ text }) => {
      translations.push(text);
      return { translation: 'La reunión es el lunes.' };
    },
  });
  let speaker = 1;
  await f.start({ getSpeaker: () => speaker, onItem: chat.update, onPause: chat.closeTurn });
  f.tick(0, 0.1);
  f.tick(0.4);
  f.emit(committed, 'a');
  f.emit(completed, 'a', { transcript: 'The meeting is' });
  speaker = 2;
  f.tick(0.5, 0.1);
  f.emit(delta, 'b', { delta: 'on Tuesday.' });
  assert.deepEqual(translations, []);
  speaker = null;
  for (const time of [0.55, 0.6, 0.65]) f.tick(time, 0.1);
  f.tick(1.05);
  f.emit(committed, 'b');
  f.emit(completed, 'b', { transcript: 'on Monday.' });
  assert.deepEqual(f.errors, []);
  assert.deepEqual(translations, ['The meeting is on Monday.']);
  assert.deepEqual([...turns].map(turn => turn.speaker), [undefined]);
});

test('late evidence updates a partial, and ambiguous audio never borrows a later speaker', async t => {
  const f = setup(t);
  const items = [];
  let speaker = null;
  await f.start({ getSpeaker: () => speaker, onItem: item => items.push(item) });
  f.tick(0, 0.1);
  f.emit(delta, 'a', { delta: 'Yes' });
  speaker = 7;
  f.tick(0.05, 0.1);
  f.tick(0.1, 0.1);
  f.tick(0.5);
  f.emit(committed, 'a');
  f.emit(completed, 'a', { transcript: 'Yes.' });
  assert.deepEqual(items.map(({ text, speaker }) => [text, speaker]), [
    ['Yes', undefined], ['Yes', 7], ['Yes.', 7],
  ]);
  for (const [index, value] of [7, null, 'raw-name', 0, 10001, 1.5].entries()) {
    speaker = value;
    f.tick(1 + index * 0.05, 0.1);
  }
  speaker = 8;
  f.tick(1.7);
  f.emit(committed, 'b');
  f.emit(delta, 'b', { delta: 'OK' });
  f.emit(completed, 'b', { transcript: 'OK.' });
  assert.deepEqual(items.slice(3).map(item => item.speaker), [undefined, undefined]);
  assert.deepEqual(f.errors, []);
});

test('quiet speech and unsolicited commits each freeze a single speaker snapshot', async t => {
  const f = setup(t);
  const items = [];
  let speaker = 1;
  await f.start({ getSpeaker: () => speaker, onItem: item => items.push(item) });
  f.emit(delta, 'a', { delta: 'お' });
  speaker = 2;
  f.emit(delta, 'a', { delta: 'はよう' });
  f.emit(committed, 'a');
  f.emit(committed, 'b');
  speaker = 3;
  f.emit(completed, 'a', { transcript: 'おはよう。' });
  f.emit(completed, 'b', { transcript: 'Hello!' });
  assert.deepEqual(items.map(item => item.speaker), [1, 1, 1, 2]);
});

test('an unavailable Meet indicator preserves provider boundaries without inventing a local number', async t => {
  const f = setup(t);
  const items = [];
  await f.start({
    getSpeaker() { throw new Error('Meet unavailable'); },
    onItem: item => items.push(item),
  });
  f.tick(0, 0.1);
  f.tick(0.4);
  f.emit(committed, 'a');
  f.emit(segment, 'a', { text: 'Hey', speaker: 15, start: 0 });
  f.emit(segment, 'a', { text: 'Hi', speaker: 16, start: 0.4 });
  f.emit(completed, 'a', { transcript: 'Hey. Hi!' });
  assert.deepEqual(items.map(({ text, speaker }) => [text, speaker]), [['Hey.', '15'], ['Hi!', '16']]);
  assert.deepEqual(f.errors, []);
});

test('video never reads the meeting speaker', async t => {
  const f = setup(t);
  const getSpeaker = t.mock.fn(() => 42);
  await f.start({ source: 'video', getSpeaker });
  f.tick(0, 0.1);
  f.tick(0.4);
  f.emit(committed, 'a');
  f.emit(completed, 'a', { transcript: 'Hello!' });
  assert.equal(getSpeaker.mock.callCount(), 0);
  assert.deepEqual(f.final, ['Hello!']);
});

test('meeting snapshots start before commit and a corrected final replaces all deltas once', async t => {
  const f = setup(t);
  const items = [];
  const stop = await f.start({ onPartial: undefined, onFinal: undefined, onItem: item => items.push(item) });
  f.emit(delta, 'a', { event_id: 'd1', delta: '昨日' });
  assert.deepEqual(items, [{ id: 'a', text: '昨日', final: false, speaker: undefined }]);
  f.emit(delta, 'a', { event_id: 'd1', delta: '昨日' });
  f.emit(delta, 'a', { event_id: 'd2', delta: 'の午後から', speaker: 'first guess' });
  f.emit(committed, 'a');
  f.emit(committed, 'a');
  f.emit(completed, 'a', { transcript: ' 昨夜です。 ', speaker: 'confirmed' });
  assert.equal(items.at(-1).speaker, 'confirmed');
  f.emit(completed, 'a', { transcript: '昨日' });
  f.emit(delta, 'a', { delta: '昨日' });
  f.emit(committed, 'a');
  assert.deepEqual(items.map(({ text, final }) => [text, final]), [
    ['昨日', false], ['昨日の午後から', false], ['昨夜です。', true],
  ]);
  stop();
  f.emit(delta, 'b', { delta: '次' });
  assert.equal(items.length, 3);
  assert.deepEqual(f.errors, []);
});

test('one session keeps Japanese, corrected English and Japanese in order without splitting English tokens', async t => {
  const f = setup(t);
  const items = [];
  await f.start({ onItem: ({ text, final }) => items.push([text, final]) });
  f.emit(committed, 'a');
  f.emit(completed, 'a', { transcript: '始めましょう。' });
  f.emit(committed, 'b');
  f.emit(delta, 'b', { delta: 'The dead' });
  f.emit(delta, 'b', { delta: 'line is Friday' });
  f.emit(committed, 'c');
  f.emit(completed, 'c', { transcript: 'わかりました。' });
  f.emit(completed, 'b', { transcript: 'The deadline is Monday.' });
  assert.deepEqual(items, [
    ['始めましょう。', true], ['The dead', false], ['The deadline is Friday', false],
    ['The deadline is Monday.', true], ['わかりました。', true],
  ]);
  assert.equal(f.http.mock.callCount(), 2);
  assert.deepEqual(f.errors, []);
});

test('meeting updates stay in commit order, including empty corrections and early completions', async t => {
  const f = setup(t);
  const items = [];
  await f.start({ onItem: ({ id, text, final }) => items.push([id, text, final]) });
  f.emit(committed, 'a');
  f.emit(delta, 'a', { delta: 'はい' });
  f.emit(committed, 'b');
  f.emit(delta, 'b', { delta: '私' });
  f.emit(delta, 'b', { delta: 'が' });
  f.emit(completed, 'c', { transcript: 'そうです。' });
  f.emit(committed, 'c');
  f.emit(delta, 'c', { delta: '古い' });
  assert.deepEqual(items, [['a', 'はい', false]]);
  f.emit(completed, 'a', { transcript: '  ' });
  assert.deepEqual(items, [['a', 'はい', false], ['a', '', true], ['b', '私が', false]]);
  f.emit(completed, 'b', { transcript: '私がやります。' });
  assert.deepEqual(items.slice(-2), [['b', '私がやります。', true], ['c', 'そうです。', true]]);
  assert.deepEqual(f.errors, []);
});

test('sustained silence is delivered between speakers even before the first commit is acknowledged', async t => {
  const f = setup(t);
  const events = [];
  await f.start({
    onItem: ({ text, speaker }) => events.push([text, speaker]),
    onPause: () => events.push('pause'),
  });
  f.tick(0, 0.1);
  f.tick(0.4);
  f.tick(1.21);
  f.tick(1.3, 0.1);
  f.tick(1.7);
  f.emit(committed, 'a');
  f.emit(committed, 'b');
  f.emit(completed, 'b', { transcript: '朝です。', speaker: 'two' });
  assert.deepEqual(events, []);
  f.emit(segment, 'a', { text: '昨日', speaker: 'one', start: 0 });
  f.emit(completed, 'a', { transcript: '昨日は' });
  assert.deepEqual(events, [['昨日は', 'one'], 'pause', ['朝です。', 'two']]);
  f.tick(2.51);
  f.tick(4);
  assert.deepEqual(events.slice(3), ['pause']);
  assert.deepEqual(f.errors, []);
});

test('short audio cuts do not signal a pause while speech continues', async t => {
  const f = setup(t);
  const onPause = t.mock.fn();
  await f.start({ onPause });
  f.tick(0, 0.1);
  f.tick(4.1, 0.1);
  f.emit(committed, 'a');
  f.emit(completed, 'a', { transcript: '昨日は' });
  f.tick(4.6, 0.1);
  f.tick(5);
  f.emit(committed, 'b');
  f.emit(completed, 'b', { transcript: '午後ではなく' });
  f.tick(5.75);
  assert.equal(onPause.mock.callCount(), 0);
  f.tick(5.85);
  assert.equal(onPause.mock.callCount(), 1);
});

test('speaker segments split corrected text only at aligned speaker changes without duplication', async t => {
  const f = setup(t);
  const items = [];
  await f.start({ onItem: item => items.push(item) });
  f.emit(committed, 'a');
  f.emit(segment, 'a', { text: 'どう', speaker: 'x', start: 0 });
  f.emit(segment, 'a', { text: 'ですか', speaker: 'x', start: 0.5 });
  f.emit(segment, 'a', { text: 'はい', speaker: 'y', start: 1.25 });
  f.emit(segment, 'a', { text: 'いいえ', speaker: 'z', start: 1.5 });
  f.emit(completed, 'a', { transcript: 'どうですか？ はい。' });
  assert.deepEqual(items.map(({ text, speaker }) => [text, speaker]), [['どうですか？', 'x'], ['はい。', 'y']]);
  assert.notEqual(items[0].id, items[1].id);
  assert.deepEqual(f.final, ['どうですか？ はい。']);
});

test('filters credentials from transcription hints and ordered partial and final captions', async t => {
  const f = setup(t);
  const apiKey = 'configured.offline';
  const other = 'sk-' + 'proj-synthetic_sample';
  const items = [];
  await f.start({ apiKey, keywords: [apiKey, '鍵' + other, 'ミナ', 'DEV-23'], onItem: item => items.push(item) });
  const [, init] = f.http.mock.calls[0].arguments;
  assert.equal(init.headers.Authorization, 'Bearer ' + apiKey);
  assert.deepEqual(JSON.parse(init.body).session.audio.input.transcription.keywords, ['ミナ', 'DEV-23']);
  f.emit(committed, 'a');
  f.emit(delta, 'a', { delta: '鍵sk-proj-' });
  f.emit(delta, 'a', { delta: 'synthetic_sampleとconfig' });
  f.emit(delta, 'a', { delta: 'ured.offline' });
  f.emit(completed, 'a', { transcript: '鍵' + other + 'と' + apiKey, speaker: apiKey });
  assert.doesNotMatch(JSON.stringify([items, f.partial, f.final]), /sk-|proj-|synthetic|config/);
  assert.equal(items.at(-1).speaker, '[redacted]');
  assert.equal(items.at(-1).text, '鍵[redacted]と[redacted]');
  assert.deepEqual(f.final, [items.at(-1).text]);
  assert.deepEqual(f.errors, []);
});

test('video previews add word spaces across audio items without breaking a word or exposing a split key', async t => {
  const f = setup(t);
  await f.start({ source: 'video' });
  f.emit(committed, 'one');
  f.emit(delta, 'one', { delta: 'Good morn' });
  f.emit(delta, 'one', { delta: 'ing,' });
  f.emit(committed, 'two');
  f.emit(delta, 'two', { delta: 'everyone' });
  assert.equal(f.partial.at(-1), 'Good morning, everyone');
  f.emit(completed, 'one', { transcript: 'Good morning,' });
  f.emit(completed, 'two', { transcript: 'everyone!' });
  f.emit(committed, 'three');
  f.emit(delta, 'three', { delta: 's' });
  f.emit(committed, 'four');
  f.emit(delta, 'four', { delta: 'k-proj-synthetic_sample' });
  assert.equal(f.partial.at(-1), '[redacted]');
});

test('redacts each video preview before joining adjacent items', async t => {
  const f = setup(t);
  await f.start({ source: 'video' });
  f.emit(committed, 'one');
  f.emit(delta, 'one', { delta: 'QA' });
  f.emit(committed, 'two');
  f.emit(delta, 'two', { delta: 'sk-proj-' });
  f.emit(delta, 'two', { delta: 'synthetic_sample' });
  assert.equal(f.partial.at(-1), 'QA[redacted]');
  assert.doesNotMatch(f.partial.join(' '), /sk-|proj-|synthetic/);
});
