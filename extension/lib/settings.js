import { credentialStore, CredentialChangedError } from './credentials.js';
import { seal, unseal } from './vault.js';

const byId = id => document.getElementById(id);

// Keep credentials separate from the persistent profile and per-window drafts.
export function settingsMenu({ isVideo, isListening, onChange, onKeyChanged }) {
  const dialog = byId('settings-dialog');
  const name = byId('profile-name');
  const key = byId('key');
  const remember = byId('remember-key');
  const remove = byId('remove-key');
  const save = byId('save-settings');
  const status = byId('key-status');
  const error = byId('settings-error');
  const defaults = { aliases: '', romajiOnly: false, showJapanese: false, showRomaji: false, saveHistory: false };
  let revision = 0;
  let profile = defaults;
  let removing = false;
  let editingRevision;
  let wasRemembered;

  const credentials = credentialStore(changed => {
    if (changed) onKeyChanged();
    const { key: configured, remembered } = credentials;
    status.dataset.configured = String(Boolean(configured));
    status.querySelector('span').textContent = configured ? (remembered ? 'Saved here' : 'Session only') :
      remembered ? 'Check key' : 'Set up';
    if (dialog.open && !save.disabled && !key.value && !removing && remember.checked === wasRemembered) {
      resetKeyFields();
    }
  });

  function updateProfile(next = defaults) {
    revision++;
    profile = { ...defaults, ...next };
    onChange(profile);
  }

  async function persist(next) {
    const aliases = next.aliases ? await seal(next.aliases, 'profile:aliases') : '';
    await chrome.storage.local.set({ profile: { ...next, aliases } });
  }

  async function restore(saved) {
    const version = ++revision;
    if (!saved?.aliases || typeof saved.aliases === 'string') {
      updateProfile(saved);
      // Migrate aliases saved before local encryption was introduced.
      if (saved?.aliases) await persist(profile);
      return;
    }
    const aliases = await unseal(saved.aliases, 'profile:aliases');
    if (version === revision) updateProfile({ ...saved, aliases });
  }

  function reveal(visible) {
    key.type = visible ? 'text' : 'password';
    byId('reveal').setAttribute('aria-label', visible ? 'Hide key' : 'Show key');
    byId('reveal').querySelector('use').setAttribute('href', visible ? '#i-hide' : '#i-show');
  }

  function showKeyState() {
    const { key: configured, remembered } = credentials;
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
    wasRemembered = remember.checked = Boolean(credentials.key && credentials.remembered);
    showKeyState();
  }

  function open(focusKey = false) {
    resetKeyFields();
    error.hidden = true;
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
    byId(profile.romajiOnly ? 'romaji-only' : 'romaji-both').checked = true;
    dialog.showModal();
    byId('settings-scroll').scrollTop = 0;
    if (focusKey) key.focus();
  }

  async function saveChanges() {
    if (save.disabled) return;
    save.disabled = true;
    const video = isVideo();
    const next = {
      aliases: video ? profile.aliases : name.value.trim(),
      romajiOnly: video ? profile.romajiOnly : byId('romaji-only').checked,
      showJapanese: byId('show-japanese').checked,
      showRomaji: byId('show-romaji').checked,
      saveHistory: video || isListening() ? profile.saveHistory : byId('save-history').checked,
    };
    const replacement = key.value.trim();
    try {
      // A blank field can change retention without revealing the configured key.
      if (!isListening() && (removing || replacement || remember.checked !== wasRemembered)) {
        if (!removing && !replacement && !credentials.key) {
          error.textContent = 'Enter an API key to remember on this device.';
          error.hidden = false;
          key.focus();
          return;
        }
        await credentials.save({
          expected: editingRevision, replacement, remember: remember.checked, remove: removing,
        });
        resetKeyFields();
      }
      await persist(next);
      updateProfile(next);
      clearInput();
      dialog.close();
    } catch (cause) {
      reveal(false);
      error.textContent = cause instanceof CredentialChangedError ?
        'The key changed in another window. Reopen Settings and try again.' :
        'Kiku couldn’t save all your changes. Check your settings and try again.';
      error.hidden = false;
    } finally {
      save.disabled = false;
    }
  }

  async function load() {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.profile) {
        restore(changes.profile.newValue).catch(() => updateProfile());
      }
    });
    await Promise.all([
      credentials.load(),
      chrome.storage.local.get('profile').then(local => restore(local.profile)),
    ]);
  }

  async function forget() {
    await Promise.all([chrome.storage.local.remove('profile'), credentials.clear()]);
    clearInput();
    name.value = '';
    updateProfile();
  }

  byId('settings').onclick = () => open();
  status.onclick = () => open(true);
  dialog.querySelector('.close').addEventListener('click', clearInput);
  dialog.oncancel = event => {
    if (save.disabled) event.preventDefault();
    else clearInput();
  };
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
    get apiKey() { return credentials.key; },
    get aliases() { return profile.aliases; },
    get saveHistory() { return profile.saveHistory === true; },
    get showJapanese() { return profile.showJapanese; },
    get romajiOnly() { return profile.romajiOnly; },
    get showRomaji() { return profile.showRomaji; },
  };
}
