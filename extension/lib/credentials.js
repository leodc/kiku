import { seal, unseal } from './vault.js';

const savedLabel = 'credential:openai';
const sessionLabel = 'credential:session';
const locked = task => navigator.locks.request('kiku-credential', task);

export function validKey(key) {
  // Bearer tokens must be a single printable ASCII value, never a header or prose.
  return typeof key === 'string' && /^[A-Za-z0-9._~-]{8,512}$/.test(key);
}

async function read() {
  const { local, session } = chrome.storage;
  const { rememberedOpenaiKey } = await local.get('rememberedOpenaiKey');
  const { openaiKey } = await session.get('openaiKey');
  const remembered = rememberedOpenaiKey !== undefined;
  // Never fall back to an older session copy if the saved entry is damaged.
  // Reloads discard legacy plaintext session keys. Also remove any left behind.
  if (openaiKey !== undefined && (remembered || typeof openaiKey === 'string')) {
    await session.remove('openaiKey');
  }
  const envelope = remembered ? rememberedOpenaiKey : openaiKey;
  if (envelope && typeof envelope === 'object') {
    try {
      const key = await unseal(envelope, remembered ? savedLabel : sessionLabel);
      if (validKey(key)) return { key, remembered, id: envelope.iv };
    } catch {
      // Keep an unreadable saved entry removable without making it usable.
    }
  }
  return { key: '', remembered };
}

async function write(key, remember) {
  const { local, session } = chrome.storage;
  if (!key) {
    // Remove both copies even if one storage area reports a failure.
    const attempts = await Promise.allSettled([session.remove('openaiKey'), local.remove('rememberedOpenaiKey')]);
    if (attempts.some(result => result.status === 'rejected')) throw new Error('Could not remove the key.');
    return;
  }
  if (!validKey(key)) throw new Error('Invalid API key.');
  // Encrypt first. Remove the previous retention mode before installing the
  // new one so an interrupted write cannot leave two credentials behind.
  const envelope = await seal(key, remember ? savedLabel : sessionLabel);
  if (remember) {
    await session.remove('openaiKey');
    await local.set({ rememberedOpenaiKey: envelope });
  } else {
    await local.remove('rememberedOpenaiKey');
    await session.set({ openaiKey: envelope });
  }
}

export class CredentialChangedError extends Error {}

// Retain only status and the encrypted entry's random identifier between uses.
// Recheck the entry under the shared lock before handing a key to a request.
export function credentialStore(onChange) {
  let current = { configured: false, remembered: false };
  let revision = 0;

  function apply({ key, id, remembered }) {
    const configured = Boolean(key);
    const changed = current.id !== id || current.configured !== configured;
    if (!changed && current.remembered === remembered) return;
    current = { configured, remembered, id };
    revision++;
    onChange(changed);
  }

  async function refresh() {
    try {
      const next = await read();
      apply(next);
      return next.key;
    } catch {
      apply({ key: '', remembered: true });
      throw new Error('Kiku couldn’t read key storage.');
    }
  }

  async function load() {
    chrome.storage.onChanged.addListener((changes, area) => {
      if ((area === 'local' && changes.rememberedOpenaiKey) || (area === 'session' && changes.openaiKey)) {
        locked(refresh).catch(() => {});
      }
    });
    await locked(refresh);
  }

  function getKey() {
    const expected = revision;
    return locked(async () => {
      const key = await refresh();
      if (expected !== revision || !key) throw new Error('Check your API key in Settings.');
      return key;
    });
  }

  async function replace(key, remember) {
    try {
      await write(key, remember);
    } finally {
      // Reflect the actual state even if a storage operation only partly succeeded.
      await refresh();
    }
  }

  function save({ expected, replacement, remember, remove }) {
    return locked(async () => {
      const key = await refresh();
      if (expected !== revision) throw new CredentialChangedError();
      await replace(remove ? '' : replacement || key, remember);
    });
  }

  return {
    load, save, getKey,
    clear: () => locked(() => replace('', false)),
    get configured() { return current.configured; },
    get remembered() { return current.remembered; },
    get revision() { return revision; },
  };
}
