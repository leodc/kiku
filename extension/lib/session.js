import { seal, unseal } from './vault.js';
import { redactSecrets } from './secrets.js';

// Save, migration and profile-wide erasure share a lock across panel windows.
export const withProfile = task => navigator.locks.request('kiku-profile', task);
export const resetId = async () => (await chrome.storage.session.get('dataReset')).dataReset;

export async function protectStorage() {
  for (const area of [chrome.storage.local, chrome.storage.session]) {
    await area.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  }
}

function cleanDraft(data) {
  const draft = {
    target: data?.target === 'en' ? 'en' : 'es',
    context: typeof data?.context === 'string' ? redactSecrets(data.context).slice(0, 4000) : '',
  };
  if (typeof data?.aliases === 'string') draft.aliases = redactSecrets(data.aliases).slice(0, 180);
  return draft;
}

export function loadDraft(id) {
  return withProfile(async () => {
    const saved = (await chrome.storage.session.get(id))[id];
    if (!saved) return {};
    // Extension updates normally discard older, unsealed session entries.
    if (saved.v !== 1) {
      await chrome.storage.session.remove(id);
      return {};
    }
    return { ...cleanDraft(await unseal(saved, id)), epoch: saved.epoch };
  });
}

export function storeDraft(id, data, generation, expectedEpoch = data?.epoch) {
  const draft = cleanDraft(data);
  const epoch = data?.epoch;
  return withProfile(async () => {
    const session = chrome.storage.session;
    const saved = await session.get(['dataReset', id]);
    // Rotating the epoch at Start prevents late input events from restoring
    // a previous call's details, even after reopening this window's panel.
    if (epoch !== undefined && (typeof epoch !== 'string' || !/^[a-f0-9-]{36}$/.test(epoch))) return false;
    if (generation !== saved.dataReset || (expectedEpoch ?? null) !== (saved[id]?.epoch ?? null)) return false;
    const payload = await seal(draft, id);
    if (epoch) payload.epoch = epoch;
    await session.set({ [id]: payload });
    return true;
  });
}

export async function clearDrafts() {
  const session = chrome.storage.session;
  const drafts = Object.keys(await session.get(null)).filter(key => key.startsWith('draft:'));
  if (drafts.length) await session.remove(drafts);
}
