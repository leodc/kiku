import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { prepare, translate } from '../extension/lib/local-engine.js';

function setup(t) {
  const controller = new AbortController();
  const ports = [], partial = [], final = [], errors = [];
  const connectNative = t.mock.fn(host => {
    const port = {
      host, sent: [], disconnect: t.mock.fn(),
      onMessage: { addListener(fn) { port.receive = fn; } },
      onDisconnect: { addListener(fn) { port.lost = fn; } },
      postMessage(value) { port.sent.push(value); },
    };
    ports.push(port);
    return port;
  });
  globalThis.chrome = { runtime: { connectNative, getURL: file => 'chrome-extension://local/' + file } };
  const source = { connect: t.mock.fn(), disconnect: t.mock.fn() };
  const context = {
    createMediaStreamSource: t.mock.fn(() => source),
    audioWorklet: { addModule: t.mock.fn(async () => {}) },
  };
  const node = { port: { close: t.mock.fn() }, disconnect: t.mock.fn() };
  globalThis.AudioWorkletNode = class {
    constructor(ctx, name, config) {
      assert.equal(ctx, context);
      assert.equal(name, 'kiku-pcm');
      assert.equal(config.numberOfOutputs, 0);
      return node;
    }
  };
  t.after(() => {
    controller.abort();
    delete globalThis.chrome;
    delete globalThis.AudioWorkletNode;
  });
  const start = options => prepare({
    input: 'ja', target: 'es', signal: controller.signal,
    onPartial: text => partial.push(text), onFinal: value => final.push(value),
    onError: message => errors.push(message), ...options,
  });
  const typed = options => translate({ input: 'es', target: 'ja', text: 'Hola', signal: controller.signal, ...options });
  return { controller, start, typed, ports, node, context, source, partial, final, errors };
}

test('waits for local readiness, taps only the supplied stream and stops forwarding immediately on abort', async t => {
  const f = setup(t);
  const pending = f.start({ notes: 'ignored' });
  const [port] = f.ports;
  assert.equal(port.host, 'com.kiku.local');
  assert.deepEqual(port.sent, [{ type: 'start', audioProtocol: 'ack-v1', input: 'ja', target: 'es' }]);
  assert.equal(f.context.audioWorklet.addModule.mock.callCount(), 0);
  port.receive({ type: 'ready', audioProtocol: 'ack-v1' });
  const attach = await pending;
  const stream = {};
  await attach(stream, f.context);
  assert.deepEqual(f.context.audioWorklet.addModule.mock.calls[0].arguments, ['chrome-extension://local/lib/pcm-worklet.js']);
  assert.equal(f.context.createMediaStreamSource.mock.calls[0].arguments[0], stream);
  assert.equal(f.source.connect.mock.calls[0].arguments[0], f.node);
  const forward = f.node.port.onmessage;
  const bytes = new Uint8Array(3200);
  bytes.set([255, 127, 0, 128]);
  forward({ data: bytes.buffer });
  assert.deepEqual(port.sent[1], { type: 'audio', pcm: Buffer.from(bytes).toString('base64') });
  port.receive({ type: 'partial', text: '明日' });
  const result = { text: '明日です。', translation: 'Es mañana.' };
  port.receive({ type: 'final', ...result, unused: true });
  f.controller.abort();
  forward({ data: bytes.buffer });
  port.receive({ type: 'partial', text: 'late' });
  port.lost();
  assert.equal(port.sent.length, 2);
  assert.deepEqual(f.partial, ['明日']);
  assert.deepEqual(f.final, [result]);
  assert.deepEqual(f.errors, []);
  for (const stop of [port.disconnect, f.source.disconnect, f.node.disconnect, f.node.port.close]) {
    assert.equal(stop.mock.callCount(), 1);
  }
});

test('isolates a one-shot translation from a live port and disconnects only the completed request', async t => {
  const f = setup(t);
  const listening = f.start({ input: 'en', target: 'en' });
  const translated = f.typed({ notes: 'ignored' });
  const [live, typed] = f.ports;
  assert.deepEqual(typed.sent, [{ type: 'translate', input: 'es', target: 'ja', text: 'Hola' }]);
  typed.receive({ type: 'final', translation: 'こんにちは' });
  assert.equal(await translated, 'こんにちは');
  assert.equal(typed.disconnect.mock.callCount(), 1);
  assert.equal(live.disconnect.mock.callCount(), 0);
  live.receive({ type: 'ready', audioProtocol: 'ack-v1' });
  await listening;
});

test('rejects unsupported input and cancelled requests without opening a port', async t => {
  const f = setup(t);
  await assert.rejects(f.start({ input: 'es' }), /language/);
  await assert.rejects(f.typed({ target: 'fr' }), /language/);
  for (const text of ['', '   ', 'x'.repeat(2001)]) await assert.rejects(f.typed({ text }), /2,000/);
  f.controller.abort();
  await assert.rejects(f.start(), { name: 'AbortError' });
  assert.equal(f.ports.length, 0);
});

test('rejects startup and translation failures without echoing host details or calling the live error handler', async t => {
  const f = setup(t);
  for (const event of [null, { type: 'partial', text: 'private' }, { type: 'error', code: 'private' }]) {
    const request = f.start();
    f.ports.at(-1).receive(event);
    await assert.rejects(request, /could not communicate/);
  }
  const translation = f.typed();
  f.ports.at(-1).receive({ type: 'error', code: 'translation', message: 'private' });
  await assert.rejects(translation, error => /translation/.test(error.message) && !error.message.includes('private'));
  const pending = f.start();
  f.ports.at(-1).lost();
  await assert.rejects(pending, /installation/);
  assert.deepEqual(f.errors, []);
  assert.ok(f.ports.every(port => port.disconnect.mock.callCount() === 1));
});

test('cancels a stalled handshake and ignores a late response', async t => {
  const f = setup(t);
  const timer = t.mock.method(globalThis, 'setTimeout', () => 0);
  const pending = f.start();
  timer.mock.calls[0].arguments[0]();
  f.ports[0].receive({ type: 'ready', audioProtocol: 'ack-v1' });
  await assert.rejects(pending, /too long/);
  assert.equal(f.ports[0].disconnect.mock.callCount(), 1);
});

test('requires a matching audio protocol before capture', async t => {
  const f = setup(t);
  for (const audioProtocol of [undefined, 'unknown']) {
    const pending = f.start();
    const port = f.ports.at(-1);
    port.receive({ type: 'ready', audioProtocol });
    await assert.rejects(pending, /rebuild the Mac helper/);
    assert.equal(port.disconnect.mock.callCount(), 1);
  }
  assert.equal(f.context.audioWorklet.addModule.mock.callCount(), 0);
});

async function audioSession(t) {
  const f = setup(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = f.start();
  const [port] = f.ports;
  port.receive({ type: 'ready', audioProtocol: 'ack-v1' });
  const attach = await pending;
  await attach({}, f.context);
  const forward = f.node.port.onmessage;
  const send = () => forward({ data: new ArrayBuffer(3200) });
  const ack = frame => port.receive({ type: 'ack', frame: String(frame) });
  return { ...f, send, ack, port };
}

test('uninterrupted silence and idle audio need no captions to stay connected', async t => {
  const { send, ack, port, errors } = await audioSession(t);
  for (let frame = 1; frame <= 360; frame++) {
    send();
    t.mock.timers.tick(100);
    ack(frame);
  }
  t.mock.timers.tick(60_000);
  assert.equal(port.sent.length, 361);
  assert.equal(port.disconnect.mock.callCount(), 0);
  assert.deepEqual(errors, []);
});

test('bounds unconsumed audio and closes once even if more worklet frames arrive', async t => {
  const { send, ack, port, errors, node } = await audioSession(t);
  for (let i = 0; i < 24; i++) send();
  ack(1);
  send();
  assert.equal(errors.length, 0);
  send();
  send();
  ack(2);
  t.mock.timers.tick(5_000);
  assert.equal(port.sent.length, 26); // Start and 25 audio frames, one consumed.
  assert.equal(port.disconnect.mock.callCount(), 1);
  assert.equal(node.port.close.mock.callCount(), 1);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /keep up/);
});

test('only confirmed consumption extends the deadline for outstanding frames', async t => {
  const { send, ack, port, errors } = await audioSession(t);
  send();
  send();
  t.mock.timers.tick(2_500);
  ack(1);
  t.mock.timers.tick(2_500);
  send();
  port.receive({ type: 'partial', text: '待って' });
  assert.deepEqual(errors, []);
  t.mock.timers.tick(500);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /keep up/);
  assert.equal(port.disconnect.mock.callCount(), 1);
});

test('rejects duplicate, skipped and unsolicited acknowledgements', async t => {
  for (const [frames, replies] of [[1, [1, 1]], [2, [2]], [0, [1]], [1, ['01']]]) {
    await t.test(JSON.stringify({ frames, replies }), async t => {
      const { send, ack, errors } = await audioSession(t);
      for (let i = 0; i < frames; i++) send();
      replies.forEach(ack);
      assert.equal(errors.length, 1);
      assert.match(errors[0], /communicate/);
    });
  }
});

test('cancelling while the worklet loads never connects a source', async t => {
  const f = setup(t);
  const pending = f.start();
  f.ports[0].receive({ type: 'ready', audioProtocol: 'ack-v1' });
  const attach = await pending;
  const loading = attach({}, f.context);
  f.controller.abort();
  await assert.rejects(loading, { name: 'AbortError' });
  assert.equal(f.context.createMediaStreamSource.mock.callCount(), 0);
  assert.deepEqual(f.errors, []);
});

for (const [name, interrupt] of [
  ['disconnect', (f, port) => port.lost()],
  ['invalid final', (f, port) => port.receive({ type: 'final', text: '明日' })],
  ['helper error', (f, port) => port.receive({ type: 'error', code: 'speech', message: 'private' })],
  ['processor error', f => f.node.onprocessorerror()],
]) {
  test('closes a live session and reports a single error on ' + name, async t => {
    const f = setup(t);
    const pending = f.start();
    const [port] = f.ports;
    port.receive({ type: 'ready', audioProtocol: 'ack-v1' });
    const attach = await pending;
    await attach({}, f.context);
    interrupt(f, port);
    port.lost();
    assert.equal(f.errors.length, 1);
    assert.doesNotMatch(f.errors[0], /private/);
    assert.equal(port.disconnect.mock.callCount(), 1);
    assert.equal(f.source.disconnect.mock.callCount(), 1);
  });
}

const worklet = readFileSync(new URL('../extension/lib/pcm-worklet.js', import.meta.url), 'utf8');
for (const sampleRate of [44100, 48000]) {
  test('converts ' + sampleRate + ' Hz stereo buffers into 100 ms mono signed PCM frames without timing drift', () => {
    const frames = [];
    let processor;
    runInNewContext(worklet, {
      sampleRate,
      AudioWorkletProcessor: class {
        port = { postMessage: (buffer, transfer) => frames.push(structuredClone(buffer, { transfer })) };
      },
      registerProcessor(name, Processor) {
        assert.equal(name, 'kiku-pcm');
        processor = new Processor();
      },
    });
    const left = new Float32Array(sampleRate);
    const right = new Float32Array(sampleRate);
    left.fill(1, 0, 128);
    left.fill(-1, 128, 256);
    right.fill(-1, 128, 256);
    left.fill(1, 256, 384);
    right.fill(1, 256, 384);
    for (let i = 0; i < sampleRate; i += 128) {
      processor.process([[left.subarray(i, i + 128), right.subarray(i, i + 128)]]);
      assert.equal(frames.length, Math.floor(Math.min(i + 128, sampleRate) * 10 / sampleRate));
    }
    assert.ok(frames.every(frame => frame.byteLength === 3200));
    const view = new DataView(frames[0]);
    assert.equal(view.getInt16(0, true), 16384);
    assert.equal(view.getInt16(110, true), -32768);
    assert.equal(view.getInt16(200, true), 32767);
  });
}
