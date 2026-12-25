import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { conversation } from '../extension/lib/conversation.js';

function setup(target = 'en') {
  const calls = [], previews = [], recoveries = [], selections = [], changes = [];
  const controller = new AbortController();
  const options = { target, context: 'APP-1 is still under review.' };
  const chat = conversation({
    options,
    signal: controller.signal,
    onChange(turn) { changes.push(turn.text); },
    onSelect(turn) { selections.push(turn?.text ?? null); },
    preview: input => new Promise((resolve, reject) => previews.push({ input, resolve, reject })),
    recover: input => new Promise((resolve, reject) => recoveries.push({ input, resolve, reject })),
    translate: input => new Promise((resolve, reject) => calls.push({ input, resolve, reject })),
  });
  return { chat, calls, previews, recoveries, selections, changes, controller, options };
}
const addressed = { translation: 'Question', reply: { es: 'Respuesta' }, addressed: true };
const other = { translation: 'Comment', reply: null, addressed: false };

test('queued captions use their original four preceding turns and reading preference', async () => {
  const { chat, calls, options } = setup();
  options.includeReading = false;
  for (const text of ['1', '2', '3', '4', 'ミナさん、', '進捗は？', ' ', '']) chat.add(text);
  assert.equal(calls.length, 3);
  options.includeReading = true;
  for (const call of calls) call.resolve(other);
  await flush();
  assert.equal(calls.length, 6);
  assert.deepEqual(calls[5].input.history, ['2', '3', '4', 'ミナさん、']);
  assert.equal(calls[5].input.text, '進捗は？');
  assert.equal(calls[5].input.includeReading, false);
});

test('bounds live translation requests and lets the user retry each overflowed passage', async () => {
  const { chat, calls } = setup();
  const turns = Array.from({ length: 17 }, (_, i) => chat.add('Turn ' + i));
  assert.equal(calls.length, 3);
  assert.equal(turns.filter(turn => turn.pending).length, 15);
  for (const turn of turns.slice(15)) assert.match(turn.error, /Retry/);
  for (let i = 0; i < 15; i++) {
    assert.equal(calls.length, Math.min(3 + i, 15));
    assert.equal(calls[i].input.text, 'Turn ' + i);
    calls[i].resolve(other);
    await flush();
  }
  const retry = chat.select(turns[15]);
  assert.equal(calls[15].input.text, 'Turn 15');
  assert.deepEqual(calls[15].input.history, ['Turn 11', 'Turn 12', 'Turn 13', 'Turn 14']);
  calls[15].resolve(other);
  await retry;
  assert.equal(turns[15].error, '');
  assert.equal(turns[15].translation, other.translation);
});

test('abort drops queued work without starting translations or retries', async () => {
  const { chat, calls, controller } = setup();
  const first = chat.add('First');
  calls[0].resolve(other);
  await flush();
  const turns = Array.from({ length: 5 }, (_, i) => chat.add('Turn ' + i));
  const waiting = chat.select(first);
  controller.abort();
  for (const call of calls) call.resolve(other);
  await waiting;
  await flush();
  assert.equal(calls.length, 4);
  assert.ok(turns.every(turn => !turn.pending && !turn.translation));
});

test('final captions take precedence over previews and queued pronunciation retries', async () => {
  const { chat, calls, recoveries, previews } = setup();
  chat.add('First');
  chat.add('Second');
  chat.update({ text: 'Draft', final: false });
  assert.equal(previews.length, 1);
  chat.add('Third');
  assert.ok(previews[0].input.signal.aborted);
  chat.add('Fourth');
  calls[0].resolve({ ...addressed, reply: { ja: 'はい。', en: 'Yes.', romaji: '' } });
  await flush();
  assert.equal(calls[3].input.text, 'Fourth');
  assert.equal(recoveries.length, 0);
  calls[3].resolve(other);
  await flush();
  assert.equal(recoveries.length, 1);
  chat.closeTurn();
});

test('pronunciation and manual replies leave a worker free for arriving captions', async () => {
  const { chat, calls, recoveries } = setup();
  const turns = ['One', 'Two', 'Three'].map(text => chat.add(text));
  calls[0].resolve({ ...addressed, reply: { ja: 'はい。', en: 'Yes.', romaji: '' } });
  calls[1].resolve(other);
  calls[2].resolve(other);
  await flush();
  assert.equal(recoveries.length, 1);
  const first = chat.select(turns[1]);
  const second = chat.select(turns[2]);
  assert.equal(calls.length, 4);
  chat.add('New speech');
  chat.add('More speech');
  assert.equal(calls[4].input.text, 'New speech');
  calls[4].resolve(other);
  await flush();
  assert.equal(calls[5].input.text, 'More speech');
  calls[3].resolve(addressed);
  await first;
  assert.equal(calls[6].input.text, 'Three');
  calls[5].resolve(other);
  calls[6].resolve(addressed);
  recoveries[0].resolve('Hai.');
  await second;
});

test('repeated Suggest requests cannot fill all waiting positions for captions', async () => {
  const { chat, calls, controller } = setup();
  const turns = [];
  for (let i = 0; i < 15; i++) {
    turns.push(chat.add('Turn ' + i));
    calls[i].resolve(other);
    await flush();
  }
  for (const turn of turns) chat.select(turn);
  assert.equal(turns.filter(turn => turn.pending).length, 8);
  assert.match(turns.at(-1).error, /Retry/);
  for (let i = 0; i < 7; i++) assert.ok(chat.add('New speech ' + i).pending);
  assert.equal(calls.at(-1).input.text, 'New speech 0');
  controller.abort();
});

test('a full queue skips optional recovery without losing the caption or answer', async () => {
  const { chat, calls, recoveries, controller } = setup();
  const turns = Array.from({ length: 15 }, (_, i) => chat.add('Turn ' + i));
  const reply = { ja: 'はい。', en: 'Yes.', romaji: '' };
  calls[0].resolve({ ...addressed, reply });
  await flush();
  assert.equal(recoveries.length, 0);
  assert.equal(turns[0].translation, addressed.translation);
  assert.deepEqual(turns[0].reply, reply);
  assert.equal(turns[0].recovering, false);
  assert.equal(calls[3].input.text, 'Turn 3');
  controller.abort();
});

test('a saturated conversation coalesces draft text until capacity becomes available', async () => {
  const { chat, calls, previews } = setup();
  for (const text of ['One', 'Two', 'Three']) chat.add(text);
  chat.update({ text: 'Mid', final: false });
  chat.update({ text: 'Middle', final: false });
  assert.equal(previews.length, 0);
  calls[0].resolve(other);
  await flush();
  assert.equal(previews.length, 1);
  assert.equal(previews[0].input.text, 'Middle');
});

test('turning previews off immediately cancels the draft and preserves final interpretation', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { chat, calls, previews, options } = setup();
  let enabled = false;
  Object.defineProperty(options, 'previews', { get: () => enabled });
  const turn = chat.update({ text: '今', final: false });
  assert.equal(previews.length, 0);
  enabled = true;
  chat.refreshPreviews();
  previews[0].input.onTranslation('Now');
  assert.equal(turn.preview, 'Now');
  enabled = false;
  chat.refreshPreviews();
  assert.ok(previews[0].input.signal.aborted);
  previews[0].resolve({ translation: 'Too late' });
  await Promise.resolve();
  chat.update({ text: '今日は', final: true });
  t.mock.timers.tick(1200);
  assert.equal(previews.length, 1);
  assert.equal(turn.preview, '');
  chat.update({ text: '金曜日です。', final: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input.text, '今日は金曜日です。');
  calls[0].resolve(other);
  await Promise.resolve();
  assert.equal(turn.translation, other.translation);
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

test('requesting a reply preserves the caption, language, classification and reading', async () => {
  const { chat, calls } = setup();
  const turn = chat.add('いつですか？', '02:15');
  const caption = { ...other, sourceLanguage: 'ja', reason: '', reading: 'Itsu desu ka?' };
  calls[0].resolve(caption);
  await Promise.resolve();
  const selected = chat.select(turn);
  calls[1].resolve({ ...addressed, sourceLanguage: 'mul', reading: 'Changed', reason: 'Changed' });
  await selected;
  assert.equal(turn.text, 'いつですか？');
  assert.equal(turn.time, '02:15');
  for (const key of ['translation', 'reading', 'sourceLanguage', 'addressed', 'reason']) {
    assert.equal(turn[key], caption[key]);
  }
  assert.deepEqual(turn.reply, addressed.reply);
});

test('a late pronunciation never reopens a dismissed or superseded suggestion', async () => {
  const { chat, calls, recoveries, selections } = setup();
  const first = chat.add('First');
  const second = chat.add('Second');
  for (const call of calls) call.resolve({ ...addressed, reply: { ja: 'はい。', en: 'Yes.', romaji: '' } });
  await flush();
  assert.ok(first.recovering && second.recovering);
  recoveries[0].resolve('Hai.');
  await Promise.resolve();
  assert.equal(first.reply.romaji, 'Hai.');
  chat.dismiss();
  recoveries[1].resolve('Hai.');
  await Promise.resolve();
  assert.equal(second.reply.romaji, 'Hai.');
  assert.deepEqual(selections, ['First', 'Second', null]);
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

test('anonymous speakers stay on the right cards across corrections and never enter translation requests', async () => {
  const { chat, calls, previews } = setup();
  const first = chat.update({ text: '昨日', speaker: 1, final: false });
  assert.equal(first.speaker, 1);
  assert.equal(chat.update({ text: '昨日は', speaker: 1, final: true }), first);
  assert.equal(chat.update({ text: '午後に', speaker: 1, final: true }), first);
  chat.update({ text: 'はい', final: false });
  const second = chat.update({ text: 'はい、', speaker: 2, final: true });
  const third = chat.update({ text: '続けます。', speaker: 1, final: true });
  assert.deepEqual([first, second, third].map(({ text, speaker }) => [text, speaker]), [
    ['昨日は午後に', 1], ['はい、', 2], ['続けます。', 1],
  ]);
  assert.deepEqual(calls[2].input.history, ['昨日は午後に', 'はい、']);
  for (const { input } of [...calls, ...previews]) assert.ok(!('speaker' in input));
  calls[1].resolve(other);
  calls[0].resolve(addressed);
  await Promise.resolve();
  assert.equal(first.speaker, 1);
  assert.equal(second.speaker, 2);
});

test('corrected and discarded partials only label the speech that survives', () => {
  const { chat } = setup();
  const first = chat.update({ text: 'はい', speaker: 8, final: false });
  assert.equal(chat.update({ text: 'はい、', speaker: 7, final: true }), first);
  assert.equal(first.speaker, 7);
  chat.update({ text: 'ええ', final: false });
  chat.update({ text: '', speaker: 9, final: true });
  assert.equal(chat.closeTurn(), first);
  assert.equal(first.speaker, 7);
  const mixed = chat.update({ text: 'A', speaker: 2, final: true });
  assert.equal(chat.update({ text: 'and B.', final: true }), mixed);
  assert.equal(mixed.speaker, undefined);
  for (const speaker of [null, 'private label', '1', 0, -1, 1.5, 10001]) {
    assert.equal(chat.update({ text: 'Yes.', speaker, final: true }).speaker, undefined);
  }
});

test('only a confirmed speaker change splits successive audio items', () => {
  const { chat, calls } = setup();
  const turn = chat.update({ text: '今日の', final: true, speaker: 1 });
  assert.equal(chat.update({ text: '予定', final: false, speaker: 2 }), turn);
  assert.equal(calls.length, 0);
  assert.equal(chat.update({ text: '予定です。', final: true, speaker: 1 }), turn);
  assert.equal(turn.speaker, 1);
  assert.deepEqual(calls.map(call => call.input.text), ['今日の予定です。']);
});

test('late speaker labels move only the new speech to a separate card, and pauses close unfinished phrases', async () => {
  const { chat, calls, previews } = setup();
  const first = chat.update({ id: 'a', text: 'ミナさん、', speaker: 'a', final: true });
  chat.update({ id: 'b', text: 'はい', final: false });
  const next = chat.update({ id: 'b', text: 'はい、何でしょう', speaker: 'b', final: true });
  assert.notEqual(first, next);
  assert.equal(first.text, 'ミナさん、');
  assert.equal(first.speaker, undefined);
  assert.equal(next.speaker, undefined);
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
  assert.equal(turn.text, '');
  assert.equal(changes.at(-1), '');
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
