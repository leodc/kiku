import assert from 'node:assert/strict';
import test from 'node:test';
import { conversation } from '../extension/lib/conversation.js';

function setup() {
  const calls = [], selections = [], changes = [];
  const controller = new AbortController();
  const chat = conversation({
    options: { target: 'en', context: 'APP-1 is still under review.' },
    signal: controller.signal,
    onChange(turn) { changes.push(turn.text); },
    onSelect(turn) { selections.push(turn?.text ?? null); },
    translate: input => new Promise((resolve, reject) => calls.push({ input, resolve, reject })),
  });
  return { chat, calls, selections, changes, controller };
}
const addressed = { translation: 'Question', reply: { es: 'Respuesta' }, addressed: true };
const other = { translation: 'Comment', reply: null, addressed: false };

test('includes the preceding four original utterances even while they are being translated', () => {
  const { chat, calls } = setup();
  for (const text of ['1', '2', '3', '4', 'ミナさん、', '進捗は？', ' ', '']) chat.add(text);
  assert.equal(calls.length, 6);
  assert.deepEqual(calls[5].input.history, ['2', '3', '4', 'ミナさん、']);
  assert.equal(calls[5].input.text, '進捗は？');
});

test('a slow answer cannot displace a newer one, but remains available to reopen', async () => {
  const { chat, calls, selections, changes } = setup();
  const a = chat.add('first');
  chat.add('second');
  calls[1].resolve(addressed);
  calls[0].resolve(addressed);
  await Promise.resolve();
  assert.deepEqual(changes, ['first', 'second', 'second', 'first']);
  assert.deepEqual(selections, ['second']);
  chat.select(a);
  assert.deepEqual(selections, ['second', 'first']);
  assert.equal(calls.length, 2);
});

test('a user can request a reply for an unflagged question and dismiss it', async () => {
  const { chat, calls, selections } = setup();
  const turn = chat.add('Question');
  calls[0].resolve(other);
  await Promise.resolve();
  assert.deepEqual(selections, []);
  const ready = chat.select(turn);
  chat.select(turn);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].input.force, true);
  calls[1].resolve({ ...addressed, addressed: false });
  await ready;
  assert.deepEqual(selections, ['Question']);
  assert.equal(turn.addressed, false);
  chat.add('Still pending');
  chat.dismiss();
  calls[2].resolve(addressed);
  await Promise.resolve();
  assert.deepEqual(selections, ['Question', null]);
});

test('a failed translation can be retried with the original history and selected', async () => {
  const { chat, calls, selections } = setup();
  const turn = chat.add('retry');
  calls[0].reject(new Error('offline'));
  await Promise.resolve();
  assert.equal(turn.error, 'offline');
  chat.add('later');
  const retry = chat.select(turn);
  assert.equal(calls[2].input.force, false);
  assert.deepEqual(calls[2].input.history, []);
  calls[2].resolve(addressed);
  await retry;
  assert.equal(turn.error, '');
  assert.deepEqual(selections, ['retry']);
});

test('aborting cancels work and prevents late results from reaching the view', async () => {
  const { chat, controller, calls, changes, selections } = setup();
  const turn = chat.add('obsolete');
  controller.abort();
  assert.ok(calls[0].input.signal.aborted);
  calls[0].resolve(addressed);
  await Promise.resolve();
  chat.add('after stop');
  chat.select(turn);
  assert.deepEqual(changes, ['obsolete']);
  assert.deepEqual(selections, []);
  assert.equal(calls.length, 1);
});

test('requesting a reply preserves the original utterance, timestamp and reading', async () => {
  const { chat, calls } = setup();
  const turn = chat.add('いつですか？', '02:15');
  calls[0].resolve({ ...other, reading: 'Itsu desu ka?' });
  await Promise.resolve();
  const selected = chat.select(turn);
  calls[1].resolve({ ...addressed, reading: '' });
  await selected;
  assert.equal(turn.text, 'いつですか？');
  assert.equal(turn.time, '02:15');
  assert.equal(turn.reading, 'Itsu desu ka?');
  assert.deepEqual(turn.reply, addressed.reply);
});

test('caption previews stay separate from final text, archive data and suggestions', async () => {
  const { chat, calls, selections, controller } = setup();
  const turn = chat.add('first');
  calls[0].input.onTranslation('Partial');
  assert.equal(turn.preview, 'Partial');
  assert.equal(turn.translation, undefined);
  assert.deepEqual(selections, []);
  calls[0].resolve(addressed);
  await Promise.resolve();
  assert.equal(turn.preview, '');
  assert.equal(turn.translation, addressed.translation);
  assert.deepEqual(selections, ['first']);
  const next = chat.add('second');
  controller.abort();
  calls[1].input.onTranslation('Too late');
  assert.ok(!next.preview);
});
