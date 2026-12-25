import assert from 'node:assert/strict';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { copyExtension, demoProfile, localMac, registerHost, unpackedId } from '../scripts/local-mac.mjs';
import { extensionFiles } from '../scripts/verify-release.mjs';

function temporary(t) {
  const folder = mkdtempSync(join(tmpdir(), 'Kiku Local-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

// Use disposable output paths and a compiler double. Never install into a real profile.
function fixture(t) {
  const home = temporary(t);
  const folder = join(home, 'artifacts');
  const installed = join(folder, 'kiku-local');
  const development = join(folder, 'kiku-local-dev');
  const registration = join(home, 'Library/Application Support/Google/Chrome/NativeMessagingHosts/com.kiku.local.json');
  const run = (action, version, id) => localMac(action, {
    home, folder, id,
    compile(stage) { writeFileSync(join(stage, 'kiku-host'), version); },
  });
  return { home, folder, installed, development, registration, run };
}

test('isolates development builds and both demo profiles from an existing installation', t => {
  const { folder, installed, development, registration, run } = fixture(t);
  run('install', 'installed');
  const binary = join(installed, 'kiku-host');
  const panel = join(installed, 'extension/panel.js');
  writeFileSync(panel, 'existing panel');
  const original = readFileSync(registration, 'utf8');
  const before = [binary, panel, registration].map(path => lstatSync(path).ino);
  assert.throws(() => demoProfile(temporary(t), true, folder), /local:build/);
  run('build', 'first');
  run('build', 'second');
  for (const combined of [false, true]) {
    const temp = temporary(t);
    const { extension, profile } = demoProfile(temp, combined, folder);
    assert.equal(profile, join(temp, 'Library/Application Support/Google/Chrome'));
    assert.equal(extension, combined ? fileURLToPath(new URL('../extension', import.meta.url)) :
      join(development, 'extension'));
    const demo = JSON.parse(readFileSync(join(profile, 'NativeMessagingHosts/com.kiku.local.json')));
    assert.equal(demo.path, join(development, 'kiku-host'));
    assert.equal(readFileSync(demo.path, 'utf8'), 'second');
    assert.equal(demo.allowed_origins.includes('chrome-extension://' + unpackedId() + '/'), combined);
  }
  assert.deepEqual([binary, panel, registration].map(path => lstatSync(path).ino), before);
  assert.equal(readFileSync(binary, 'utf8'), 'installed');
  assert.equal(readFileSync(panel, 'utf8'), 'existing panel');
  assert.equal(readFileSync(registration, 'utf8'), original);
});

test('updates the original standalone layout in place without rewriting the registration or adding IDs', t => {
  const { home, installed, registration, run } = fixture(t);
  const extension = join(installed, 'extension');
  copyExtension(extension);
  renameSync(join(extension, 'lib/local-engine.js'), join(extension, 'engine.js'));
  renameSync(join(extension, 'lib/pcm-worklet.js'), join(extension, 'pcm-worklet.js'));
  const binary = join(installed, 'kiku-host');
  writeFileSync(binary, 'original');
  registerHost(home, 'install', undefined, { output: installed });
  for (const ids of [[], ['c'.repeat(32), 'd'.repeat(32)]]) {
    for (const id of ids) registerHost(home, 'install', id, { output: installed });
    const original = readFileSync(registration, 'utf8');
    const inode = lstatSync(registration).ino;
    run('build', 'experimental');
    run('update', 'reviewed ' + ids.length);
    assert.equal(readFileSync(binary, 'utf8'), 'reviewed ' + ids.length);
    assert.ok(existsSync(join(extension, 'lib/local-engine.js')));
    assert.ok(!existsSync(join(extension, 'engine.js')));
    assert.equal(readFileSync(registration, 'utf8'), original);
    assert.equal(lstatSync(registration).ino, inode);
  }
});

test('requires a matching registration for updates and preserves the helper on conflicts and failures', t => {
  const { home, folder, registration, installed, run } = fixture(t);
  assert.throws(() => run('update', 'unexpected'), /local:install/);
  assert.throws(() => run('update', 'unexpected', unpackedId()), /Usage/);
  assert.ok(!existsSync(folder) && !existsSync(join(home, 'Library')));
  run('install', 'initial');
  const original = readFileSync(registration, 'utf8');
  const other = JSON.stringify({ ...JSON.parse(original), path: '/other/checkout/kiku-host' });
  writeFileSync(registration, other);
  for (const action of ['install', 'update']) {
    assert.throws(() => run(action, 'unexpected'), /untouched/);
    assert.equal(readFileSync(registration, 'utf8'), other);
  }
  writeFileSync(registration, original);
  assert.throws(() => localMac('update', { home, folder, compile() { throw new Error('Build failed'); } }), /Build failed/);
  const extra = join(installed, 'extension/unrelated.txt');
  writeFileSync(extra, 'keep');
  assert.throws(() => run('update', 'unexpected'), /Unexpected files/);
  assert.equal(readFileSync(extra, 'utf8'), 'keep');
  assert.equal(readFileSync(join(installed, 'kiku-host'), 'utf8'), 'initial');
  assert.equal(readFileSync(registration, 'utf8'), original);
  assert.ok(!existsSync(registration + '.lock'));
});

test('refuses a development path redirected to the installed helper', t => {
  const { folder, installed, development, run } = fixture(t);
  run('install', 'initial');
  symlinkSync(installed, development);
  assert.throws(() => run('build', 'demo'), /symbolic link/);
  assert.throws(() => demoProfile(temporary(t), true, folder), /local:build/);
  assert.equal(readFileSync(join(installed, 'kiku-host'), 'utf8'), 'initial');
});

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
