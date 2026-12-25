import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { packageExtension } from '../scripts/package.mjs';
import { checksum, verifyRelease, versionParts } from '../scripts/verify-release.mjs';

test('checks the version, tag and exact contents of the local ZIP', t => {
  const root = mkdtempSync(join(tmpdir(), 'kiku-package-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const folder = join(root, 'extension');
  mkdirSync(folder);
  const manifest = {
    manifest_version: 3, version: '1.2.3', icons: { 128: 'icon.png' },
    background: { service_worker: 'worker.js' }, side_panel: { default_path: 'panel.html' },
  };
  const files = ['manifest.json', 'icon.png', 'worker.js', 'panel.html'];
  for (const file of files) writeFileSync(join(folder, file), file);
  writeFileSync(join(folder, 'manifest.json'), JSON.stringify(manifest));
  const archive = join(root, 'Kiku-Chrome.zip');
  execFileSync('zip', ['-Xq', archive, ...files], { cwd: folder });
  writeFileSync(archive + '.sha256', checksum(readFileSync(archive)));
  assert.equal(verifyRelease({ root, tag: 'v1.2.3' }), '1.2.3');
  assert.throws(() => verifyRelease({ root, tag: 'v1.2.4' }), /Tag and manifest/);
  writeFileSync(join(folder, 'worker.js'), '');
  assert.throws(() => verifyRelease({ root }), /Empty extension file/);
  writeFileSync(join(folder, 'worker.js'), 'changed');
  assert.throws(() => verifyRelease({ root }), /File mismatch/);
  writeFileSync(join(root, 'notes.txt'), 'unrelated');
  execFileSync('zip', ['-Xq', archive, 'notes.txt'], { cwd: root });
  assert.throws(() => verifyRelease({ root }), /exactly the extension/);
  writeFileSync(join(folder, 'manifest.json'), JSON.stringify({ ...manifest, update_url: 'https://example.org' }));
  assert.throws(() => verifyRelease({ root }), /external updater/);
});

test('matches Chrome numeric version rules', () => {
  assert.deepEqual(versionParts('1.0.65535'), [1, 0, 65535, 0]);
  for (const invalid of [1, '', '0.0', '2.09', '65536', '0.a', '1.0.0.0.1', '1.0.0-beta']) {
    assert.throws(() => versionParts(invalid), /Invalid Chrome version/);
  }
});

test('the extension keeps reviewed access and requests native messaging only as an option', () => {
  const manifest = JSON.parse(readFileSync(new URL('../extension/manifest.json', import.meta.url)));
  // The macOS updater checks the exact order in the reviewed manifest.
  assert.deepEqual(manifest.permissions, ['sidePanel', 'activeTab', 'tabCapture', 'storage', 'scripting']);
  assert.deepEqual(manifest.optional_permissions, ['nativeMessaging']);
  assert.deepEqual(manifest.host_permissions, ['https://api.openai.com/*']);
  assert.equal(manifest.incognito, 'not_allowed');
  assert.deepEqual(manifest.background, { service_worker: 'background.js', type: 'module' });
  for (const key of ['content_scripts', 'externally_connectable', 'optional_host_permissions',
    'key', 'web_accessible_resources', 'update_url']) {
    assert.ok(!Object.hasOwn(manifest, key), 'Review new access before release: ' + key);
  }
  assert.equal(manifest.content_security_policy.extension_pages,
    "default-src 'self'; object-src 'none'; base-uri 'none'; connect-src 'self' https://api.openai.com; form-action 'none'; frame-src 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'");
});

test('packages only reviewed files and verifies a repeatable ZIP with a separate checksum', t => {
  const root = mkdtempSync(join(tmpdir(), 'kiku-build-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const folder = join(root, 'extension');
  cpSync(new URL('../extension', import.meta.url), folder, { recursive: true });
  const archive = join(root, 'Kiku-Chrome.zip');
  writeFileSync(join(root, 'private.txt'), 'outside extension');
  const build = mask => {
    const previous = process.umask(mask);
    try {
      packageExtension(root);
      return readFileSync(archive);
    } finally {
      process.umask(previous);
    }
  };
  const first = build(0o022);
  utimesSync(join(folder, 'panel.js'), 1, 1);
  assert.deepEqual(build(0o077), first);
  verifyRelease({ root });
  for (const output of [archive, archive + '.sha256']) {
    rmSync(output);
    symlinkSync(join(root, 'private.txt'), output);
    assert.throws(() => packageExtension(root), /regular release output/);
    assert.throws(() => verifyRelease({ root }), /regular ZIP/);
    assert.equal(readFileSync(join(root, 'private.txt'), 'utf8'), 'outside extension');
    rmSync(output);
    packageExtension(root);
  }
  writeFileSync(archive + '.sha256', 'wrong');
  assert.throws(() => verifyRelease({ root }), /checksum mismatch/);

  const extra = join(folder, 'notes.json');
  writeFileSync(extra, '{}');
  assert.throws(() => packageExtension(root), /Review the extension file list/);
  rmSync(extra);
  symlinkSync(join(root, 'private.txt'), extra);
  assert.throws(() => packageExtension(root), /Invalid extension path/);
});
