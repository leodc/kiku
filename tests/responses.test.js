import assert from 'node:assert/strict';
import test from 'node:test';
import { requestTranslation } from '../extension/lib/responses.js';

const request = { apiKey: 'mock-key', instructions: 'Translate', input: { text: 'あ' } };
const result = {
  status: 'completed',
  output: [{ type: 'message', content: [{ type: 'output_text', text: '{"translation":"Hi"}' }] }],
};
const headers = { 'Content-Type': 'text/event-stream; charset=utf-8' };
const frame = event => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n';
const delta = text => frame({ type: 'response.output_text.delta', delta: text });
const completed = frame({ type: 'response.completed', response: result });
const encoder = new TextEncoder();

function openStream(t) {
  let source;
  const body = new ReadableStream({ start(controller) { source = controller; } });
  t.mock.method(globalThis, 'fetch', async () => new Response(body, { headers }));
  return text => source.enqueue(encoder.encode(text));
}

test('streams captions before completion without disclosing other structured fields', { timeout: 2000 }, async t => {
  const send = openStream(t);
  const updates = [];
  const first = Promise.withResolvers();
  const pending = requestTranslation({ ...request, onTranslation(text) {
    updates.push(text);
    first.resolve();
  } });
  send(': keepalive\n\n' + delta('{"trans') + delta('lation": "H'));
  await first.promise;
  assert.deepEqual(updates, ['H']);
  const body = JSON.parse(fetch.mock.calls[0].arguments[1].body);
  assert.equal(body.stream, true);
  assert.equal(body.store, false);
  send(delta('i","reason":"private"}') + frame({ type: 'response.output_text.done', text: 'private' }));
  send(completed);
  assert.deepEqual(await pending, result);
  assert.deepEqual(updates, ['H', 'Hi']);
});

test('reports a completed translation even when the closing quote arrives separately', async t => {
  const send = openStream(t);
  const updates = [];
  const pending = requestTranslation({ ...request, onTranslation: (...args) => updates.push(args) });
  send(delta('{"translation":"Hi') + delta('","reply":null}') + completed);
  await pending;
  assert.deepEqual(updates, [['Hi', false], ['Hi', true]]);
});

test('decodes split UTF-8, escapes, Unicode pairs and CRLF across network chunks', async t => {
  const updates = [];
  const messages = [
    delta(' { "translation" : "¿Qué'),
    delta(' \\'), delta('"tal\\"? \\uD83D'), delta('\\uDE00\\n'),
    delta('Sí","reply":{"es":"private"}}'),
    completed,
  ].join('').replaceAll('\n', '\r\n');
  const body = new ReadableStream({
    start(controller) {
      for (const byte of encoder.encode(messages)) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
  t.mock.method(globalThis, 'fetch', async () => new Response(body, { headers }));
  await requestTranslation({ ...request, onTranslation: text => updates.push(text) });
  assert.deepEqual(updates, ['¿Qué', '¿Qué "tal"?', '¿Qué "tal"? 😀', '¿Qué "tal"? 😀\nSí']);
});

test('never displays reasoning, refusals or a nested translation as a caption', async t => {
  const updates = [];
  const messages = frame({ type: 'response.reasoning_text.delta', delta: '{"translation":"private"}' }) +
    frame({ type: 'response.refusal.delta', delta: 'private' }) + delta('{"reply":{"translation":"private"}}') + completed;
  t.mock.method(globalThis, 'fetch', async () => new Response(messages, { headers }));
  assert.deepEqual(await requestTranslation({ ...request, onTranslation: text => updates.push(text) }), result);
  assert.deepEqual(updates, []);
});

test('keeps normal JSON for non-streamed requests and accepts JSON when streaming was requested', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(result));
  assert.deepEqual(await requestTranslation(request), result);
  assert.equal(Object.hasOwn(JSON.parse(fetch.mock.calls[0].arguments[1].body), 'stream'), false);
  assert.deepEqual(await requestTranslation({ ...request, onTranslation: assert.fail }), result);
});

test('failed, malformed and incomplete event streams never expose service errors', async t => {
  const fetch = t.mock.method(globalThis, 'fetch');
  for (const data of [
    frame({ type: 'response.failed', message: 'private' }),
    frame({ type: 'response.incomplete', message: 'private' }),
    frame({ type: 'error', message: 'private' }),
    frame({ type: 'response.output_text.done', text: 'private' }),
    'data: private\n\n',
    'data: ' + 'x'.repeat(1024 * 1024),
  ]) {
    fetch.mock.mockImplementationOnce(async () => new Response(data, { headers }));
    await assert.rejects(requestTranslation({ ...request, onTranslation: assert.fail }),
      error => !error.message.includes('private') && /translat/.test(error.message));
  }
});

test('cancels a stalled stream on abort or timeout without additional captions', { timeout: 2000 }, async t => {
  for (const timedOut of [false, true]) {
    const controller = new AbortController();
    if (timedOut) t.mock.method(AbortSignal, 'timeout', () => controller.signal);
    const send = openStream(t);
    const updates = [];
    const pending = requestTranslation({
      ...request, signal: timedOut ? undefined : controller.signal,
      onTranslation(text) {
        updates.push(text);
        controller.abort();
      },
    });
    send(delta('{"translation": "H') + delta('i"}'));
    await assert.rejects(pending, timedOut ? /timed out/ : { name: 'AbortError' });
    assert.deepEqual(updates, ['H']);
  }
});
