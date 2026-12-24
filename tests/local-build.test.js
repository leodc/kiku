import assert from 'node:assert/strict';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { copyExtension, registerHost, unpackedId } from '../scripts/local-mac.mjs';
import { extensionFiles } from '../scripts/verify-release.mjs';

function temporary(t) {
  const folder = mkdtempSync(join(tmpdir(), 'Kiku Local-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

test('builds a separate local extension with only capture, local UI and packaged assets', t => {
  const extension = join(temporary(t), 'extension');
  copyExtension(extension);
  const files = extensionFiles(extension);
  assert.deepEqual(files, [
    'assets/OFL.txt', 'assets/dm-sans-ext.woff2', 'assets/dm-sans.woff2',
    'assets/icon16.png', 'assets/icon32.png', 'assets/icon48.png', 'assets/icon128.png',
    'assets/kiku.jpg', 'assets/mark.svg', 'background.js', 'lib/capture.js',
    'lib/local-engine.js', 'lib/pcm-worklet.js', 'local.css', 'manifest.json', 'panel.js', 'sidepanel.html',
  ].sort());
  const manifest = JSON.parse(readFileSync(join(extension, 'manifest.json'), 'utf8'));
  assert.deepEqual(Object.keys(manifest).sort(), [
    'manifest_version', 'name', 'description', 'version', 'minimum_chrome_version', 'incognito', 'key',
    'permissions', 'action', 'icons', 'side_panel', 'background', 'content_security_policy',
  ].sort());
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, 'Kiku Local');
  assert.equal(manifest.minimum_chrome_version, '116');
  assert.equal(manifest.incognito, 'not_allowed');
  assert.deepEqual(manifest.permissions, ['sidePanel', 'activeTab', 'tabCapture', 'nativeMessaging']);
  assert.deepEqual(manifest.background, { service_worker: 'background.js', type: 'module' });
  assert.deepEqual(manifest.side_panel, { default_path: 'sidepanel.html' });
  assert.deepEqual(manifest.content_security_policy, {
    extension_pages: "default-src 'self'; object-src 'none'; base-uri 'none'; connect-src 'none'; form-action 'none'; frame-src 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'",
  });
  for (const file of files.filter(name => name.endsWith('.js'))) {
    const code = readFileSync(join(extension, file), 'utf8');
    assert.doesNotMatch(code, /api\.openai\.com|\b(fetch|XMLHttpRequest|WebSocket|EventSource|RTCPeerConnection|sendBeacon)\b/);
    assert.doesNotMatch(code, /chrome\.storage|\b(localStorage|sessionStorage|indexedDB)\b/);
  }
  assert.throws(() => copyExtension(extension), /empty extension directory/);
});

test('registers only this unpacked extension for the current Chrome user and removes only its registration', t => {
  const home = temporary(t);
  const file = join(home, 'Library/Application Support/Google/Chrome/NativeMessagingHosts/com.kiku.local.json');
  registerHost(home, 'uninstall');
  assert.ok(!existsSync(join(home, 'Library')));
  assert.equal(registerHost(home, 'install'), file);
  assert.equal(lstatSync(file).mode & 0o077, 0);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {
    name: 'com.kiku.local',
    description: 'Kiku Local for macOS',
    path: fileURLToPath(new URL('../artifacts/kiku-local/kiku-host', import.meta.url)),
    type: 'stdio',
    allowed_origins: ['chrome-extension://nddkikgmddooiopnomfhodbojkfjjegh/'],
  });
  const unrelated = file + '.other';
  writeFileSync(unrelated, 'keep');
  registerHost(home, 'install');
  registerHost(home, 'uninstall');
  registerHost(home, 'uninstall');
  assert.ok(!existsSync(file));
  assert.equal(readFileSync(unrelated, 'utf8'), 'keep');
});

test('derives the regular unpacked ID from the canonical extension folder', t => {
  const alias = join(temporary(t), 'unpacked');
  symlinkSync(fileURLToPath(new URL('../extension', import.meta.url)), alias);
  assert.match(unpackedId(), /^[a-p]{32}$/);
  assert.equal(unpackedId(alias), unpackedId());
  assert.notEqual(unpackedId(temporary(t)), unpackedId());
});

test('upgrades the standalone host and preserves other authorized unpacked copies', t => {
  const home = temporary(t);
  const regular = unpackedId();
  const other = 'abcdefghijklmnopabcdefghijklmnop';
  const standalone = 'chrome-extension://nddkikgmddooiopnomfhodbojkfjjegh/';
  const file = registerHost(home, 'install');
  const origins = () => JSON.parse(readFileSync(file, 'utf8')).allowed_origins;
  registerHost(home, 'install', regular);
  assert.deepEqual(origins(), [standalone, 'chrome-extension://' + regular + '/']);
  registerHost(home, 'install', other);
  registerHost(home, 'install', regular);
  registerHost(home, 'install');
  assert.throws(() => registerHost(home, 'uninstall', 'b'.repeat(32)), /untouched/);
  assert.throws(() => registerHost(home, 'uninstall'), /untouched/);
  assert.deepEqual(origins(), [standalone, 'chrome-extension://' + regular + '/', 'chrome-extension://' + other + '/']);
  assert.equal(lstatSync(file).mode & 0o077, 0);
  registerHost(home, 'uninstall', regular);
  assert.deepEqual(origins(), [standalone, 'chrome-extension://' + other + '/']);
  registerHost(home, 'uninstall', other);
  assert.ok(!existsSync(file));
  registerHost(home, 'install', regular);
  assert.deepEqual(origins(), [standalone, 'chrome-extension://' + regular + '/']);
  registerHost(home, 'uninstall', regular);
  assert.ok(!existsSync(file));
});

test('rejects malformed or standalone IDs before changing Chrome registration', t => {
  const home = temporary(t);
  for (const id of ['', '*', 'a'.repeat(31), 'b'.repeat(33), 'q'.repeat(32), 'A'.repeat(32),
    'nddkikgmddooiopnomfhodbojkfjjegh', ['a'.repeat(32)], 'a'.repeat(32) + '/', null]) {
    for (const action of ['install', 'uninstall']) {
      assert.throws(() => registerHost(home, action, id), /regular Kiku extension ID/);
    }
  }
  assert.ok(!existsSync(join(home, 'Library')));
});

test('does not overwrite an in-progress change to the allowed extension IDs', t => {
  const home = temporary(t);
  const file = registerHost(home, 'install', unpackedId());
  const saved = readFileSync(file, 'utf8');
  mkdirSync(file + '.lock');
  for (const action of ['install', 'uninstall']) {
    assert.throws(() => registerHost(home, action, 'a'.repeat(32)), { code: 'EEXIST' });
    assert.equal(readFileSync(file, 'utf8'), saved);
    assert.ok(existsSync(file + '.lock'));
  }
});

test('preserves conflicting, malformed and redirected host registrations', t => {
  const home = temporary(t);
  const file = registerHost(home, 'install');
  const own = JSON.parse(readFileSync(file));
  for (const other of [
    JSON.stringify({ ...own, path: '/another/checkout/kiku-host' }),
    JSON.stringify({ ...own, allowed_origins: ['chrome-extension://other/'] }),
    JSON.stringify({ ...own, allowed_origins: [...own.allowed_origins, 'chrome-extension://*/'] }),
    JSON.stringify({ ...own, allowed_origins: [...own.allowed_origins, ...own.allowed_origins] }),
    JSON.stringify({ ...own, allowed_origins: ['chrome-extension://' + unpackedId() + '/'] }),
    JSON.stringify({ ...own, unknown: true }),
    'not JSON',
  ]) {
    writeFileSync(file, other);
    for (const action of ['install', 'uninstall']) {
      assert.throws(() => registerHost(home, action), /untouched/);
      assert.throws(() => registerHost(home, action, unpackedId()), /untouched/);
      assert.equal(readFileSync(file, 'utf8'), other);
    }
  }
  unlinkSync(file);
  const target = join(home, 'elsewhere');
  writeFileSync(target, JSON.stringify(own));
  symlinkSync(target, file);
  for (const action of ['install', 'uninstall']) {
    assert.throws(() => registerHost(home, action), /untouched/);
    assert.ok(lstatSync(file).isSymbolicLink());
  }
});

test('refuses redirected Chrome directories before creating or removing a registration', t => {
  const home = temporary(t);
  const other = temporary(t);
  const file = registerHost(other, 'install');
  mkdirSync(join(home, 'Library'));
  symlinkSync(join(other, 'Library/Application Support'), join(home, 'Library/Application Support'));
  for (const action of ['install', 'uninstall']) {
    assert.throws(() => registerHost(home, action), /Unexpected Chrome directory/);
    assert.ok(existsSync(file));
  }
});
