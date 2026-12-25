import { containsSecret } from './secrets.js';
import { translate } from './translate.js';
import { translate as translateLocal } from './local-engine.js';

const byId = id => document.getElementById(id);

// Typed text belongs to the footer and never becomes part of the meeting draft.
export function textTranslator({ settings, appendLine, isLocal, allowLocal, localDirection }) {
  const section = byId('translator');
  const opener = byId('translate-open');
  const input = byId('translate-input');
  const source = byId('translate-source');
  const target = byId('translate-target');
  const japanese = target.querySelector('option[value="ja"]');
  const submit = byId('translate-submit');
  const addKey = byId('translate-settings');
  const count = byId('translate-count');
  const error = byId('translate-error');
  const output = byId('translate-output');
  let pending;
  let edited = false;

  function refresh() {
    const local = isLocal();
    // Once the user starts a reply, caption changes must leave its languages alone.
    if (local && !edited) [source.value, target.value] = localDirection();
    const ready = local || settings.configured;
    input.placeholder = local ? 'Type ' + source.selectedOptions[0].textContent + '…' :
      target.value === 'ja' ? 'Type a phrase…' : 'Type Japanese…';
    addKey.hidden = ready;
    submit.hidden = !ready;
    submit.disabled = !ready || !input.value.trim() || Boolean(pending);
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
    const local = isLocal();
    section.hidden = true;
    opener.hidden = false;
    opener.setAttribute('aria-expanded', 'false');
    input.value = '';
    edited = false;
    source.hidden = !local;
    target.value = 'ja';
    japanese.textContent = local ? 'Japanese' : 'Rōmaji';
    japanese.setAttribute('aria-label', local ? 'Japanese' : 'Japanese in rōmaji');
    byId('translate-provider').textContent = local ? 'Local · Mac' : 'OpenAI · API charges apply';
    submit.title = local ? 'Translate on this Mac (Enter)' : 'Translate with OpenAI (Enter) · API charges apply';
    input.setAttribute('aria-description', local ?
      'Enter translates this text on your Mac. Shift+Enter adds a line.' :
      'Enter sends this text to OpenAI. API charges apply. Shift+Enter adds a line.');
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
    const local = isLocal();
    const text = input.value.trim();
    const language = target.value;
    refresh();
    try {
      const apiKey = local ? undefined : await settings.getApiKey();
      if (request.signal.aborted) return;
      if (containsSecret(text, apiKey)) {
        input.value = '';
        throw new Error('Kiku removed a possible API key. Enter keys only in Settings.');
      }
      const options = { target: language, text, signal: request.signal };
      if (local) {
        await allowLocal();
        if (request.signal.aborted) return;
        const translation = await translateLocal({ ...options, input: source.value });
        if (request.signal.aborted) return;
        appendLine(output, language, translation);
      } else {
        const result = await translate({ ...options, apiKey });
        if (request.signal.aborted) return;
        if (language === 'ja' && result.reading) {
          appendLine(output, 'romaji', result.reading);
        } else {
          appendLine(output, language, result.translation);
          if (language === 'ja') appendLine(output, 'romaji', '');
        }
      }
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
  for (const field of [source, target]) {
    field.onchange = () => {
      edited = true;
      if (isLocal() && source.value === target.value) {
        const other = field === source ? target : source;
        other.value = field.value === 'ja' ? 'es' : 'ja';
      }
      invalidate();
      input.focus({ preventScroll: true });
    };
  }
  input.oninput = () => {
    edited = true;
    invalidate();
  };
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
  reset();
  return { keyChanged: invalidate, reset, refresh };
}
