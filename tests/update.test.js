import assert from 'node:assert/strict';
import test from 'node:test';
let instance = 0;

async function check({ disk = '0.10.0', type = 'development', panels = [], session = {} } = {}) {
  let reloaded = false;
  let checked = false;
  const url = 'chrome-extension://local/manifest.json';
  let start;
  const chrome = {
    windows: { onRemoved: { addListener() {} } },
    action: { onClicked: { addListener() {} } },
    management: { getSelf: async () => ({ installType: type }) },
    storage: { session: { getBytesInUse: async () => Object.keys(session).length } },
    runtime: {
      onMessage: { addListener() {} },
      onStartup: { addListener(listener) { start = listener; } },
      getManifest: () => ({ version: '0.4.0' }),
      getURL: file => 'chrome-extension://local/' + file,
      getContexts: async () => panels,
      reload: () => { reloaded = true; },
    },
  };
  const fetch = async (resource, config) => {
    checked = true;
    assert.equal(resource, url);
    assert.equal(config.cache, 'no-store');
    return Response.json({ version: disk });
  };
  const previous = globalThis.fetch;
  globalThis.chrome = chrome;
  globalThis.fetch = fetch;
  try {
    await import('../extension/background.js?startup=' + ++instance);
    await start();
  } finally {
    globalThis.fetch = previous;
    delete globalThis.chrome;
  }
  return { checked, reloaded };
}

test('startup only activates a newer local build when the profile is idle', async () => {
  assert.deepEqual(await check(), { checked: true, reloaded: true });
  assert.deepEqual(await check({ type: 'normal' }), { checked: false, reloaded: false });
  for (const options of [
    { disk: '0.4.0' }, { disk: '0.3.9' }, { disk: 'invalid' },
    { panels: [{}] }, { session: { draft: 'unsaved' } },
  ]) assert.equal((await check(options)).reloaded, false);
});
