import assert from 'node:assert/strict';
import test from 'node:test';
import {
  meetingTitle, meetingWriter, recordMeeting, saveMeeting, listMeetings, historySummary, deleteMeeting, clearMeetings,
} from '../extension/lib/history.js';
import { InvalidEnvelopeError, seal, unseal } from '../extension/lib/vault.js';
import { withProfile } from '../extension/lib/session.js';

// Node 22 lacks Web Locks. Each named queue mirrors the exclusive locks used by the panels.
if (!navigator.locks) {
  const queues = new Map();
  navigator.locks = {
    request(name, action) {
      const next = (queues.get(name) ?? Promise.resolve()).then(action);
      queues.set(name, next.catch(() => {}));
      return next;
    },
  };
}

// Keep the real Web Crypto and structured clone implementations. Only IndexedDB
// and Chrome storage are simulated.
let storedKey;
globalThis.indexedDB = {
  open() {
    const request = {
      result: {
        close() {},
        transaction() {
          return {
            objectStore() {
              return {
                get() {
                  const result = { result: structuredClone(storedKey) };
                  queueMicrotask(() => result.onsuccess());
                  return result;
                },
                add: key => {
                  assert.equal(storedKey, undefined);
                  storedKey = structuredClone(key);
                  queueMicrotask(() => this.oncomplete());
                },
              };
            },
          };
        },
      },
    };
    queueMicrotask(() => request.onsuccess());
    return request;
  },
};

function storage() {
  const data = { profile: { saveHistory: true }, unrelated: 42 };
  const memory = {};
  globalThis.chrome = { storage: { session: {
    async get(key) { return structuredClone({ [key]: memory[key] }); },
    async set(changes) { Object.assign(memory, structuredClone(changes)); },
  }, local: {
    async get(key) { return structuredClone(key ? { [key]: data[key] } : data); },
    async set(changes) { Object.assign(data, structuredClone(changes)); },
    async remove(keys) { for (const key of [keys].flat()) delete data[key]; },
    async getBytesInUse() { return Buffer.byteLength(JSON.stringify(data)); },
  } } };
  return data;
}

const turn = {
  time: '00:04', text: '元気ですか？', translation: 'How are you?', reading: 'Genki desu ka?', addressed: true,
  reply: { es: 'Bien.', romaji: 'Genki desu.', ja: '元気です。' },
};
const meeting = (overrides = {}) => recordMeeting({
  source: 'meet', startedAt: Date.now(), target: 'en', turns: [turn], ...overrides,
});

test('the profile vault binds values to their storage labels and reopens with the same key', async () => {
  const label = 'profile:aliases';
  const aliases = 'Mina, ミナ';
  const [a, b] = await Promise.all([seal(aliases, label), seal(aliases, label)]);
  assert.equal(storedKey.extractable, false);
  assert.equal(storedKey.algorithm.name, 'AES-GCM');
  assert.notEqual(a.iv, b.iv);
  assert.ok(!JSON.stringify(a).includes(aliases));
  const otherPanel = await import('../extension/lib/vault.js?another-panel');
  assert.equal(await otherPanel.unseal(a, label), aliases);
  await assert.rejects(unseal(a, 'meeting:another'), InvalidEnvelopeError);
  await assert.rejects(unseal({ ...a, data: b.data }, label), InvalidEnvelopeError);
  await assert.rejects(unseal({}, label), InvalidEnvelopeError);
});

test('only completed Meet turns and explicitly selected fields enter a snapshot', () => {
  for (const invalid of [
    { source: 'video' }, { source: undefined }, { startedAt: NaN }, { target: 'ja' },
    { turns: [] }, { turns: [{ text: 'pending', preview: 'draft caption', error: 'private' }] }, { turns: [null, { ...turn, text: ' ' }] },
  ]) assert.equal(meeting(invalid), null);

  const element = {};
  element.self = element;
  const record = meeting({
    aliases: 'private', context: 'private', apiKey: 'private', url: 'private', audio: 'private',
    turns: [{ text: 'untranslated' }, {
      ...turn, element, history: ['private'], reason: 'private', error: 'private',
      reply: { ...turn.reply, extra: 'private' },
    }],
  });
  assert.deepEqual(record.turns, [turn]);
  assert.doesNotMatch(JSON.stringify(record), /private/);
  assert.equal(meeting({ turns: [{ ...turn, text: 'sk-fake-api-key-for-tests' }] }).turns[0].text, '[redacted]');
});

test('history redacts credential-shaped text in Japanese and suppresses unusable reply readings', () => {
  const token = 'ek_synthetic-token-for-history';
  const key = 'sk-synthetic-key-for-history';
  assert.equal(meeting({ id: token }), null);
  const record = meeting({ turns: [{
    ...turn, text: '開始' + token + '終了', translation: 'Translation ' + key, reading: token,
    reply: { es: 'Respuesta ' + token, ja: key, romaji: 'Kana ' + key },
  }] });
  assert.doesNotMatch(JSON.stringify(record), /synthetic/);
  assert.equal(record.turns[0].text, '開始[redacted]終了');
  assert.equal(record.turns[0].reply.romaji, '');
});

test('Meet titles keep descriptive text and omit room links, codes and credentials', () => {
  assert.equal(meetingTitle('  Meet -  朝会   第2週  '), '朝会 第2週');
  assert.equal(meetingTitle('Sprint planning – Google Meet'), 'Sprint planning');
  assert.equal(meetingTitle('Meet - Meet-up'), 'Meet-up');
  assert.equal(meetingTitle('Meet - End-to-end review', '', 'a-b-c'), 'End-to-end review');
  assert.equal(meetingTitle('Meet - Release A-B-C', '', 'a-b-c'), '');
  assert.equal(meetingTitle('Google Meet | Delivery\u202e\nreview'), 'Delivery review');
  for (const title of [
    null, 42, {}, '', 'Google Meet', 'Meet - Meeting', 'abc-defg-hij', 'Review | ABC-DEFG-HIJ',
    'https://example.org/private', 'example.org/private', 'meet.google.com/lookup/private', 'person@example.org',
    'Meet - sk-synthetic-key-for-history', 'ek_synthetic-token-for-history', 'x'.repeat(161),
  ]) {
    assert.equal(meetingTitle(title), '');
    assert.ok(!Object.hasOwn(meeting({ title }), 'title'));
  }
  const apiKey = 'fake-key-for-history';
  assert.ok(!Object.hasOwn(meeting({ title: 'Review ' + apiKey, apiKey }), 'title'));
});

test('encrypted history stores optional titles and speaker numbers without participant identifiers', async () => {
  const data = storage();
  const speakers = [1, 2, 1, 10000, 10001, -1, 0, 1.5, '1', 'private-id', null];
  const turns = speakers.map(speaker => ({
    ...turn, speaker, participantId: 'private-id', speakerName: 'private-name', color: 'private-color',
  }));
  const record = meeting({ title: 'Meet - Sprint planning', turns });
  assert.equal(record.title, 'Sprint planning');
  assert.deepEqual(record.turns.slice(0, 4).map(item => item.speaker), [1, 2, 1, 10000]);
  assert.ok(record.turns.slice(4).every(item => !Object.hasOwn(item, 'speaker')));
  assert.doesNotMatch(JSON.stringify(record), /private/);
  assert.equal(await saveMeeting(record), true);
  assert.doesNotMatch(JSON.stringify(data), /Sprint planning|speaker|元気/);
  assert.deepEqual(await listMeetings(), [record]);
});

test('history preserves the reply language and never restores an imitation reading or a draft', () => {
  const ja = '昨日の夜、もう追加しました。';
  const en = 'I already added it last night.';
  const es = 'Anoche ya lo agregué.';
  const reply = { en, ja, romaji: 'Kinō no yoru, mō tsuika shimashita.' };
  const record = meeting({ turns: [
    { ...turn, provisional: true },
    { ...turn, reply },
    { ...turn, reply: { es, ja, romaji: 'Anoche ya lo agregue.' } },
    { ...turn, reply: { en, ja } },
  ] });
  assert.deepEqual(record.turns.map(t => t.reply), [
    reply, { es, ja, romaji: '' }, { en, ja, romaji: '' },
  ]);
});

test('encrypted history keeps validated source languages and filters non-Japanese readings', async () => {
  const data = storage();
  const record = meeting({ target: 'es', turns: [
    { ...turn, sourceLanguage: 'ja', translation: '¿Cómo estás?' },
    { sourceLanguage: 'en', text: 'All good.', translation: 'Todo bien.', reading: 'All good.' },
    { sourceLanguage: 'mul', text: 'Yes, 大丈夫です。', translation: 'Sí, estoy bien.', reading: 'Daijōbu desu.' },
    { sourceLanguage: 'sk-synthetic-key-for-history', text: 'Thanks.', translation: 'Gracias.' },
    turn,
    { ...turn, sourceLanguage: 'ja', translation: '¿Cómo estás?', reading: 'Como estas.' },
  ] });
  assert.deepEqual(record.turns.map(item => item.sourceLanguage), ['ja', 'en', 'mul', undefined, undefined, 'ja']);
  assert.deepEqual(record.turns.map(item => item.reading), [turn.reading, '', 'Daijōbu desu.', '', turn.reading, '']);
  assert.equal(Object.hasOwn(record.turns[3], 'sourceLanguage'), false);
  assert.equal(Object.hasOwn(record.turns[4], 'sourceLanguage'), false);
  assert.equal(await saveMeeting(record), true);
  assert.doesNotMatch(JSON.stringify(data), /sourceLanguage|All good|Daijōbu/);
  assert.deepEqual(await listMeetings(), [record]);
});

test('saving requires explicit opt-in and never writes a plaintext fallback', async () => {
  const data = storage();
  const record = meeting();
  for (const flag of [false, undefined, 'true']) {
    data.profile.saveHistory = flag;
    assert.equal(await saveMeeting(record), false);
  }
  data.profile.saveHistory = true;
  assert.equal(await saveMeeting(null), false);
  assert.equal(await saveMeeting({ ...record, source: 'video' }), false);
  assert.equal(await saveMeeting(record), true);
  assert.doesNotMatch(JSON.stringify(data), /How are you|元気|Genki/);
  assert.deepEqual(await listMeetings(), [record]);
  chrome.storage.local.set = async () => { throw new Error('Storage full'); };
  await assert.rejects(saveMeeting(meeting()), /Storage full/);
  assert.deepEqual(await listMeetings(), [record]);
});

test('incremental saves preserve concurrent meetings, and deletion leaves unrelated data intact', async () => {
  const data = storage();
  const a = meeting({ startedAt: Date.now() - 5000 });
  const b = meeting();
  const updated = meeting({ ...a, turns: [turn, { ...turn, time: '01:10' }] });
  await Promise.all([saveMeeting(a), saveMeeting(b), saveMeeting(updated)]);
  assert.deepEqual(await listMeetings(), [b, updated]);
  await deleteMeeting(a.id);
  assert.deepEqual(await listMeetings(), [b]);
  await clearMeetings();
  assert.deepEqual(data, { profile: { saveHistory: true }, unrelated: 42 });
});

test('switching off history waits for the authorized write and prevents later saves', async () => {
  const data = storage();
  const otherPanel = await import('../extension/lib/history.js?opt-out');
  const ready = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const order = [];
  const { local } = chrome.storage;
  const original = local.set;
  local.set = async changes => {
    if (!changes.profile) {
      ready.resolve();
      await resume.promise;
    }
    await original(changes);
    order.push(changes.profile ? 'opt out' : 'write');
  };
  const record = meeting();
  const first = saveMeeting(record);
  await ready.promise;
  const optOut = withProfile(() => local.set({ profile: { saveHistory: false } }));
  const second = otherPanel.saveMeeting({ ...record, turns: [turn, turn] });
  await new Promise(resolve => setImmediate(resolve));
  resume.resolve();
  assert.equal(await first, true);
  await optOut;
  assert.equal(await second, false);
  assert.deepEqual(order, ['write', 'opt out']);
  assert.equal(data.profile.saveHistory, false);
  assert.deepEqual(await listMeetings(), [record]);
});

test('renewed consent never restores queued or late writes from an earlier live meeting', async () => {
  const data = storage();
  const original = meetingWriter('en', assert.fail);
  original.track({ ...turn });
  const [before] = await listMeetings();
  const token = crypto.randomUUID();
  const switchSaving = withProfile(async () => {
    await chrome.storage.local.set({ profile: { saveHistory: false } });
    await chrome.storage.local.set({ profile: { saveHistory: true, historyConsent: token } });
  });
  original.track({ ...turn });
  await switchSaving;
  original.setTitle('Late title');
  assert.deepEqual(await listMeetings(), [before]);
  const current = meetingWriter('en', assert.fail, token);
  current.track({ ...turn });
  assert.equal((await listMeetings()).length, 2);
  data.profile.historyConsent = crypto.randomUUID();
  current.track({ ...turn });
  const saved = (await listMeetings()).find(item => item.id === current.id);
  assert.equal(saved.turns.length, 1);
  assert.ok(!JSON.stringify(saved).includes(token));
});

test('a small backward clock adjustment preserves a recent meeting and its next turn', async t => {
  storage();
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const record = meeting();
  assert.equal(await saveMeeting(record), true);
  now -= 2000;
  assert.deepEqual(await listMeetings(), [record]);
  const updated = { ...record, turns: [turn, turn] };
  assert.equal(await saveMeeting(updated), true);
  now += 2000;
  assert.deepEqual(await listMeetings(), [updated]);
});

test('a large clock rollback sets valid meetings aside until recovery and still expires them at 30 days', async t => {
  const data = storage();
  const start = Date.now();
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const legacy = meeting({ startedAt: start - 1000 });
  assert.equal(await saveMeeting(legacy), true);
  const live = meetingWriter('en', assert.fail);
  live.track({ ...turn });
  const visible = await listMeetings();
  assert.equal(visible.length, 2);
  const original = structuredClone(data);

  now -= 7 * 86400000;
  data['meeting:invalid'] = { startedAt: start, payload: {} };
  assert.deepEqual(await historySummary(), { records: [], pending: 2 });
  assert.deepEqual(data, original);
  live.track({ ...turn });
  assert.deepEqual(await listMeetings(), []);
  now = start;
  visible[0].turns.push(turn);
  assert.deepEqual(await historySummary(), { records: visible, pending: 0 });
  now += 30 * 86400000 - 1;
  assert.deepEqual(await listMeetings(), [visible[0]]);
  now++;
  assert.deepEqual(await historySummary(), { records: [], pending: 0 });
  assert.deepEqual(data, { profile: { saveHistory: true }, unrelated: 42 });
});

test('current meetings take priority over future dates within both archive limits', async t => {
  const data = storage();
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const deferred = meeting();
  await saveMeeting(deferred);
  now -= 3600000;
  for (let i = 0; i < 20; i++) await saveMeeting(meeting({ startedAt: now - i }));
  const { records, pending } = await historySummary();
  assert.equal(records.length, 20);
  assert.equal(pending, 0);
  assert.ok(!data['meeting:' + deferred.id]);

  await clearMeetings();
  now++;
  const long = { ...turn, text: '会'.repeat(680000) };
  const writer = meetingWriter('es', assert.fail);
  writer.track({ ...long });
  assert.equal((await listMeetings()).length, 1);
  now -= 3600000;
  assert.equal((await historySummary()).pending, 1);
  const current = meetingWriter('en', assert.fail);
  current.track({ ...long });
  assert.deepEqual((await listMeetings()).map(item => item.id), [current.id]);
  assert.ok(!Object.keys(data).some(key => key.includes(writer.id)));
  assert.ok(Buffer.byteLength(JSON.stringify(data)) <= 5 * 1024 * 1024);
});

test('deleting one recording blocks already queued updates without affecting a second panel', async () => {
  storage();
  const otherPanel = await import('../extension/lib/history.js?other-window');
  const old = meeting({ startedAt: Date.now() - 2000 });
  const current = meeting({ startedAt: Date.now() - 1000 });
  await Promise.all([saveMeeting(old), otherPanel.saveMeeting(current)]);
  const deleting = otherPanel.deleteMeeting(old.id);
  const stale = saveMeeting({ ...old, title: 'Late title', turns: [...old.turns, turn] });
  await deleting;
  assert.equal(await stale, false);
  assert.equal(await otherPanel.saveMeeting(old), false);
  const updated = { ...current, turns: [...current.turns, turn] };
  assert.equal(await otherPanel.saveMeeting(updated), true);
  assert.deepEqual(await listMeetings(), [updated]);
});

test('a clear stops existing recordings and pending first saves while allowing a new call', async t => {
  const data = storage();
  const otherPanel = await import('../extension/lib/history.js?another-window');
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const saved = meeting({ startedAt: now - 1000 });
  await saveMeeting(saved);
  const pending = meeting();
  const clearing = otherPanel.clearMeetings();
  const firstSave = saveMeeting(pending);
  await clearing;
  assert.equal(await firstSave, false);
  assert.equal(await saveMeeting(saved), false);
  assert.deepEqual(await listMeetings(), []);
  assert.deepEqual(data, { profile: { saveHistory: true }, unrelated: 42 });
  now++;
  const next = meeting();
  assert.equal(await saveMeeting(next), true);
  assert.deepEqual(await otherPanel.listMeetings(), [next]);
});

test('expired, corrupt, and misplaced ciphertext is pruned without losing valid meetings', async t => {
  const data = storage();
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const expired = meeting({ startedAt: now - 30 * 86400000 });
  assert.equal(await saveMeeting(expired), false);
  const valid = meeting();
  await saveMeeting(valid);
  const saved = data['meeting:' + valid.id];
  data['meeting:wrong-id'] = structuredClone(saved);
  data['meeting:expired'] = { ...saved, startedAt: expired.startedAt };
  data['meeting:corrupt'] = { ...saved, payload: {} };
  assert.deepEqual(await listMeetings(), [valid]);
  assert.deepEqual(Object.keys(data).filter(key => key.startsWith('meeting:')), ['meeting:' + valid.id]);
  saved.startedAt--;
  assert.deepEqual(await listMeetings(), []);
});

test('retains the newest twenty meetings and removes the oldest from disk', async () => {
  const data = storage();
  const now = Date.now();
  const records = Array.from({ length: 21 }, (_, i) => meeting({ startedAt: now - i }));
  for (const record of records.slice().reverse()) await saveMeeting(record);
  assert.deepEqual(await listMeetings(), records.slice(0, 20));
  assert.equal(data['meeting:' + records.at(-1).id], undefined);
});

test('bounds long transcripts and total encrypted storage, keeping the most recent turns', async () => {
  const data = storage();
  const long = { ...turn, text: '会'.repeat(350000) };
  const record = meeting({ turns: [long, long, turn] });
  assert.ok(record.truncated);
  assert.equal(record.turns.length, 2);
  assert.deepEqual(record.turns.at(-1), turn);
  const now = Date.now();
  for (let i = 4; i >= 1; i--) await saveMeeting(meeting({ turns: [long], startedAt: now - i }));
  const saved = await listMeetings();
  assert.deepEqual(saved.map(item => item.startedAt), [now - 1, now - 2, now - 3]);
  assert.ok(Buffer.byteLength(JSON.stringify(data)) <= 5 * 1024 * 1024);
});

test('a burst writes one encrypted batch and a late turn changes only its own part', async () => {
  const data = storage();
  const { local } = chrome.storage;
  const save = local.set;
  const writes = [];
  local.set = async changes => {
    writes.push(Object.keys(changes));
    await save(changes);
  };
  const writer = meetingWriter('en', assert.fail);
  const root = 'meeting:' + writer.id;
  const prefix = 'meeting-part:' + writer.id + ':';
  const turns = Array.from({ length: 100 }, (_, i) => ({ ...turn, text: '朝 ' + i, pending: i === 1 }));
  writer.setTitle('Meet - Morning review');
  for (const item of turns) writer.track(item);
  turns[0].text = 'untracked edit';
  const [initial] = await listMeetings();
  assert.equal(initial.turns.length, 99);
  assert.equal(initial.turns[0].text, '朝 0');
  assert.equal(initial.turns[1].text, '朝 2');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].length, 5);
  assert.doesNotMatch(JSON.stringify(data), /Morning review|朝|Genki|reply|untracked/);
  const untouched = data[prefix + 1];
  turns[1].pending = false;
  writer.track(turns[1]);
  const [complete] = await listMeetings();
  assert.equal(complete.turns.length, 100);
  assert.equal(complete.turns[1].text, '朝 1');
  assert.deepEqual(writes[1], [prefix + 0, root]);
  assert.deepEqual(data[prefix + 1], untouched);
  turns[99].reply = { ja: 'はい。', en: 'Yes.', romaji: 'Hai.' };
  writer.track(turns[99]);
  assert.deepEqual((await listMeetings())[0].turns.at(-1).reply, turns[99].reply);
  assert.deepEqual(writes[2], [prefix + 3, root]);
  writer.setTitle('Meet - New title');
  assert.equal((await listMeetings())[0].title, 'New title');
  assert.deepEqual(writes[3], [root]);
});

test('a failed batch leaves the prior meeting readable and retries dirty parts on the next edit', async () => {
  const data = storage();
  const errors = [];
  const writer = meetingWriter('en', error => errors.push(error));
  writer.track({ ...turn });
  const before = await listMeetings();
  const { local } = chrome.storage;
  const save = local.set;
  local.set = async () => { throw new Error('Synthetic storage failure'); };
  writer.track({ ...turn });
  assert.deepEqual(await listMeetings(), before);
  assert.equal(errors.length, 1);
  local.set = save;
  writer.setTitle('Second attempt');
  assert.equal((await listMeetings())[0].turns.length, 2);
  assert.doesNotMatch(JSON.stringify(data), /Second attempt|How are you/);
});

test('edits while storage is busy form a single follow-up batch with the latest completed text', async () => {
  storage();
  const writer = meetingWriter('en', assert.fail);
  const { local } = chrome.storage;
  const save = local.set;
  const busy = Promise.withResolvers();
  const resume = Promise.withResolvers();
  let writes = 0;
  local.set = async changes => {
    writes++;
    busy.resolve();
    await resume.promise;
    await save(changes);
  };
  const first = { ...turn };
  writer.track(first);
  await busy.promise;
  first.translation = 'Corrected';
  writer.track(first);
  writer.track({ ...turn, pending: true });
  writer.track({ ...turn, provisional: true });
  for (let i = 0; i < 50; i++) writer.track({ ...turn });
  resume.resolve();
  const [record] = await listMeetings();
  assert.equal(writes, 2);
  assert.equal(record.turns.length, 51);
  assert.equal(record.turns[0].translation, 'Corrected');
});

test('a failed session check cannot start saving after the initial read recovers', async () => {
  storage();
  const errors = [];
  const { session } = chrome.storage;
  const get = session.get;
  session.get = async () => {
    session.get = get;
    throw new Error('Session unavailable');
  };
  const writer = meetingWriter('es', error => errors.push(error));
  writer.track({ ...turn });
  assert.deepEqual(await listMeetings(), []);
  assert.equal(errors.length, 1);
});

test('part validation and deletion clean up ciphertext while preserving older single-payload records', async () => {
  const data = storage();
  const legacy = meeting({ startedAt: Date.now() - 2000 });
  await saveMeeting(legacy);
  const a = meetingWriter('en', assert.fail);
  const b = meetingWriter('es', assert.fail);
  a.track({ ...turn });
  b.track({ ...turn });
  assert.equal((await listMeetings()).length, 3);
  const part = id => 'meeting-part:' + id + ':0';
  const stale = data[part(a.id)];
  a.track({ ...turn });
  await listMeetings();
  data[part(a.id)] = stale;
  data['meeting-part:orphan:0'] = stale;
  assert.deepEqual((await listMeetings()).map(item => item.id), [b.id, legacy.id]);
  assert.equal(data[part(a.id)], undefined);
  assert.equal(data['meeting-part:orphan:0'], undefined);
  await deleteMeeting(b.id);
  b.track({ ...turn });
  assert.deepEqual(await listMeetings(), [legacy]);
  assert.equal(data[part(b.id)], undefined);
});

test('clear prevents late live parts across clock corrections without blocking new recordings', async t => {
  const data = storage();
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const a = meetingWriter('en', assert.fail);
  a.track({ ...turn });
  await listMeetings();
  const b = meetingWriter('es', assert.fail);
  now -= 2000;
  const clear = clearMeetings();
  b.track({ ...turn });
  await clear;
  a.track({ ...turn });
  assert.deepEqual(await listMeetings(), []);
  assert.deepEqual(data, { profile: { saveHistory: true }, unrelated: 42 });
  now -= 2000;
  const c = meetingWriter('en', assert.fail);
  c.track({ ...turn });
  assert.deepEqual((await listMeetings()).map(item => item.id), [c.id]);
});

test('truncation drops old parts and their replies and counts all encrypted bytes toward eviction', async t => {
  const data = storage();
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const writer = meetingWriter('en', assert.fail);
  const oldest = { ...turn, text: 'oldest'.repeat(500) };
  writer.track(oldest);
  for (let i = 1; i < 32; i++) writer.track({ ...oldest });
  await listMeetings();
  const long = { ...turn, text: '会'.repeat(349400) };
  writer.track({ ...long });
  writer.track({ ...long });
  const [saved] = await listMeetings();
  assert.ok(saved.truncated);
  assert.equal(saved.turns.length, 2);
  assert.equal(data['meeting-part:' + writer.id + ':0'], undefined);
  writer.track(oldest);
  assert.deepEqual(await listMeetings(), [saved]);
  now++;
  const other = meetingWriter('es', assert.fail);
  other.track({ ...long });
  other.track({ ...long });
  assert.deepEqual((await listMeetings()).map(item => item.id), [other.id]);
  assert.ok(!Object.keys(data).some(key => key.includes(writer.id)));
  assert.ok(Buffer.byteLength(JSON.stringify(data)) <= 5 * 1024 * 1024);
});
