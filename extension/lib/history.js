import { captionReading, replyReading, sourceLanguage } from './interpret.js';
import { speakerNumber } from './meet-speakers.js';
import { containsSecret, redactSecrets } from './secrets.js';
import { withProfile } from './session.js';
import { InvalidEnvelopeError, seal, unseal } from './vault.js';

const prefix = 'meeting:';
const partPrefix = 'meeting-part:';
const partKey = (id, part) => partPrefix + id + ':' + part;
const partLength = 32;
const maxMeetings = 20;
const maxAge = 30 * 24 * 60 * 60 * 1000;
// Small clock corrections leave recent calls visible. Keep larger offsets
// out of search until the device clock catches up.
const clockTolerance = 5 * 60 * 1000;
const unexpired = (timestamp, now) => Number.isSafeInteger(timestamp) && timestamp > now - maxAge;
const future = (timestamp, now) => timestamp > now + clockTolerance;
const maxBytes = 5 * 1024 * 1024;
const maxMeetingBytes = 2 * 1024 * 1024;
const encoder = new TextEncoder();
const bytes = value => encoder.encode(JSON.stringify(value)).length;
const validId = id => typeof id === 'string' && /^[\w-]{1,80}$/.test(id) && !/^(?:sk-|ek_)/.test(id);
const clean = value => typeof value === 'string' ? redactSecrets(value.trim()) : '';

// Meet may use the room code or URL in place of a human-readable title.
// Keep that information and accidental credentials out of the archive.
export function meetingTitle(value, apiKey = '', room = '') {
  if (typeof value !== 'string' || value.length > 512 || containsSecret(value, apiKey)) return '';
  const title = value.replace(/[\p{Bidi_Control}\u200b\ufeff]/gu, '').replace(/\s+/gu, ' ').trim()
    .replace(/^(?:Google )?Meet(?: -|- | ?[–—|:])/i, '')
    .replace(/(?: -|- |[–—|:] ?)(?:Google )?Meet$/i, '').trim();
  if (!title || title.length > 160 || containsSecret(title, apiKey)) return '';
  if (/^(?:(?:google )?meet|(?:untitled |video |instant )?meeting|google meet meeting|ビデオ会議)$/i.test(title)) return '';
  if (room && title.toLowerCase().includes(room.toLowerCase())) return '';
  if (/\b[a-z]{3}-[a-z]{4}-[a-z]{3}\b|meet\.google\.com/i.test(title)) return '';
  if (/:\/\/|www\.|\.[a-z]{2,}[/?#]|mailto:|@|\[redacted\]/i.test(title)) return '';
  return title;
}

// Copy only completed turns. A live turn can contain DOM nodes, internal history,
// and errors. A session also contains notes and a credential.
function snapshot(turn) {
  if (!turn || turn.provisional) return null;
  const text = clean(turn.text);
  const translation = clean(turn.translation);
  if (!text || !translation) return null;
  const source = sourceLanguage(turn.sourceLanguage);
  // Earlier versions saved Spanish meanings even in English meetings.
  const language = clean(turn.reply?.en) ? 'en' : 'es';
  const meaning = clean(turn.reply?.[language]);
  const ja = clean(turn.reply?.ja);
  const reading = clean(turn.reply?.romaji);
  const romaji = reading.includes('[redacted]') ? '' : replyReading(reading, meaning);
  return {
    time: typeof turn.time === 'string' && /^\d+:[0-5]\d$/.test(turn.time) ? turn.time : '',
    ...(speakerNumber(turn.speaker) && { speaker: turn.speaker }),
    ...(source && { sourceLanguage: source }),
    text, translation, reading: captionReading(clean(turn.reading), text, source, translation),
    addressed: turn.addressed === true,
    reply: ja && meaning ? { [language]: meaning, ja, romaji } : null,
  };
}

export function recordMeeting(session) {
  if (session?.source !== 'meet') return null;
  const { id = crypto.randomUUID(), startedAt, target, turns } = session;
  if (!validId(id) || !Number.isSafeInteger(startedAt) || startedAt <= 0 ||
      !['es', 'en'].includes(target) || !Array.isArray(turns)) return null;

  const record = { id, source: 'meet', startedAt, target, turns: [], truncated: session.truncated === true };
  const title = meetingTitle(session.title, session.apiKey);
  if (title) record.title = title;
  let size = bytes(record);
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = snapshot(turns[i]);
    if (!turn) continue;
    size += bytes(turn) + 1;
    if (size > maxMeetingBytes) {
      record.truncated = true;
      break;
    }
    record.turns.push(turn);
  }
  if (!record.turns.length) return null;
  record.turns.reverse();
  return record;
}

// Each Chrome window has its own panel. Keep records independent and serialize
// writes and eviction across panels so a cleanup cannot race a newer save.
const locked = action => navigator.locks.request('kiku-meeting-history', action);
let lastSavedId;
let nextExpiry = 0;

async function restore(key, entry, stored) {
  try {
    const data = await unseal(entry.payload, key + ':' + entry.startedAt);
    if (!data || key !== prefix + data.id || entry.startedAt !== data.startedAt) return null;
    const parts = [];
    // Previous releases kept the whole meeting in one encrypted payload.
    // New indexes bind the ordered parts to their exact encrypted versions.
    if (Array.isArray(data.parts)) {
      data.turns = [];
      let previous = -1;
      for (const pair of data.parts) {
        if (!Array.isArray(pair)) return null;
        const [number, iv] = pair;
        if (!Number.isSafeInteger(number) || number <= previous) return null;
        previous = number;
        const name = partKey(data.id, number);
        if (!stored[name] || stored[name].iv !== iv) return null;
        const turns = await unseal(stored[name], name + ':' + data.startedAt);
        if (!Array.isArray(turns) || !turns.length || turns.length > partLength) return null;
        data.turns.push(...turns);
        parts.push(name);
      }
    }
    const record = recordMeeting(data);
    return record ? { record, parts } : null;
  } catch (error) {
    if (error instanceof InvalidEnvelopeError) return null;
    throw error;
  }
}

async function readAndPrune() {
  const stored = await chrome.storage.local.get(null);
  const now = Date.now();
  const current = [], deferred = [];
  // Unreferenced parts include interrupted truncations and evicted records.
  const remove = new Set(Object.keys(stored).filter(key => key.startsWith(partPrefix)));
  for (const [key, entry] of Object.entries(stored)) {
    if (!key.startsWith(prefix)) continue;
    if (!unexpired(entry?.startedAt, now)) remove.add(key);
    else if (future(entry.startedAt, now)) deferred.push(key);
    else current.push(key);
  }

  // Both groups share the storage and count limits. A clock change alone
  // never removes a valid entry or lets it displace a current meeting.
  const newest = (a, b) => stored[b].startedAt - stored[a].startedAt;
  const records = [];
  let size = 0, pending = 0, expiry = Infinity;
  for (const key of [...current.sort(newest), ...deferred.sort(newest)]) {
    if (records.length + pending >= maxMeetings || size > maxBytes) {
      remove.add(key);
      continue;
    }
    const entry = stored[key];
    const saved = await restore(key, entry, stored);
    if (saved) {
      size += key.length + bytes(entry);
      for (const name of saved.parts) size += name.length + bytes(stored[name]);
      if (size <= maxBytes) {
        expiry = Math.min(expiry, entry.startedAt + maxAge);
        if (future(entry.startedAt, now)) pending++;
        else records.push(saved.record);
        for (const name of saved.parts) remove.delete(name);
        continue;
      }
    }
    remove.add(key);
  }
  if (remove.size) await chrome.storage.local.remove([...remove]);
  nextExpiry = Number.isFinite(expiry) ? expiry : 0;
  return { records, pending };
}

export function historySummary() {
  // Queue reads behind completed turns that are still waiting for the profile.
  return withProfile(() => locked(readAndPrune));
}

export async function listMeetings() {
  return (await historySummary()).records;
}

// A panel can queue a write before another window's deletion notification
// arrives. Check under the same lock as delete/clear, even for the first save.
// Only open sessions can have late writes. Keep no deletion log on disk.
export function wasDeleted(record, barrier) {
  if (barrier?.deleted?.includes(record.id)) return true;
  return Object.hasOwn(record, 'generation') ? record.generation !== barrier?.generation :
    record.startedAt <= (barrier?.clearedAt ?? 0);
}

export async function saveMeeting(record) {
  const safe = recordMeeting(record);
  // Reject a supplied future timestamp. A live writer owns its start time and
  // can keep appending to the same encrypted meeting after a clock change.
  if (!safe || future(safe.startedAt, Date.now())) return false;
  return write(safe, () => ({ index: safe, changes: {} }));
}

function write(record, prepare) {
  // Match the lock order used by Clear my data. No previously authorized
  // write may land after another panel confirms that saving is off.
  return withProfile(() => locked(async () => {
    const { local, session } = chrome.storage;
    const { historyBarrier } = await session.get('historyBarrier');
    if (!unexpired(record.startedAt, Date.now()) || wasDeleted(record, historyBarrier)) return false;
    const { profile } = await local.get('profile');
    // A quick off/on cycle may finish before a different panel sees either
    // notification. Its old call must never use the renewed consent.
    if (profile?.saveHistory !== true ||
        (Object.hasOwn(record, 'historyConsent') && record.historyConsent !== profile.historyConsent)) return false;
    const { id, startedAt } = record;
    const key = prefix + id;
    const { index, changes, removed, committed } = await prepare();
    const payload = await seal(index, key + ':' + startedAt);
    // Publish the index and every changed part together. Retry failed writes
    // with fresh encryption before reusing any cached part references.
    changes[key] = { startedAt, payload };
    await local.set(changes);
    if (removed?.length) await local.remove(removed);
    committed?.();
    // Avoid reading the entire archive for each new turn in the same meeting.
    if (index.parts && lastSavedId === id && Date.now() < nextExpiry && await local.getBytesInUse(null) <= maxBytes) {
      return true;
    }
    const { records } = await readAndPrune();
    lastSavedId = id;
    return records.some(item => item.id === id);
  }));
}

// Assign positions on first sight so a late translation or requested reply
// updates its original part. Keep only sanitized snapshots, never live cards.
export function meetingWriter(target, onError, historyConsent) {
  if (!['en', 'es'].includes(target)) return;
  const id = crypto.randomUUID();
  const startedAt = Date.now();
  const header = { id, source: 'meet', startedAt, target, truncated: false };
  const positions = new WeakMap();
  const parts = new Map();
  const obsolete = new Set();
  let next = 0, first = 0, size = 0, queued;
  // Fail closed if the initial session read fails.
  const record = { id, startedAt, setTitle, track, historyConsent, generation: Symbol() };
  // Use a session generation for live calls so clock corrections on either
  // side of Clear history cannot revive a call or block the following one.
  locked(async () => {
    record.generation = (await chrome.storage.session.get('historyBarrier')).historyBarrier?.generation;
  }).catch(onError);

  function replace(position, turn) {
    const number = Math.floor(position / partLength);
    const slot = position % partLength;
    const rows = parts.get(number)?.rows.slice() ?? [];
    if (rows[slot]) size -= bytes(rows[slot]) + 1;
    rows[slot] = turn;
    if (turn) size += bytes(turn) + 1;
    if (rows.some(Boolean)) {
      parts.set(number, { rows });
      obsolete.delete(partKey(id, number));
    } else if (parts.delete(number)) obsolete.add(partKey(id, number));
  }

  async function prepare() {
    queued = undefined;
    const pages = [...parts].sort(([a], [b]) => a - b);
    const removed = [...obsolete];
    const index = { ...header };
    const changes = {};
    index.parts = await Promise.all(pages.map(async ([number, part]) => {
      if (part.iv) return [number, part.iv];
      const name = partKey(id, number);
      const payload = await seal(part.rows.filter(Boolean), name + ':' + startedAt);
      changes[name] = payload;
      return [number, payload.iv];
    }));
    return {
      index, changes, removed,
      committed() {
        // replace() creates a new part if the user edits during encryption.
        pages.forEach(([, part], i) => { part.iv = index.parts[i][1]; });
        for (const name of removed) obsolete.delete(name);
      },
    };
  }

  function schedule() {
    const available = maxMeetingBytes - bytes({ ...header, turns: [] });
    while (size > available) {
      header.truncated = true;
      replace(first++, null);
    }
    // Fold bursts into the next write while waiting for the locks. No timer
    // or final flush is required when the user stops listening.
    if (queued || !parts.size) return;
    const task = queued = write(record, prepare);
    task.catch(onError).finally(() => { if (queued === task) queued = undefined; });
  }

  function setTitle(value) {
    const title = meetingTitle(value);
    if (!title || title === header.title) return;
    header.title = title;
    schedule();
  }

  function track(turn) {
    if (!turn || turn.provisional) return;
    if (!positions.has(turn)) positions.set(turn, next++);
    const position = positions.get(turn);
    if (position < first || turn.pending || !turn.translation) return;
    const saved = snapshot(turn);
    if (!saved || bytes(saved) + 1 > maxMeetingBytes - bytes({ ...header, turns: [] })) return;
    replace(position, saved);
    schedule();
  }
  return record;
}

export function deleteMeeting(id) {
  return locked(async () => {
    if (!validId(id)) return;
    const { local, session } = chrome.storage;
    const { historyBarrier = {} } = await session.get('historyBarrier');
    const deleted = new Set(historyBarrier.deleted);
    deleted.add(id);
    await session.set({ historyBarrier: { ...historyBarrier, deleted: [...deleted] } });
    const parts = Object.keys(await local.get(null)).filter(key => key.startsWith(partPrefix + id + ':'));
    await local.remove([prefix + id, ...parts]);
    lastSavedId = undefined;
  });
}

export function clearMeetings() {
  return locked(async () => {
    const { local, session } = chrome.storage;
    await session.set({ historyBarrier: { clearedAt: Date.now(), generation: crypto.randomUUID() } });
    const keys = Object.keys(await local.get(null)).filter(key => key.startsWith(prefix) || key.startsWith(partPrefix));
    if (keys.length) await local.remove(keys);
    lastSavedId = undefined;
  });
}
