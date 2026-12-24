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
    return cleanDraft(await unseal(saved, id));
  });
}

export function storeDraft(id, data, generation) {
  const draft = cleanDraft(data);
  return withProfile(async () => {
    if (generation !== await resetId()) return;
    await chrome.storage.session.set({ [id]: await seal(draft, id) });
  });
}

export async function clearDrafts() {
  const session = chrome.storage.session;
  const drafts = Object.keys(await session.get(null)).filter(key => key.startsWith('draft:'));
  if (drafts.length) await session.remove(drafts);
}
