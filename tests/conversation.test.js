import assert from 'node:assert/strict';
import test from 'node:test';
import { conversation } from '../extension/lib/conversation.js';

function setup(target = 'en') {
  const calls = [], previews = [], selections = [], changes = [];
  const controller = new AbortController();
  const chat = conversation({
    options: { target, context: 'APP-1 is still under review.' },
    signal: controller.signal,
    onChange(turn) { changes.push(turn.text); },
    onSelect(turn) { selections.push(turn?.text ?? null); },
    preview: input => new Promise((resolve, reject) => previews.push({ input, resolve, reject })),
    translate: input => new Promise((resolve, reject) => calls.push({ input, resolve, reject })),
  });
  return { chat, calls, previews, selections, changes, controller };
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

for (const [target, early, mid, corrected] of [
  ['es', 'Ayer', 'Ayer por la tarde', 'Ayer por la mañana agregué el cambio.'],
  ['en', 'Yesterday', 'Yesterday afternoon', 'I added the change yesterday morning.'],
]) {
  test(target + ' shows the first partial, revises one card and commits only the corrected sentence', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
    const { chat, calls, previews, selections } = setup(target);
    const first = chat.update({ id: 'a', text: '昨日', final: false }, '00:06');
    assert.equal(previews[0].input.target, target);
    assert.equal(previews[0].input.text, '昨日');
    assert.equal(previews[0].input.context, undefined);
    previews[0].input.onTranslation(early);
    assert.equal(first.preview, early);
    assert.equal(first.translation, undefined);
    assert.ok(first.pending && first.provisional);
    chat.select(first);
    previews[0].resolve({ translation: early });
    await Promise.resolve();

    assert.equal(chat.update({ id: 'a', text: '昨日は、', final: true }), first);
    chat.update({ id: 'b', text: '午後', final: false });
    chat.update({ id: 'b', text: '午後から', final: false });
    assert.equal(previews.length, 1);
    t.mock.timers.tick(900);
    assert.equal(previews.length, 2);
    assert.equal(previews[1].input.text, '昨日は、午後から');
    previews[1].input.onTranslation(mid, true);
    previews[0].input.onTranslation('Late first stream', true);
    assert.equal(first.preview, mid);
    assert.equal(calls.length, 0);
    assert.deepEqual(selections, []);

    const sentence = '昨日は、午前中に変更を追加しました。';
    assert.equal(chat.update({ id: 'b', text: '午前中に変更を追加しました。', final: true }), first);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].input.text, sentence);
    assert.deepEqual(calls[0].input.history, []);
    assert.equal(first.time, '00:06');
    assert.ok(previews[1].input.signal.aborted);
    calls[0].input.onTranslation(corrected.slice(0, 1));
    assert.equal(first.preview, mid);
    calls[0].input.onTranslation(corrected, true);
    assert.equal(first.preview, corrected);
    previews[1].input.onTranslation('Late partial', true);
    calls[0].resolve({ ...other, translation: corrected });
    previews[1].resolve({ translation: 'Late result' });
    await Promise.resolve();
    assert.equal(first.translation, corrected);
    assert.equal(first.preview, '');
    assert.ok(!first.provisional && !first.pending);

    chat.closeTurn();
    const second = chat.update({ id: 'c', text: 'ミナさん、確認しましたか？', final: true });
    assert.notEqual(second, first);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].input.history, [sentence]);
    calls[1].resolve(addressed);
    await Promise.resolve();
    assert.deepEqual(selections, [second.text]);
  });
}

test('language switches preserve the same thought, its correction and the next turn’s history', async () => {
  const { chat, calls, previews } = setup('es');
  const first = chat.update({ text: 'ミナさん、', final: true }, '00:01');
  assert.equal(chat.update({ text: 'the deadline is Friday', final: false }), first);
  assert.equal(chat.update({ text: 'the deadline is Monday,', final: true }), first);
  assert.equal(chat.update({ text: 'right?', final: true }), first);
  assert.ok(previews[0].input.signal.aborted);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input.text, 'ミナさん、the deadline is Monday, right?');
  const next = chat.update({ text: 'はい、月曜日です。', final: true });
  assert.notEqual(next, first);
  assert.deepEqual(calls[1].input.history, [first.text]);
  calls[1].resolve({ ...other, translation: 'Sí, el lunes.' });
  calls[0].resolve({ ...addressed, translation: 'Mina, la fecha límite es el lunes, ¿verdad?' });
  await Promise.resolve();
  assert.equal(first.translation, 'Mina, la fecha límite es el lunes, ¿verdad?');
  assert.equal(next.translation, 'Sí, el lunes.');
});

test('a title, accented words and clause punctuation survive short audio cuts', () => {
  const { chat, calls } = setup();
  for (const text of ['Dr.', 'García,', '¿terminó', 'el', 'último', 'reporte?']) chat.update({ text, final: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input.text, 'Dr. García, ¿terminó el último reporte?');
});

test('late speaker labels move only the new speech to a separate card, and pauses close unfinished phrases', async () => {
  const { chat, calls, previews } = setup();
  const first = chat.update({ id: 'a', text: 'ミナさん、', speaker: 'a', final: true });
  chat.update({ id: 'b', text: 'はい', final: false });
  const next = chat.update({ id: 'b', text: 'はい、何でしょう', speaker: 'b', final: true });
  assert.notEqual(first, next);
  assert.equal(first.text, 'ミナさん、');
  assert.equal(calls[0].input.text, first.text);
  assert.equal(previews[1].input.text, 'はい、何でしょう');
  assert.deepEqual(previews[1].input.history, [first.text]);
  assert.equal(chat.closeTurn(), next);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].input.text, next.text);
});

test('discarded audio, preview errors and cancellation cannot create turns or delayed requests', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { chat, previews, calls, controller, changes } = setup();
  chat.update({ text: '誤認識', final: false });
  chat.update({ text: '', final: true });
  assert.ok(previews[0].input.signal.aborted);
  assert.equal(changes.at(-1), '');
  chat.closeTurn();
  const turn = chat.update({ text: '続き', final: false });
  previews[1].reject(new Error('unavailable'));
  await Promise.resolve();
  assert.ok(!turn.error);
  chat.update({ text: '続きです', final: true });
  controller.abort();
  chat.closeTurn();
  t.mock.timers.tick(5000);
  assert.equal(previews.length, 2);
  assert.equal(calls.length, 0);
});

test('a stream of unpunctuated audio is bounded at a completed item', () => {
  const { chat, calls } = setup();
  const text = '長い発言'.repeat(50);
  chat.update({ text, final: false });
  assert.equal(calls.length, 0);
  chat.update({ text, final: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input.text, text);
});
