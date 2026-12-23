import { seal, unseal } from './vault.js';

const label = 'credential:openai';
const locked = task => navigator.locks.request('kiku-credential', task);

async function read() {
  const { rememberedOpenaiKey } = await chrome.storage.local.get('rememberedOpenaiKey');
  if (rememberedOpenaiKey === undefined) {
    const { openaiKey } = await chrome.storage.session.get('openaiKey');
    return { key: typeof openaiKey === 'string' ? openaiKey : '', remembered: false };
  }
  // Keep a damaged entry removable. Never substitute a stale session credential.
  try {
    const key = await unseal(rememberedOpenaiKey, label);
    if (typeof key === 'string' && key.trim()) return { key, remembered: true };
  } catch {
    // The vault may be temporarily unavailable. Only an explicit edit replaces the entry.
  }
  return { key: '', remembered: true };
}

async function write(key, remember) {
  const { local, session } = chrome.storage;
  if (key && remember) {
    const rememberedOpenaiKey = await seal(key, label);
    await local.set({ rememberedOpenaiKey });
    await session.remove('openaiKey');
  } else {
    if (key) await session.set({ openaiKey: key });
    else await session.remove('openaiKey');
    await local.remove('rememberedOpenaiKey');
  }
}

export class CredentialChangedError extends Error {}

// Panels in separate windows share one credential. Re-read under the same lock
// after storage notifications so intermediate writes cannot restore an old key.
export function credentialStore(onChange) {
  let current = { key: '', remembered: false };
  let revision = 0;

  function apply(next) {
    const changed = current.key !== next.key;
    if (!changed && current.remembered === next.remembered) return;
    current = next;
    revision++;
    onChange(changed);
  }

  async function refresh() {
    try {
      apply(await read());
    } catch {
      apply({ key: '', remembered: true });
      throw new Error('Kiku couldn’t read key storage.');
    }
  }

  async function load() {
    await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
    chrome.storage.onChanged.addListener((changes, area) => {
      if ((area === 'local' && changes.rememberedOpenaiKey) || (area === 'session' && changes.openaiKey)) {
        locked(refresh).catch(() => {}); // refresh already cleared the unusable credential.
      }
    });
    await locked(refresh);
  }

  function save({ expected, replacement, remember, remove }) {
    return locked(async () => {
      await refresh();
      if (expected !== revision) throw new CredentialChangedError();
      const key = remove ? '' : replacement || current.key;
      await write(key, remember);
      apply({ key, remembered: Boolean(key && remember) });
    });
  }

  function clear() {
    return locked(async () => {
      await write('', false);
      apply({ key: '', remembered: false });
    });
  }

  return {
    load, save, clear,
    get key() { return current.key; },
    get remembered() { return current.remembered; },
    get revision() { return revision; },
  };
}
