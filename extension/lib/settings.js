import { containsSecret, redactSecrets } from './secrets.js';
import { withProfile, resetId, clearDrafts } from './session.js';
import { credentialStore, CredentialChangedError, validKey } from './credentials.js';
import { seal, unseal } from './vault.js';

const byId = id => document.getElementById(id);

// Keep credentials separate from the persistent profile and per-window drafts.
export function settingsMenu({ isVideo, isListening, onChange, onKeyChanged, onReset }) {
  const dialog = byId('settings-dialog');
  const name = byId('profile-name');
  const key = byId('key');
  const remember = byId('remember-key');
  const remove = byId('remove-key');
  const save = byId('save-settings');
  const status = byId('key-status');
  const error = byId('settings-error');
  const defaults = {
    aliases: '', romajiOnly: false, showJapanese: false, showRomaji: false, saveHistory: false, previews: true,
  };
  let generation, profileId, editingProfile, editingGeneration;
  let profile = defaults;
  let profileReady = false;
  let removing = false;
  let editingRevision;
  let wasRemembered;

  const credentials = credentialStore(changed => {
    if (changed) onKeyChanged();
    const { configured, remembered } = credentials;
    status.dataset.configured = String(Boolean(configured));
    status.querySelector('span').textContent = configured ? (remembered ? 'Saved here' : 'Session only') :
      remembered ? 'Check API key' : 'Set up API key';
    if (dialog.open && !save.disabled && !key.value && !removing && remember.checked === wasRemembered) {
      resetKeyFields();
    }
  });

  function updateProfile(next = defaults, id, ready = true) {
    profileReady = ready;
    profileId = id;
    profile = next;
    onChange(profile);
  }

  async function persist(next) {
    const aliases = next.aliases ? await seal(next.aliases, 'profile:aliases') : '';
    const id = crypto.randomUUID();
    await chrome.storage.local.set({ profile: { ...next, aliases, id } });
    updateProfile(next, id);
  }

  async function restore() {
    const { profile: saved } = await chrome.storage.local.get('profile');
    if (!saved) return updateProfile();
    const raw = typeof saved.aliases === 'object' && saved.aliases ?
      await unseal(saved.aliases, 'profile:aliases') : saved.aliases;
    const next = {
      aliases: typeof raw === 'string' ? redactSecrets(raw).slice(0, 180) : '',
      romajiOnly: saved.romajiOnly === true,
      showJapanese: saved.showJapanese === true,
      showRomaji: saved.showRomaji === true,
      previews: saved.previews !== false,
      saveHistory: saved.saveHistory === true,
    };
    if (next.saveHistory && typeof saved.historyConsent === 'string' && /^[a-f0-9-]{36}$/.test(saved.historyConsent)) {
      next.historyConsent = saved.historyConsent;
    }
    // Migrate old profiles, allowing only known preferences and sanitized names.
    if (!saved.id || (raw && typeof saved.aliases === 'string') || next.aliases !== (raw || '') ||
        saved.historyConsent !== next.historyConsent) {
      return persist(next);
    }
    updateProfile(next, saved.id);
  }

  function reveal(visible) {
    key.type = visible ? 'text' : 'password';
    byId('reveal').setAttribute('aria-label', visible ? 'Hide key' : 'Show key');
    byId('reveal').querySelector('use').setAttribute('href', visible ? '#i-hide' : '#i-show');
  }

  function showKeyState() {
    const { configured, remembered } = credentials;
    remember.disabled = key.disabled = isListening() || removing;
    key.placeholder = removing ? 'Will be removed when you save' : configured ? '••••••••  ·  Key configured' : 'sk-…';
    byId('reveal').hidden = key.disabled || !key.value;
    remove.hidden = (!configured && !remembered) || isListening();
    remove.textContent = removing ? 'Undo' : 'Remove key';
    const hint = byId('key-hint');
    if (isListening()) hint.textContent = 'Stop listening before changing the key.';
    else if (removing) hint.textContent = 'Saving will delete the key from this profile and all its open Kiku panels.';
    else if (remembered && !configured && !key.value) {
      hint.textContent = 'Kiku couldn’t read the saved key. Enter a replacement or choose Remove key.';
    } else if (remember.checked) {
      hint.textContent = 'Encrypted across updates and restarts. Anyone with access to this profile can use the key.';
    } else if (remembered) {
      hint.textContent = 'Saving will delete the saved copy and keep the key only for this session.';
    } else {
      hint.textContent = 'With this off, Chrome clears the key on restart, reload or update.';
    }
  }

  function clearInput() {
    key.value = '';
    reveal(false);
    removing = false;
  }

  function resetKeyFields() {
    clearInput();
    editingRevision = credentials.revision;
    wasRemembered = remember.checked = Boolean(credentials.configured && credentials.remembered);
    showKeyState();
  }

  function open(focusKey = false) {
    editingProfile = profileId;
    editingGeneration = generation;
    resetKeyFields();
    error.hidden = profileReady;
    if (!profileReady) error.textContent = 'Kiku couldn’t read your profile. You can still remove a stored key.';
    const video = isVideo();
    byId('profile-field').hidden = byId('storage-settings').hidden = byId('reply-settings').hidden = video;
    name.value = video ? '' : profile.aliases;
    byId('profile-hint').textContent = isListening() ?
      'Name changes apply the next time you start listening.' :
      'Separate names with commas.';
    byId('save-history').checked = profile.saveHistory;
    byId('save-history').disabled = isListening();
    byId('show-japanese').checked = profile.showJapanese;
    byId('show-romaji').checked = profile.showRomaji;
    byId('preview-settings').hidden = video;
    byId('previews').checked = profile.previews;
    byId(profile.romajiOnly ? 'romaji-only' : 'romaji-both').checked = true;
    dialog.showModal();
    byId('settings-scroll').scrollTop = 0;
    if (focusKey) key.focus();
  }

  async function saveChanges() {
    if (save.disabled || !dialog.open) return;
    const video = isVideo();
    const next = {
      aliases: video ? profile.aliases : name.value.trim(),
      romajiOnly: video ? profile.romajiOnly : byId('romaji-only').checked,
      showJapanese: byId('show-japanese').checked,
      showRomaji: byId('show-romaji').checked,
      previews: video ? profile.previews : byId('previews').checked,
      saveHistory: video || isListening() ? profile.saveHistory : byId('save-history').checked,
    };
    // Only a fresh opt-in authorizes a new generation of recordings. Keep
    // earlier profiles without a generation valid until saving is switched off.
    if (next.saveHistory && !profile.saveHistory) next.historyConsent = crypto.randomUUID();
    else if (next.saveHistory && profile.historyConsent) next.historyConsent = profile.historyConsent;
    // Snapshot the intent before waiting for a lock or reading encrypted data.
    const edit = {
      expected: editingRevision, replacement: key.value.trim(),
      remember: remember.checked, remove: removing,
    };
    const editKey = !isListening() && (edit.remove || edit.replacement || edit.remember !== wasRemembered);
    const expectedProfile = editingProfile;
    const expectedGeneration = editingGeneration;
    reveal(false);
    if (edit.replacement && !validKey(edit.replacement)) {
      error.textContent = 'Enter just the API key without spaces or labels.';
      error.hidden = false;
      return;
    }
    if (editKey && !edit.remove && !edit.replacement && !credentials.configured) {
      error.textContent = 'Enter an API key to remember on this device.';
      error.hidden = false;
      key.focus();
      return;
    }

    const fields = [...dialog.querySelectorAll('input, button')].filter(field => !field.disabled);
    for (const field of fields) field.disabled = true;
    try {
      await withProfile(async () => {
        const saved = (await chrome.storage.local.get('profile')).profile;
        const canSaveProfile = profileReady && expectedProfile === saved?.id;
        if (expectedGeneration !== await resetId() || !dialog.open) throw new CredentialChangedError();
        if (!canSaveProfile && !edit.remove) throw new CredentialChangedError();
        // An unrelated damaged profile must never prevent key removal. Leave
        // unreadable preferences untouched and still enforce the key revision.
        if (canSaveProfile && next.aliases) {
          const existing = credentials.configured ? await credentials.getKey() : '';
          if (edit.remove) {
            next.aliases = redactSecrets(next.aliases, existing);
          } else if (containsSecret(next.aliases, edit.replacement) || containsSecret(next.aliases, existing)) {
            error.textContent = 'Remove the API key from your aliases.';
            error.hidden = false;
            return;
          }
        }
        if (editKey) {
          await credentials.save(edit);
          resetKeyFields();
        }
        if (canSaveProfile) await persist(next);
        clearInput();
        dialog.close();
      });
    } catch (cause) {
      clearInput();
      error.textContent = cause instanceof CredentialChangedError ?
        'Settings changed in another window. Reopen Settings and try again.' :
        'Kiku couldn’t save all your changes. Check your settings and try again.';
      error.hidden = false;
    } finally {
      for (const field of fields) field.disabled = false;
      showKeyState();
    }
  }

  function reset(next) {
    if (next === generation) return;
    generation = next;
    clearInput();
    name.value = '';
    dialog.close();
    updateProfile();
    onReset();
  }

  async function load() {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'session' && changes.dataReset) reset(changes.dataReset.newValue);
      if (area === 'local' && changes.profile) {
        withProfile(restore).catch(() => updateProfile(defaults, undefined, false));
      }
    });
    await credentials.load();
    await withProfile(async () => {
      generation = await resetId();
      await restore();
    });
  }

  function forget(clearHistory) {
    return withProfile(async () => {
      const results = await Promise.allSettled([
        chrome.storage.local.remove(['profile', 'processing']), credentials.clear(), clearDrafts(), clearHistory(),
      ]);
      const dataReset = crypto.randomUUID();
      await chrome.storage.session.set({ dataReset });
      reset(dataReset);
      if (results.some(result => result.status === 'rejected')) throw new Error('Incomplete reset.');
    });
  }

  byId('settings').onclick = () => open();
  status.onclick = () => open(true);
  dialog.querySelector('.close').addEventListener('click', clearInput);
  dialog.oncancel = event => {
    if (save.disabled) event.preventDefault();
    else clearInput();
  };
  dialog.onclose = () => {
    if (dialog.open) return;
    clearInput();
    name.value = '';
  };
  window.addEventListener('blur', () => reveal(false));
  document.addEventListener('visibilitychange', () => { if (document.hidden) reveal(false); });
  window.addEventListener('pagehide', clearInput);
  key.oninput = remember.onchange = showKeyState;
  byId('reveal').onclick = () => reveal(key.type === 'password');
  remove.onclick = () => {
    key.value = '';
    reveal(false);
    removing = !removing;
    showKeyState();
  };
  save.onclick = saveChanges;
  dialog.onkeydown = event => {
    if (event.key === 'Enter' && [name, key].includes(event.target) && !event.isComposing) saveChanges();
  };

  return {
    load, open, forget,
    getApiKey: credentials.getKey,
    get configured() { return credentials.configured; },
    get generation() { return generation; },
    get aliases() { return profile.aliases; },
    get saveHistory() { return profile.saveHistory === true; },
    get historyConsent() { return profile.historyConsent; },
    get showJapanese() { return profile.showJapanese; },
    get romajiOnly() { return profile.romajiOnly; },
    get showRomaji() { return profile.showRomaji; },
    get previews() { return profile.previews; },
  };
}
