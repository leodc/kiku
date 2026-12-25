import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extensionFiles } from '../scripts/verify-release.mjs';

const script = fileURLToPath(new URL('../scripts/mac-update.sh', import.meta.url));
const source = fileURLToPath(new URL('../extension', import.meta.url));
const read = path => readFileSync(path, 'utf8');
const manifest = JSON.parse(read(new URL('../extension/manifest.json', import.meta.url)));
const previousPermissions = ['sidePanel', 'activeTab', 'tabCapture', 'storage'];
const previousPolicy = "default-src 'self'; object-src 'none'; base-uri 'none'; connect-src 'self' https://api.openai.com; form-action 'none'";
const reviewedPolicy = previousPolicy + "; frame-src 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'";

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'Kiku & mock-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const origin = join(home, 'remote');
  const bin = join(home, 'bin');
  const root = join(home, 'Library/Application Support/Kiku');
  const live = join(root, 'extension');
  const plist = join(home, 'Library/LaunchAgents/com.leodc.kiku.update.plist');
  mkdirSync(bin);
  const tree = join(origin, 'extension');
  mkdirSync(join(tree, 'assets'), { recursive: true });
  mkdirSync(join(tree, 'lib'));
  const env = { HOME: home, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const git = (...args) => execFileSync('git', args, { cwd: origin, env, stdio: 'pipe' });
  git('init', '-q', '--template=', '-b', 'main');
  git('config', 'user.name', 'Kiku Test');
  git('config', 'user.email', 'test@example.invalid');
  writeFileSync(join(origin, 'update.sh'), 'touch "$HOME/executed"');
  function release(version, tag = 'v' + version, changes = {}, edit = () => {}) {
    const policy = ['0.6.0', '0.7.0'].includes(version) ? previousPolicy : reviewedPolicy;
    // Start with the same tree the ZIP tests check. Omit files introduced after this version.
    for (const file of extensionFiles(source)) {
      if (policy === previousPolicy && ['lib/secrets.js', 'lib/session.js'].includes(file)) continue;
      if (/^0\.[0-8]\./.test(version) && file === 'lib/meet-speakers.js') continue;
      if (/^0\.[0-9]\./.test(version) && ['lib/local-engine.js', 'lib/pcm-worklet.js'].includes(file)) continue;
      copyFileSync(join(source, file), join(tree, file));
    }
    writeFileSync(join(tree, 'manifest.json'), JSON.stringify({
      ...manifest, version,
      permissions: /^0\.[0-8]\./.test(version) ? previousPermissions : manifest.permissions,
      optional_permissions: /^0\.[0-9]\./.test(version) ? undefined : manifest.optional_permissions,
      content_security_policy: { extension_pages: policy },
      background: policy === previousPolicy ? { service_worker: 'background.js' } : manifest.background,
      ...changes,
    }));
    edit(tree);
    git('add', '.');
    git('commit', '-qm', 'Release ' + version);
    git('tag', '-a', tag, '-m', tag);
  }

  // Substitute a local fixture for exactly the expected SSH remote. Git can
  // never access the network and launchctl never contacts a real launch agent.
  const mock = (name, content) => writeFileSync(join(bin, name), content, { mode: 0o700 });
  mock('git', `#!/bin/bash
set -eu
[[ "$GIT_ALLOW_PROTOCOL" == ssh && "$GIT_TERMINAL_PROMPT" == 0 && "$GIT_SSH_COMMAND" == *BatchMode=yes* ]] || exit 8
export GIT_ALLOW_PROTOCOL=file
args=()
for arg in "$@"; do
  if [[ "$arg" == git@github.com:leodc/kiku.git ]]; then arg="$HOME/remote"; fi
  args+=("$arg")
done
exec "$REAL_GIT" "\${args[@]}"
`);
  mock('launchctl', `#!/bin/bash
echo "$1" >> "$HOME/jobs"
case "$1" in
  print) test -e "$HOME/loaded" ;;
  bootstrap) test -f "$3" && touch "$HOME/loaded" ;;
  bootout) rm "$HOME/loaded" ;;
  *) exit 1 ;;
esac
`);
  if (process.platform !== 'darwin') {
    mock('plutil', `#!/usr/bin/env node
const fs = require('node:fs');
const [, , operation, key, ...args] = process.argv;
const input = args.at(-1);
const document = JSON.parse(fs.readFileSync(input === '-' ? 0 : input));
if (operation === '-extract' && args[0] === 'raw' && Object.hasOwn(document, key)) {
  console.log(document[key]);
} else if (operation === '-convert' && key === 'xml1' && args[0] === '-o') {
  // Mirror plutil's deterministic dictionary ordering without requiring macOS.
  fs.writeFileSync(args[1], JSON.stringify(document, (_, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
  }));
} else process.exit(1);
`);
  }
  const run = (...args) => spawnSync('/bin/bash', [script, ...args], {
    cwd: home, encoding: 'utf8',
    env: { ...env, PATH: bin + ':' + env.PATH, REAL_GIT: execFileSync('which', ['git'], { encoding: 'utf8' }).trim() },
  });
  const ok = (...args) => {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const reject = match => {
    const result = run('update');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, match);
  };
  const installed = () => JSON.parse(read(join(live, 'manifest.json'))).version;
  return { home, origin, root, live, plist, git, release, ok, reject, installed, run, mock };
}

test('an interrupted switch leaves the folder and release record on the same version and allows retry', t => {
  const { root, live, release, run, mock, ok, installed } = fixture(t);
  const record = join(root, 'release');
  // Simulate a failure before a rename or a signal immediately after one.
  function interrupt(stage) {
    mock('mv', `#!/bin/bash
set -eu
if [[ "${stage}" == fail-record && "$1" == */release ]]; then exit 1; fi
/bin/mv "$@"
case "${stage}:$1:$2" in
  previous:*:*/previous|new:*/new:*|record:*/release:*) kill -TERM "$PPID" ;;
esac
`);
    const result = run('update');
    mock('mv', '#!/bin/bash\nexec /bin/mv "$@"\n');
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(readdirSync(root).filter(name => name.startsWith('.')), []);
  }
  release('0.9.0');
  interrupt('new');
  assert.ok(!existsSync(live) && !existsSync(record));
  ok('update');
  const previous = read(record);
  release('0.10.0');
  for (const stage of ['previous', 'new', 'fail-record']) {
    interrupt(stage);
    assert.equal(installed(), '0.9.0');
    assert.equal(read(record), previous);
  }
  interrupt('record');
  assert.equal(installed(), '0.10.0');
  assert.match(read(record), /^v0\.10\.0 /);
  assert.match(ok('update'), /up to date/);
});

test('dry runs, one-time updates, and daily scheduling stay separate and use the trusted script', t => {
  const { home, root, live, plist, git, release, ok, installed } = fixture(t);
  release('0.9.0');
  git('tag', 'v3.0.0-beta');
  assert.match(ok('update', '--dry-run'), /Verified v0.9.0/);
  assert.equal(existsSync(root), false);
  ok('update');
  assert.equal(installed(), '0.9.0');
  assert.equal(existsSync(plist), false);
  assert.equal(existsSync(join(home, 'jobs')), false);
  writeFileSync(join(live, '.DS_Store'), 'Finder metadata');
  release('0.10.0');
  ok('install');
  assert.equal(installed(), '0.10.0');
  assert.equal(read(join(live, '.DS_Store')), 'Finder metadata');
  assert.match(read(plist), /Kiku &amp; mock-/);
  assert.match(read(plist), /StartCalendarInterval/);
  assert.equal(read(join(root, 'update.sh')), read(script));
  assert.ok(!existsSync(join(live, '.git')) && !existsSync(join(home, 'executed')));
  assert.match(ok('update'), /up to date/);
  ok('uninstall');
  assert.match(read(join(home, 'jobs')), /bootstrap[\s\S]*bootout/);
  assert.equal(existsSync(plist), false);
  assert.equal(installed(), '0.10.0');
  ok('uninstall');
});

test('accepts the ZIP inventory and leaves an installed release intact on missing, empty or extra files', t => {
  const { live, root, release, ok, reject } = fixture(t);
  release(manifest.version);
  ok('update');
  assert.deepEqual(extensionFiles(live), extensionFiles(source));
  const record = read(join(root, 'release'));
  for (const [index, file] of ['panel.js', 'lib/pcm-worklet.js', 'assets/icon128.png'].entries()) {
    release('1.0.' + index, undefined, {}, tree => rmSync(join(tree, file)));
    reject(/Missing or unreviewed extension files/);
  }
  release('1.0.3', undefined, {}, tree => writeFileSync(join(tree, 'lib/local-engine.js'), ''));
  reject(/Empty extension file/);
  release('1.0.4', undefined, {}, tree => writeFileSync(join(tree, 'notes.txt'), 'Extra file'));
  reject(/Missing or unreviewed extension files/);
  assert.equal(read(join(root, 'release')), record);
  assert.deepEqual(extensionFiles(live), extensionFiles(source));
});

test('allows the reviewed policy transition and refuses a return to the old policy', t => {
  const { git, release, ok, reject, installed } = fixture(t);
  release('0.7.0');
  ok('update');
  assert.equal(installed(), '0.7.0');
  release('0.7.1');
  ok('update');
  assert.equal(installed(), '0.7.1');
  release('0.7.2', undefined, { content_security_policy: { extension_pages: previousPolicy } });
  reject(/Unreviewed manifest/);
  assert.equal(installed(), '0.7.1');
  git('tag', '-d', 'v0.7.2', 'v0.7.1');
  reject(/moved or removed/);
  assert.equal(installed(), '0.7.1');
});

test('requires the reviewed scripting permission starting with v0.9.0', t => {
  const { release, ok, reject, installed } = fixture(t);
  release('0.8.0');
  ok('update');
  release('0.8.1', undefined, { permissions: [...previousPermissions, 'scripting'] });
  reject(/Unreviewed manifest/);
  assert.equal(installed(), '0.8.0');

  release('0.9.0');
  ok('update');
  assert.equal(installed(), '0.9.0');
  release('0.9.1', undefined, { permissions: previousPermissions });
  reject(/Unreviewed manifest/);
  assert.equal(installed(), '0.9.0');
});

test('allows native messaging only as an optional permission from v0.10.0', t => {
  const { release, ok, reject, installed } = fixture(t);
  release('0.9.0');
  ok('update');
  release('0.9.1', undefined, { optional_permissions: ['nativeMessaging'] });
  reject(/Unreviewed manifest/);
  assert.equal(installed(), '0.9.0');

  release('0.10.0');
  ok('update');
  assert.equal(installed(), '0.10.0');
  release('0.10.1', undefined, {
    permissions: [...manifest.permissions, 'nativeMessaging'], optional_permissions: undefined,
  });
  reject(/Unreviewed manifest/);
  release('0.10.2', undefined, { optional_permissions: ['nativeMessaging', 'tabs'] });
  reject(/Unreviewed manifest/);
  assert.equal(installed(), '0.10.0');
});

test('blocks changed privileges, new extension surfaces and alternate entry points', t => {
  const { release, ok, reject, installed } = fixture(t);
  release('1.0.0');
  ok('update');
  const changes = [
    { permissions: [...manifest.permissions, 'tabs'] },
    { host_permissions: ['https://other.invalid/*'] },
    { optional_permissions: ['scripting'] },
    { optional_host_permissions: ['https://other.invalid/*'] },
    { externally_connectable: { ids: ['*'] } },
    { web_accessible_resources: [{ resources: ['sidepanel.html'], matches: ['<all_urls>'] }] },
    { content_scripts: [{ matches: ['https://example.invalid/*'], js: ['background.js'] }] },
    { background: { service_worker: 'other.js' } },
    { side_panel: { default_path: 'other.html' } },
    { action: { ...manifest.action, default_popup: 'other.html' } },
    { incognito: 'spanning' },
    { update_url: 'https://other.invalid/updates' },
  ];
  for (const [index, change] of changes.entries()) {
    release('1.0.' + (index + 1), undefined, change);
    reject(/Unreviewed manifest/);
    assert.equal(installed(), '1.0.0');
  }
});

test('declines changed or removed tags, mismatched versions and local edits', t => {
  const { live, git, release, ok, reject, installed } = fixture(t);
  release('1.0.0');
  ok('update');
  release('1.1.0', 'v1.2.0');
  reject(/version must match/);
  git('tag', '-d', 'v1.2.0');
  git('tag', 'v1.1.0');
  const file = join(live, 'sidepanel.html');
  const previous = read(file);
  writeFileSync(file, 'local changes');
  reject(/Local changes/);
  assert.equal(read(file), 'local changes');
  writeFileSync(file, previous);
  ok('update');
  git('tag', '-d', 'v1.1.0');
  reject(/moved or removed/);
  git('tag', 'v1.1.0', 'HEAD~1');
  reject(/moved or removed/);
  assert.equal(installed(), '1.1.0');
});

test('rejects off-main releases and refuses local and downloaded symlinks', t => {
  const { root, live, origin, git, release, ok, reject, installed } = fixture(t);
  release('1.0.0');
  ok('update');
  git('checkout', '-qb', 'other');
  release('2.0.0');
  reject(/not on main/);
  git('checkout', '-q', 'main');
  symlinkSync('/tmp', join(origin, 'extension', 'link'));
  release('3.0.0');
  reject(/Unsafe extension tree/);
  assert.equal(installed(), '1.0.0');
  symlinkSync('/tmp', join(live, 'link'));
  reject(/Unsafe local extension tree/);
  symlinkSync('/tmp', join(root, 'update.sh'));
  reject(/symbolic link/);
});
