import { containsSecret } from './secrets.js';
import { translate } from './translate.js';

const byId = id => document.getElementById(id);

// The dialog owns its request and text. It never reads or changes the meeting draft.
export function textTranslator({ settings, appendLine }) {
  const dialog = byId('translator');
  const input = byId('translate-input');
  const target = byId('translate-target');
  const submit = byId('translate-submit');
  const addKey = byId('translate-settings');
  const error = byId('translate-error');
  const output = byId('translate-output');
  let pending;

  function refresh() {
    addKey.hidden = Boolean(settings.configured);
    submit.hidden = !settings.configured;
    submit.disabled = !settings.configured || !input.value.trim() || Boolean(pending);
    submit.querySelector('span').textContent = pending ? 'Translating…' : 'Translate';
    byId('translate-count').textContent = input.value.length;
  }

  function invalidate() {
    pending?.abort();
    pending = null;
    error.hidden = true;
    error.textContent = '';
    output.replaceChildren();
    refresh();
  }

  function open(live) {
    byId('translate-live-hint').hidden = !live;
    refresh();
    dialog.showModal();
    input.focus();
  }

  function clear() {
    input.value = '';
    invalidate();
  }

  async function run() {
    if (!dialog.open || submit.disabled) return;
    invalidate();
    const request = pending = new AbortController();
    refresh();
    try {
      const apiKey = await settings.getApiKey();
      if (request.signal.aborted) return;
      if (containsSecret(input.value, apiKey)) {
        input.value = '';
        throw new Error('Kiku removed a possible API key. Enter keys only in Settings.');
      }
      const result = await translate({
        apiKey, target: target.value, text: input.value, signal: request.signal,
      });
      if (request.signal.aborted || !dialog.open) return;
      if (result.reading) appendLine(output, 'romaji', result.reading);
      appendLine(output, target.value, result.translation);
      output.scrollIntoView({ block: 'nearest' });
    } catch (cause) {
      if (request.signal.aborted || !dialog.open) return;
      error.textContent = cause.message;
      error.hidden = false;
      error.scrollIntoView({ block: 'nearest' });
    } finally {
      if (request === pending) {
        pending = null;
        refresh();
      }
    }
  }

  byId('translate-open').onclick = () => open(false);
  byId('translate-live').onclick = () => open(true);
  target.onchange = () => {
    input.placeholder = target.value === 'ja' ? 'Type in Spanish or English…' : 'Type in Japanese…';
    invalidate();
    input.focus();
  };
  input.oninput = invalidate;
  input.onkeydown = event => {
    if (event.key !== 'Enter' || event.isComposing || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    run();
  };
  submit.onclick = run;
  addKey.onclick = () => settings.open(true);
  dialog.onclose = clear;
  window.addEventListener('pagehide', clear);
  return {
    keyChanged: invalidate,
    reset() { clear(); dialog.close(); },
  };
}
