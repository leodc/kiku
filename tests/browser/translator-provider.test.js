import assert from 'node:assert/strict';
import test from 'node:test';
import { openMeeting } from './helper.js';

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
    const defaults = [source.value, target.value];
    const idle = !probe.permissions.length && !probe.jobs.length && get('translate-settings').hidden;
    submitText('こんにちは');
    await until(() => probe.jobs.length, 'local translation');
    probe.receive({ type: 'final', translation: 'Hola' });
    await until(() => get('translate-output').textContent, 'Spanish output');
    const spanish = get('translate-output').innerText;
    select('translate-target', 'ja');
    const reversed = [source.value, target.value];
    select('translate-source', 'en');
    submitText('Hello');
    await until(() => probe.jobs.length === 2, 'second translation');
    probe.receive({ type: 'final', translation: 'こんにちは' });
    await until(() => get('translate-output').textContent, 'Japanese output');
    return {
      idle, keyReads, defaults, reversed, spanish, jobs: probe.jobs, requests: probe.requests, permissions: probe.permissions,
      provider: get('translate-provider').innerText, description: get('translate-input').ariaDescription,
      sourceVisible: source.checkVisibility(), target: target.selectedOptions[0].textContent,
      japanese: get('translate-output').querySelector('[lang=ja]')?.textContent,
      captures: (await chrome.tabCapture.getCapturedTabs()).length,
    };
  });
  assert.ok(result.idle && result.sourceVisible);
  assert.equal(result.keyReads, 0);
  assert.deepEqual(result.defaults, ['ja', 'es']);
  assert.deepEqual(result.reversed, ['es', 'ja']);
  assert.match(result.provider, /Local/);
  assert.match(result.description, /Mac/);
  assert.match(result.spanish, /Hola/);
  assert.equal(result.target, 'Japanese');
  assert.equal(result.japanese, 'こんにちは');
  assert.deepEqual(result.jobs, [
    { type: 'translate', input: 'ja', target: 'es', text: 'こんにちは' },
    { type: 'translate', input: 'en', target: 'ja', text: 'Hello' },
  ]);
  assert.deepEqual(result.permissions[0], { permissions: ['nativeMessaging'] });
  assert.deepEqual(result.requests, []);
  assert.equal(result.captures, 0);
});

test('a denied or cancelled permission request never forwards the local text', async t => {
  const panel = await openTranslator(t);
  const result = await panel(async until => {
    probe.grant = false;
    select('provider', 'local');
    get('translate-open').click();
    submitText('機密');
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
    submitText('明日');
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
  assert.equal(result.input, '明日');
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
    submitText('明日');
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
