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

test('only the authorization header receives the key, including nested meeting data and reply outputs', async t => {
  const apiKey = 'configured.offline';
  const other = 'sk-' + 'proj-synthetic_sample';
  const input = { names: [other], context: apiKey, text: '確認' + other + 'です', history: [apiKey, 'QA-123'] };
  const text = JSON.stringify({
    translation: '確認' + other, reason: apiKey, addressed: true,
    reply: { ja: other, romaji: apiKey, es: 'Hola' },
  }).replaceAll('sk-', '\\u0073k-');
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({
    status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
  }));
  const data = await requestTranslation({ ...request, input, apiKey });
  const [, init] = fetch.mock.calls[0].arguments;
  assert.equal(init.headers.Authorization, 'Bearer ' + apiKey);
  assert.deepEqual(JSON.parse(JSON.parse(init.body).input), {
    names: ['[redacted]'], context: '[redacted]', text: '確認[redacted]です', history: ['[redacted]', 'QA-123'],
  });
  assert.deepEqual(JSON.parse(data.output[0].content[0].text), {
    translation: '確認[redacted]', reason: '[redacted]', addressed: true,
    reply: { ja: '[redacted]', romaji: '[redacted]', es: 'Hola' },
  });
  assert.equal(input.context, apiKey);
});

test('streamed and completed captions redact keys split across escaped JSON deltas', async t => {
  const send = openStream(t);
  const updates = [];
  const apiKey = 'configured.offline';
  const pending = requestTranslation({ ...request, apiKey, onTranslation: text => updates.push(text) });
  const text = '{"translation":"Hi \\u0073k-proj-synthetic_sample ' + apiKey + '"}';
  const response = { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text }] }] };
  send(delta('{"translation":"Hi \\u0073') + delta('k-proj-') + delta('synthetic_') + delta('sample config') +
    delta('ured.offline"}') + frame({ type: 'response.completed', response }));
  const data = await pending;
  assert.doesNotMatch(updates.join(' '), /sk-|proj-|synthetic|config/);
  assert.equal(updates.at(-1), 'Hi [redacted] [redacted]');
  assert.equal(JSON.parse(data.output[0].content[0].text).translation, updates.at(-1));
});
