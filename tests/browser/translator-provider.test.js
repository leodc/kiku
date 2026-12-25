import assert from 'node:assert/strict';
import test from 'node:test';
import { checkLocalLanguageSwaps, openMeeting } from './helper.js';

async function openTranslator(t) {
  const { panel } = await openMeeting(t);
  await panel(async until => {
    const get = window.get = id => document.getElementById(id);
    await until(() => get('start').onclick && !document.body.inert, 'panel setup');
    const probe = window.probe = { jobs: [], permissions: [], requests: [], closed: 0, grant: true };
    chrome.permissions.contains = async () => Boolean(probe.allowed);
    chrome.permissions.request = async request => {
      probe.permissions.push(request);
      probe.allowed = await probe.grant;
      return probe.allowed;
    };
    chrome.runtime.connectNative = name => {
      if (name !== 'com.kiku.local' || !probe.allowed) throw new Error('Unexpected helper connection');
      return {
        onMessage: { addListener: callback => { probe.receive = callback; } },
        onDisconnect: { addListener: callback => { probe.lost = callback; } },
        postMessage: message => probe.jobs.push(message),
        disconnect() { probe.closed++; },
      };
    };
    window.fetch = (url, { signal }) => {
      probe.requests.push(url);
      probe.signal = signal;
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    };
    window.select = (id, value) => {
      get(id).value = value;
      get(id).dispatchEvent(new Event('change', { bubbles: true }));
    };
    window.submitText = text => {
      get('translate-input').value = text;
      get('translate-input').dispatchEvent(new Event('input', { bubbles: true }));
      get('translate-submit').click();
    };
  });
  return panel;
}

test('Local translates typed text without a key, capture or network and returns Japanese script', async t => {
  const panel = await openTranslator(t);
  const result = await panel(async until => {
    let keyReads = 0;
    for (const storage of [chrome.storage.session, chrome.storage.local]) {
      const read = storage.get.bind(storage);
      storage.get = key => {
        if (key === 'openaiKey' || key === 'rememberedOpenaiKey') keyReads++;
        return read(key);
      };
    }
    select('provider', 'local');
    get('translate-open').click();
    const source = get('translate-source');
    const target = get('translate-target');
    const defaults = [source.value, target.value, get('translate-input').placeholder];
    const label = target.selectedOptions[0].textContent;
    const idle = !probe.permissions.length && !probe.jobs.length && get('translate-settings').hidden;
    submitText('Hola');
    await until(() => probe.jobs.length, 'local translation');
    probe.receive({ type: 'final', translation: 'こんにちは' });
    await until(() => get('translate-output').textContent, 'Japanese output');
    const japanese = get('translate-output').querySelector('[lang=ja]')?.textContent;
    select('translate-target', 'es');
    const reversed = [source.value, target.value];
    submitText('こんにちは');
    await until(() => probe.jobs.length === 2, 'second translation');
    probe.receive({ type: 'final', translation: 'Hola' });
    await until(() => get('translate-output').textContent, 'Spanish output');
    return {
      idle, keyReads, defaults, label, reversed, japanese,
      jobs: probe.jobs, requests: probe.requests, permissions: probe.permissions,
      provider: get('translate-provider').innerText, description: get('translate-input').ariaDescription,
      sourceVisible: source.checkVisibility(), spanish: get('translate-output').querySelector('[lang=es]')?.textContent,
      captures: (await chrome.tabCapture.getCapturedTabs()).length,
    };
  });
  assert.ok(result.idle && result.sourceVisible);
  assert.equal(result.keyReads, 0);
  assert.deepEqual(result.defaults, ['es', 'ja', 'Type Spanish…']);
  assert.deepEqual(result.reversed, ['ja', 'es']);
  assert.match(result.provider, /Local/);
  assert.match(result.description, /Mac/);
  assert.equal(result.spanish, 'Hola');
  assert.equal(result.label, 'Japanese');
  assert.equal(result.japanese, 'こんにちは');
  assert.deepEqual(result.jobs, [
    { type: 'translate', input: 'es', target: 'ja', text: 'Hola' },
    { type: 'translate', input: 'ja', target: 'es', text: 'こんにちは' },
  ]);
  assert.deepEqual(result.permissions[0], { permissions: ['nativeMessaging'] });
  assert.deepEqual(result.requests, []);
  assert.equal(result.captures, 0);
});

test('Local follows the reversed caption languages until a manual choice or draft, then resets on reopen', async t => {
  const panel = await openTranslator(t);
  const result = await panel(() => {
    const pair = () => [get('translate-source').value, get('translate-target').value];
    const reopen = () => { get('translate-close').click(); get('translate-open').click(); };
    select('source', 'video');
    select('provider', 'local');
    get('translate-open').click();
    const video = pair();
    select('local-language', 'en');
    const speech = pair();
    get('en').click();
    const englishOnly = pair();
    select('translate-target', 'es');
    get('es').click();
    const manual = pair();
    reopen();
    const input = get('translate-input');
    input.value = 'Hasta mañana';
    input.dispatchEvent(new Event('input'));
    select('local-language', 'ja');
    get('en').click();
    const draft = [...pair(), input.value];
    reopen();
    return {
      video, speech, englishOnly, manual, draft, reopened: [...pair(), input.value],
      jobs: probe.jobs, requests: probe.requests,
    };
  });
  assert.deepEqual(result, {
    video: ['es', 'ja'], speech: ['es', 'en'], englishOnly: ['en', 'ja'], manual: ['en', 'es'],
    draft: ['es', 'en', 'Hasta mañana'], reopened: ['en', 'ja', ''], jobs: [], requests: [],
  });
});

test('Local swaps the typed language pair when either selector matches the other', async t => {
  const panel = await openTranslator(t);
  await panel(() => {
    select('provider', 'local');
    get('translate-open').click();
  });
  await checkLocalLanguageSwaps(panel, 'translate-source', 'translate-target');
  assert.equal(await panel(() => probe.permissions.length + probe.jobs.length + probe.requests.length), 0);
});

test('a denied or cancelled permission request never forwards the local text', async t => {
  const panel = await openTranslator(t);
  const result = await panel(async until => {
    probe.grant = false;
    select('provider', 'local');
    get('translate-open').click();
    submitText('Confidencial');
    await until(() => !get('translate-error').hidden, 'permission error');
    probe.grant = new Promise(resolve => { probe.complete = resolve; });
    get('translate-submit').click();
    await until(() => probe.permissions.length === 2, 'pending permission dialog');
    select('provider', 'openai');
    probe.complete(true);
    await new Promise(resolve => setTimeout(resolve, 0));
    return {
      jobs: probe.jobs, requests: probe.requests, cleared: get('translator').hidden &&
        !get('translate-input').value && !get('translate-output').textContent && get('translate-error').hidden,
    };
  });
  assert.ok(result.cleared);
  assert.deepEqual(result.jobs, []);
  assert.deepEqual(result.requests, []);
});

test('a missing Chrome native API after permission approval keeps typed text in the panel', async t => {
  const panel = await openTranslator(t);
  const result = await panel(async until => {
    chrome.runtime.connectNative = undefined;
    select('provider', 'local');
    get('translate-open').click();
    submitText('Mañana');
    await until(() => !get('translate-error').hidden, 'missing native API');
    return {
      allowed: probe.allowed, requests: probe.requests, jobs: probe.jobs,
      message: get('translate-error').textContent, input: get('translate-input').value,
    };
  });
  assert.ok(result.allowed);
  assert.deepEqual(result.requests, []);
  assert.deepEqual(result.jobs, []);
  assert.match(result.message, /reopen Kiku/);
  assert.equal(result.input, 'Mañana');
});

test('switching providers cancels typed requests in both directions without a cloud fallback', async t => {
  const panel = await openTranslator(t);
  const result = await panel(async until => {
    get('settings').click();
    get('key').value = 'sk-test-fake-key-for-offline-checks';
    get('save-settings').click();
    await until(() => !get('settings-dialog').open, 'test settings');
    get('translate-open').click();
    submitText('A cloud request');
    await until(() => probe.signal, 'pending OpenAI request');
    select('provider', 'local');
    const cancelled = probe.signal.aborted && get('translator').hidden && !get('translate-input').value;
    get('translate-open').click();
    submitText('Mañana');
    await until(() => probe.jobs.length, 'local request');
    probe.lost();
    await until(() => !get('translate-error').hidden, 'local error');
    get('translate-submit').click();
    await until(() => probe.jobs.length === 2, 'local retry');
    select('provider', 'openai');
    probe.receive({ type: 'final', translation: 'late' });
    get('translate-open').click();
    return {
      cancelled, closed: probe.closed, requests: probe.requests,
      cleared: !get('translate-input').value && !get('translate-output').textContent && get('translate-error').hidden,
      provider: get('translate-provider').innerText, description: get('translate-input').ariaDescription,
      hidden: get('translate-source').hidden, target: get('translate-target').selectedOptions[0].textContent,
    };
  });
  assert.ok(result.cancelled && result.cleared && result.hidden);
  assert.equal(result.closed, 2);
  assert.equal(result.target, 'Rōmaji');
  assert.match(result.provider, /OpenAI/);
  assert.match(result.description, /OpenAI/);
  assert.deepEqual(result.requests, ['https://api.openai.com/v1/responses']);
});
