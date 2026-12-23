import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8');

async function check({ disk = '0.10.0', type = 'development', panels = [], session = {} } = {}) {
  let reloaded = false;
  let checked = false;
  const url = 'chrome-extension://local/manifest.json';
  const chrome = {
    action: { onClicked: { addListener() {} } },
    management: { getSelf: async () => ({ installType: type }) },
    storage: { session: { get: async () => session } },
    runtime: {
      onStartup: { addListener() {} },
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
  await runInNewContext(source + '\nactivateLocalUpdate()', { chrome, fetch });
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
