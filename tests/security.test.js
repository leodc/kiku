import assert from 'node:assert/strict';
import test from 'node:test';
import { protectStorage } from '../extension/lib/session.js';
import { validKey } from '../extension/lib/credentials.js';

test('restricts both storage areas to trusted contexts and reports any failure', async t => {
  const calls = [];
  globalThis.chrome = { storage: Object.fromEntries(['local', 'session'].map(area => [area, {
    async setAccessLevel({ accessLevel }) { calls.push([area, accessLevel]); },
  }])) };
  t.after(() => { delete globalThis.chrome; });
  await protectStorage();
  assert.deepEqual(calls, [['local', 'TRUSTED_CONTEXTS'], ['session', 'TRUSTED_CONTEXTS']]);
  chrome.storage.session.setAccessLevel = async () => { throw new Error('unavailable'); };
  await assert.rejects(protectStorage(), /unavailable/);
});

test('API keys must be single bounded tokens without labels, spaces or controls', () => {
  assert.ok(validKey('sk-proj-fake-key-for-tests'));
  for (const value of ['', undefined, 'key', 'Bearer test-token', 'my test token', 'test-key\r\n', 'x'.repeat(513)]) {
    assert.ok(!validKey(value));
  }
});

test('only the bundled panel can request a window-scoped draft write', async t => {
  let receive;
  globalThis.chrome = {
    action: { onClicked: { addListener() {} } },
    windows: { onRemoved: { addListener() {} } },
    runtime: {
      id: 'local', getURL: path => 'chrome-extension://local/' + path,
      onMessage: { addListener(listener) { receive = listener; } },
      onStartup: { addListener() {} },
    },
  };
  t.after(() => { delete globalThis.chrome; });
  await import('../extension/background.js?draft');
  const sender = { id: 'local', url: chrome.runtime.getURL('sidepanel.html') };
  const message = { type: 'storeDraft', id: 'draft:6' };
  for (const invalid of [{}, { ...sender, id: 'other' }, { ...sender, url: 'https://example.invalid/' }]) {
    assert.equal(receive(message, invalid, assert.fail), false);
  }
  for (const id of ['openaiKey', 'profile', 'dataReset', 'draft:2:3', ['draft:1']]) {
    assert.equal(receive({ ...message, id }, sender, assert.fail), false);
  }
  assert.equal(receive({ ...message, type: 'other' }, sender, assert.fail), false);
});
