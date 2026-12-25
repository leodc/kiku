import { captionReading, replyReading, sourceLanguage } from './interpret.js';
import { speakerNumber } from './meet-speakers.js';
import { containsSecret, redactSecrets } from './secrets.js';
import { withProfile } from './session.js';
import { InvalidEnvelopeError, seal, unseal } from './vault.js';

const prefix = 'meeting:';
const maxMeetings = 20;
const maxAge = 30 * 24 * 60 * 60 * 1000;
// A small correction to the system clock must not erase the latest call.
const clockTolerance = 5 * 60 * 1000;
const recent = (timestamp, now) => Number.isSafeInteger(timestamp) &&
  timestamp > now - maxAge && timestamp <= now + clockTolerance;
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

async function restore(key, entry) {
  try {
    const data = await unseal(entry.payload, key + ':' + entry.startedAt);
    const record = recordMeeting(data);
    return record && key === prefix + record.id && entry.startedAt === record.startedAt ? record : null;
  } catch (error) {
    if (error instanceof InvalidEnvelopeError) return null;
    throw error;
  }
}

async function readAndPrune() {
  const entries = Object.entries(await chrome.storage.local.get(null))
    .filter(([key]) => key.startsWith(prefix))
    .sort(([, a], [, b]) => b?.startedAt - a?.startedAt);
  const keep = [], remove = [];
  const now = Date.now();
  let size = 0;
  for (const [key, entry] of entries) {
    const startedAt = entry?.startedAt;
    if (!recent(startedAt, now) || keep.length >= maxMeetings || size > maxBytes) {
      remove.push(key);
      continue;
    }
    const record = await restore(key, entry);
    if (record) size += key.length + bytes(entry);
    if (record && size <= maxBytes) keep.push(record);
    else remove.push(key);
  }
  if (remove.length) await chrome.storage.local.remove(remove);
  nextExpiry = keep.length ? keep.at(-1).startedAt + maxAge : 0;
  return keep;
}

export function listMeetings() {
  // Queue reads behind completed turns that are still waiting for the profile.
  return withProfile(() => locked(readAndPrune));
}

// A panel can queue a write before another window's deletion notification
// arrives. Check under the same lock as delete/clear, even for the first save.
// Only open sessions can have late writes. Keep no deletion log on disk.
export function wasDeleted(record, barrier) {
  return record.startedAt <= (barrier?.clearedAt ?? 0) || Boolean(barrier?.deleted?.includes(record.id));
}

export async function saveMeeting(record) {
  const safe = recordMeeting(record);
  if (!safe || !recent(safe.startedAt, Date.now())) return false;
  // Match the lock order used by Clear my data. No previously authorized
  // write may land after another panel confirms that saving is off.
  return withProfile(() => locked(async () => {
    const { local, session } = chrome.storage;
    const { historyBarrier } = await session.get('historyBarrier');
    if (wasDeleted(safe, historyBarrier) || (await local.get('profile')).profile?.saveHistory !== true) return false;
    const key = prefix + safe.id;
    const payload = await seal(safe, key + ':' + safe.startedAt);
    await local.set({ [key]: { startedAt: safe.startedAt, payload } });
    // Avoid reading the entire archive for each new turn in the same meeting.
    if (lastSavedId === safe.id && Date.now() < nextExpiry && await local.getBytesInUse(null) <= maxBytes) {
      return true;
    }
    const kept = await readAndPrune();
    lastSavedId = safe.id;
    return kept.some(item => item.id === safe.id);
  }));
}

export function deleteMeeting(id) {
  return locked(async () => {
    if (!validId(id)) return;
    const { local, session } = chrome.storage;
    const { historyBarrier = {} } = await session.get('historyBarrier');
    const deleted = new Set(historyBarrier.deleted);
    deleted.add(id);
    await session.set({ historyBarrier: { ...historyBarrier, deleted: [...deleted] } });
    await local.remove(prefix + id);
    lastSavedId = undefined;
  });
}

export function clearMeetings() {
  return locked(async () => {
    const { local, session } = chrome.storage;
    await session.set({ historyBarrier: { clearedAt: Date.now() } });
    const keys = Object.keys(await local.get(null)).filter(key => key.startsWith(prefix));
    if (keys.length) await local.remove(keys);
    lastSavedId = undefined;
  });
}
