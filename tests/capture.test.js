import assert from 'node:assert/strict';
import test from 'node:test';
import { captureTab } from '../extension/lib/capture.js';

function event() {
  const listeners = new Set();
  return {
    addListener: (fn) => listeners.add(fn),
    removeListener: (fn) => listeners.delete(fn),
    emit: (...args) => listeners.forEach((fn) => fn(...args)),
    count: () => listeners.size,
  };
}

function setup(t) {
  const tab = { id: 42, url: 'https://meet.google.com/abc-defg-hij' };
  const tabs = {
    query: t.mock.fn(async () => [tab]),
    onUpdated: event(),
    onRemoved: event(),
    onReplaced: event(),
  };
  const getMediaStreamId = t.mock.fn(async () => 'opaque-id');
  const track = Object.assign(new EventTarget(), { stop: t.mock.fn() });
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const getUserMedia = t.mock.fn(async () => stream);
  const analyser = { getFloatTimeDomainData: (samples) => samples.fill(0.5) };
  const source = { connect: t.mock.fn(), disconnect: t.mock.fn() };
  const context = {
    destination: {},
    state: 'suspended',
    createMediaStreamSource: t.mock.fn(() => source),
    createAnalyser: () => analyser,
    resume: async () => { context.state = 'running'; },
    close: t.mock.fn(async () => {}),
  };
  source.context = context;
  globalThis.chrome = { tabs, tabCapture: { getMediaStreamId } };
  globalThis.AudioContext = class { constructor() { return context; } };
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true, value: { mediaDevices: { getUserMedia } },
  });
  const controller = new AbortController();
  const onEnd = t.mock.fn();
  t.after(() => {
    controller.abort();
    delete globalThis.chrome;
    delete globalThis.AudioContext;
    delete globalThis.navigator;
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
  });
  const start = (options) => captureTab({ signal: controller.signal, onEnd, ...options });
  return { tab, tabs, getMediaStreamId, getUserMedia, track, stream, context, source, controller, onEnd, start };
}

test('missing tab access asks for the toolbar action without guessing the site', async t => {
  const f = setup(t);
  delete f.tab.url;
  for (const source of ['meet', 'video']) {
    await assert.rejects(f.start({ source }), error => {
      assert.match(error.message, /toolbar.*Extensions → Kiku/);
      assert.doesNotMatch(error.message, /HTTPS|Meet/);
      return true;
    });
  }
  f.tab.status = 'loading';
  await assert.rejects(f.start({ source: 'video' }), /finish loading/);
  f.tabs.query.mock.mockImplementationOnce(async () => { throw new Error('No window'); });
  await assert.rejects(f.start({ source: 'video' }), /Select a tab/);
  assert.equal(f.getMediaStreamId.mock.callCount(), 0);
});

test('only captures active, accessible HTTPS Meet tabs after loading', async (t) => {
  const { tab, start, getMediaStreamId } = setup(t);
  for (const url of [
    'https://meet.google.com.example.org/abc-defg-hij', 'http://meet.google.com/abc-defg-hij',
    'blob:https://meet.google.com/id', 'https://meet.google.com/', 'https://meet.google.com/landing',
    'https://meet.google.com/lookup/abc-defg-hij', 'https://meet.google.com/abc-defg-hij/details',
    'https://meet.google.com/a-b-' + 'c'.repeat(125),
  ]) {
    tab.url = url;
    await assert.rejects(start(), /click the Kiku icon/);
  }
  tab.url = 'https://meet.google.com/abc-defg-hij';
  tab.status = 'loading';
  await assert.rejects(start(), /finish loading/);
  assert.equal(getMediaStreamId.mock.callCount(), 0);
});

test('keeps the tab and room selected before model preparation', async t => {
  const f = setup(t);
  const expected = { tab: { id: f.tab.id }, selectedId: 'abc-defg-hij' };
  f.tab.id++;
  await assert.rejects(f.start({ expected }), /selected tab changed/);
  f.tab.id--;
  f.tab.url = 'https://meet.google.com/def-qrst-uvw';
  await assert.rejects(f.start({ expected }), /selected tab changed/);
  assert.equal(f.getMediaStreamId.mock.callCount(), 0);
});

test('exposes Meet metadata only from the validated tab while capture is running', async t => {
  const f = setup(t);
  f.tab.title = 'Meet - abc-defg-hij';
  const onMeetingTitle = t.mock.fn();
  const capture = await f.start({ onMeetingTitle });
  assert.deepEqual(capture.meetTab, { tabId: 42, room: 'abc-defg-hij' });
  const update = f.tabs.onUpdated.emit;
  update(41, { title: 'Another tab' }, f.tab);
  update(42, { title: 'Late title' }, f.tab);
  update(42, { title: 'Another room' }, { ...f.tab, url: 'https://meet.google.com/aaa-bbbb-ccc' });
  update(42, { title: 'After stop' }, f.tab);
  assert.deepEqual(onMeetingTitle.mock.calls.map(c => c.arguments), [
    ['Meet - abc-defg-hij', 'abc-defg-hij'], ['Late title', 'abc-defg-hij'],
  ]);
});

test('video never returns Meet metadata or a page title', async t => {
  const f = setup(t);
  f.tab.url = 'https://example.com/watch';
  f.tab.title = 'A private video';
  const onMeetingTitle = t.mock.fn();
  const capture = await f.start({ source: 'video', onMeetingTitle });
  f.tabs.onUpdated.emit(42, { title: 'New video title' }, f.tab);
  assert.equal(capture.meetTab, undefined);
  assert.equal(onMeetingTitle.mock.callCount(), 0);
});

test('accepts Meet room codes with account parameters and stops when the room changes', async t => {
  const f = setup(t);
  f.tab.url = 'https://meet.google.com/abc-mnop-xyz/?authuser=1';
  await f.start();
  f.tabs.onUpdated.emit(42, { url: 'https://meet.google.com/abc-mnop-xyz#chat' });
  assert.equal(f.track.stop.mock.callCount(), 0);
  f.tabs.onUpdated.emit(42, { url: 'https://meet.google.com/def-qrst-uvw' });
  assert.equal(f.onEnd.mock.callCount(), 1);
  assert.equal(f.track.stop.mock.callCount(), 1);
});

for (const [reason, change] of [
  ['selected tab changed', { id: 43 }],
  ['different room', { url: 'https://meet.google.com/def-qrst-uvw' }],
  ['access lost', { url: undefined }],
  ['pending navigation', { pendingUrl: 'https://example.org' }],
  ['page loading', { status: 'loading' }],
]) {
  test('rejects capture before WebRTC when ' + reason + ' during setup', async t => {
    const f = setup(t);
    f.context.resume = async () => {
      f.context.state = 'running';
      f.tabs.query.mock.mockImplementationOnce(async () => [{ ...f.tab, ...change }]);
    };
    await assert.rejects(f.start(), /tab changed or is unavailable/);
    assert.equal(f.track.stop.mock.callCount(), 1);
    assert.equal(f.context.close.mock.callCount(), 1);
    assert.equal(f.source.disconnect.mock.callCount(), 1);
    assert.equal(f.onEnd.mock.callCount(), 0);
    for (const e of [f.tabs.onUpdated, f.tabs.onRemoved, f.tabs.onReplaced]) assert.equal(e.count(), 0);
  });
}

test('rejects a changed video during setup even if no navigation event arrived', async t => {
  const f = setup(t);
  f.tab.url = 'https://www.youtube.com/watch?v=first';
  f.getUserMedia.mock.mockImplementationOnce(async () => {
    f.tab.url = 'https://www.youtube.com/watch?v=second';
    return f.stream;
  });
  await assert.rejects(f.start({ source: 'video' }), /video tab changed/);
  assert.equal(f.track.stop.mock.callCount(), 1);
  assert.equal(f.onEnd.mock.callCount(), 0);
});

test('requests tab audio alone, monitors levels, restores playback and cleans up once', async (t) => {
  const f = setup(t);
  const onLevel = t.mock.fn();
  const interval = t.mock.method(globalThis, 'setInterval', () => 123);
  const clear = t.mock.method(globalThis, 'clearInterval', () => {});
  const { stream, stop, audioContext } = await f.start({ onLevel });
  assert.deepEqual(f.tabs.query.mock.calls[0].arguments, [{ active: true, currentWindow: true }]);
  assert.deepEqual(f.getMediaStreamId.mock.calls[0].arguments, [{ targetTabId: 42 }]);
  assert.deepEqual(f.getUserMedia.mock.calls[0].arguments, [{
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: 'opaque-id' } },
    video: false,
  }]);
  assert.equal(stream, f.stream);
  assert.equal(audioContext, f.context);
  assert.equal(audioContext.state, 'running');
  assert.equal(f.source.connect.mock.calls[0].arguments[0], audioContext.destination);
  interval.mock.calls[0].arguments[0]();
  assert.equal(onLevel.mock.calls[0].arguments[0], 1);
  f.controller.abort();
  stop();
  f.track.dispatchEvent(new Event('ended'));
  assert.deepEqual(clear.mock.calls[0].arguments, [123]);
  assert.equal(f.context.close.mock.callCount(), 1);
  assert.equal(f.track.stop.mock.callCount(), 1);
  assert.equal(f.onEnd.mock.callCount(), 0);
  for (const e of [f.tabs.onUpdated, f.tabs.onRemoved, f.tabs.onReplaced]) assert.equal(e.count(), 0);
});

for (const [kind, interrupt] of Object.entries({
  ended: (f) => f.track.dispatchEvent(new Event('ended')),
  reload: (f) => f.tabs.onUpdated.emit(42, { status: 'loading' }),
  lostAccess: (f) => f.tabs.onUpdated.emit(42, { audible: false }, { id: 42 }),
  navigation: (f) => f.tabs.onUpdated.emit(42, { url: 'https://meet.google.com/different' }),
  close: (f) => f.tabs.onRemoved.emit(42),
  replace: (f) => f.tabs.onReplaced.emit(99, 42),
})) {
  test(`stops and signals once on ${kind} of the captured tab alone`, async (t) => {
    const f = setup(t);
    await f.start();
    f.tabs.onUpdated.emit(40, { status: 'loading' });
    f.tabs.onRemoved.emit(41);
    f.tabs.onUpdated.emit(42, { audible: false });
    assert.equal(f.track.stop.mock.callCount(), 0);
    interrupt(f);
    interrupt(f);
    assert.equal(f.track.stop.mock.callCount(), 1);
    assert.equal(f.context.close.mock.callCount(), 1);
    assert.equal(f.onEnd.mock.callCount(), 1);
    assert.match(f.onEnd.mock.calls[0].arguments[0], /Meet/);
  });
}

test('releases a stream that arrives after cancellation', async (t) => {
  const f = setup(t);
  f.getUserMedia.mock.mockImplementation(async () => {
    f.controller.abort();
    return f.stream;
  });
  await assert.rejects(f.start(), { name: 'AbortError' });
  assert.equal(f.track.stop.mock.callCount(), 1);
  assert.equal(f.source.connect.mock.callCount(), 0);
  assert.equal(f.onEnd.mock.callCount(), 0);
});

test('reports startup failures in English and releases resources', async (t) => {
  const f = setup(t);
  f.getMediaStreamId.mock.mockImplementationOnce(async () => { throw new Error('Permission denied'); });
  await assert.rejects(f.start(), /click the Kiku icon/);
  assert.equal(f.getUserMedia.mock.callCount(), 0);
  f.context.resume = async () => { throw new Error('Blocked'); };
  await assert.rejects(f.start(), /play audio/);
  assert.equal(f.tabs.onUpdated.count(), 0);
  assert.equal(f.track.stop.mock.callCount(), 1);
  assert.equal(f.context.close.mock.callCount(), 1);
  assert.equal(f.onEnd.mock.callCount(), 0);
});

test('Video needs an accessible HTTPS tab outside Meet and the Chrome Web Store', async t => {
  const f = setup(t);
  f.tab.url = 'https://www.netflix.com/watch/100';
  await assert.rejects(f.start(), /Google Meet/);
  await assert.rejects(f.start({ source: 'unknown' }), /audio source/);
  f.tab.url = 'https://meet.google.com/abc-defg-hij';
  await assert.rejects(f.start({ source: 'video' }), /Select Meeting/);
  for (const url of [
    'invalid', 'https://meet.google.com./', 'https://meet.google.com/', 'https://meet.google.com/landing',
    'https://chromewebstore.google.com/detail/kiku', 'https://chrome.google.com/webstore',
    'chrome://extensions', 'file:///movie.mp4', 'blob:https://media.test/watch', 'data:text/html,video',
    'http://media.test/watch', 'https://media.test:8443/watch', 'https://user:pass@media.test/watch',
    'https://youtube.com/watch', 'https://youtube.com/watch?v=', 'https://youtube.com/watch?v=one&v=two',
  ]) {
    f.tab.url = url;
    await assert.rejects(f.start({ source: 'video' }), /HTTPS video page/);
  }
  assert.equal(f.getMediaStreamId.mock.callCount(), 0);
});

test('YouTube timestamps and playlists can change within the same watch page', async t => {
  const f = setup(t);
  const watch = f.tab.url = 'https://www.youtube.com/watch?v=abc-123_DEF';
  await f.start({ source: 'video' });
  f.tabs.onUpdated.emit(42, { status: 'loading', url: watch + '&t=5&list=test' });
  assert.equal(f.track.stop.mock.callCount(), 0);
  f.tabs.onUpdated.emit(42, { url: 'https://www.youtube.com/watch?v=another' });
  assert.equal(f.track.stop.mock.callCount(), 1);
  assert.match(f.onEnd.mock.calls[0].arguments[0], /video/);
});

for (const [change, before, after] of [
  ['episode', 'https://www.netflix.com/watch/100', 'https://www.netflix.com/watch/101'],
  ['query', 'https://media.test/player?id=1', 'https://media.test/player?id=2'],
  ['fragment', 'https://media.test/#video1', 'https://media.test/#video2'],
  ['origin', 'https://www.youtube.com/watch?v=123', 'https://m.youtube.com/watch?v=123'],
  ['source', 'https://www.youtube.com/shorts/123', 'https://meet.google.com/abc-defg-hij'],
]) {
  test('Video stops on a change of ' + change, async t => {
    const f = setup(t);
    f.tab.url = before;
    await f.start({ source: 'video' });
    f.tabs.onUpdated.emit(42, { audible: false });
    f.tabs.onUpdated.emit(42, { url: before });
    assert.equal(f.track.stop.mock.callCount(), 0);
    f.tabs.onUpdated.emit(42, { url: after });
    assert.equal(f.track.stop.mock.callCount(), 1);
    assert.equal(f.onEnd.mock.callCount(), 1);
    assert.doesNotMatch(f.onEnd.mock.calls[0].arguments[0], /https:/);
  });
}

test('reloading the same video URL stops the authorized capture', async t => {
  const f = setup(t);
  f.tab.url = 'https://www.youtube.com/watch?v=123';
  await f.start({ source: 'video' });
  const url = f.tab.url + '&t=8';
  f.tabs.onUpdated.emit(42, { status: 'loading', url });
  assert.equal(f.track.stop.mock.callCount(), 0);
  f.tabs.onUpdated.emit(42, { status: 'loading', url });
  assert.equal(f.track.stop.mock.callCount(), 1);
});
