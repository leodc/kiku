import { containsSecret } from './secrets.js';
import { translate } from './translate.js';

const byId = id => document.getElementById(id);

// Typed text belongs to the footer and never becomes part of the meeting draft.
export function textTranslator({ settings, appendLine }) {
  const section = byId('translator');
  const opener = byId('translate-open');
  const input = byId('translate-input');
  const target = byId('translate-target');
  const submit = byId('translate-submit');
  const addKey = byId('translate-settings');
  const count = byId('translate-count');
  const error = byId('translate-error');
  const output = byId('translate-output');
  let pending;

  function refresh() {
    input.placeholder = target.value === 'ja' ? 'Type a phrase…' : 'Type Japanese…';
    addKey.hidden = Boolean(settings.configured);
    submit.hidden = !settings.configured;
    submit.disabled = !settings.configured || !input.value.trim() || Boolean(pending);
    submit.setAttribute('aria-busy', Boolean(pending));
    submit.setAttribute('aria-label', pending ? 'Translating…' : 'Translate');
    count.hidden = input.value.length < input.maxLength - 200;
    count.textContent = input.value.length + ' / ' + input.maxLength;
  }

  function invalidate() {
    pending?.abort();
    pending = null;
    error.hidden = true;
    error.textContent = '';
    output.replaceChildren();
    refresh();
  }

  function reset() {
    section.hidden = true;
    opener.hidden = false;
    opener.setAttribute('aria-expanded', 'false');
    input.value = '';
    target.value = 'ja';
    invalidate();
  }

  function close() {
    const restoreFocus = section.contains(document.activeElement) || document.activeElement === document.body;
    reset();
    if (restoreFocus) opener.focus({ preventScroll: true });
  }

  async function run() {
    if (section.hidden || submit.disabled) return;
    invalidate();
    const request = pending = new AbortController();
    const language = target.value;
    refresh();
    try {
      const apiKey = await settings.getApiKey();
      if (request.signal.aborted) return;
      if (containsSecret(input.value, apiKey)) {
        input.value = '';
        throw new Error('Kiku removed a possible API key. Enter keys only in Settings.');
      }
      const result = await translate({
        apiKey, target: language, text: input.value, signal: request.signal,
      });
      if (request.signal.aborted) return;
      if (language === 'ja') appendLine(output, 'romaji', result.reading);
      else appendLine(output, language, result.translation);
      output.scrollTop = 0;
    } catch (cause) {
      if (request.signal.aborted) return;
      error.textContent = cause.message;
      error.hidden = false;
    } finally {
      if (request === pending) {
        pending = null;
        refresh();
      }
    }
  }

  opener.onclick = () => {
    opener.hidden = true;
    opener.setAttribute('aria-expanded', 'true');
    section.hidden = false;
    refresh();
    input.focus({ preventScroll: true });
  };
  byId('translate-close').onclick = close;
  target.onchange = () => {
    invalidate();
    input.focus({ preventScroll: true });
  };
  input.oninput = invalidate;
  input.onkeydown = event => {
    if (event.key !== 'Enter' || event.isComposing || event.shiftKey) return;
    event.preventDefault();
    run();
  };
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.isComposing && !section.hidden && !document.querySelector(':modal')) close();
  });
  submit.onclick = run;
  addKey.onclick = () => settings.open(true);
  window.addEventListener('pagehide', reset);
  return { keyChanged: invalidate, reset };
}
