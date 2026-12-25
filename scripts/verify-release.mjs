import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const project = fileURLToPath(new URL('../', import.meta.url));

// Chrome compares up to four numeric components, padding missing segments with zeros.
export function versionParts(version) {
  assert.ok(typeof version === 'string' && /^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){0,3}$/.test(version),
    'Invalid Chrome version');
  const parts = version.split('.').map(Number);
  assert.ok(parts.some(Boolean) && parts.every(n => n <= 65535), 'Invalid Chrome version');
  while (parts.length < 4) parts.push(0);
  return parts;
}

export function checksum(data) {
  return createHash('sha256').update(data).digest('hex') + '  Kiku-Chrome.zip\n';
}

export function extensionFiles(folder) {
  assert.ok(lstatSync(folder).isDirectory(), 'Expected a regular extension directory');
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter(entry => !entry.isDirectory() && !(entry.isFile() && entry.name === '.DS_Store'))
    .map(entry => {
      const name = relative(folder, join(entry.parentPath, entry.name));
      assert.ok(entry.isFile() && /^[\w-]+(\/[\w-]+)*\.[a-z0-9]+$/.test(name), 'Invalid extension path: ' + name);
      return name;
    }).sort();
}

export function verifyRelease({ root = project, tag } = {}) {
  const folder = join(root, 'extension');
  const zip = join(root, 'Kiku-Chrome.zip');
  const files = extensionFiles(folder);
  const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'));
  versionParts(manifest.version);
  if (tag !== undefined) assert.equal(tag, 'v' + manifest.version, 'Tag and manifest version must match');
  assert.equal(manifest.manifest_version, 3, 'Kiku requires Manifest V3');
  assert.ok(!Object.hasOwn(manifest, 'update_url'), 'Local packages must not specify an external updater');

  const required = ['manifest.json', manifest.side_panel.default_path, manifest.background.service_worker,
    ...Object.values(manifest.icons)];
  for (const name of required) assert.ok(files.includes(name), 'Missing manifest resource: ' + name);

  for (const path of [zip, zip + '.sha256']) {
    assert.ok(lstatSync(path).isFile(), 'Expected a regular ZIP and checksum');
  }
  // Inspect the ZIP without extracting it. Catch nested folders, duplicate files and stale assets.
  const unpack = (...args) => execFileSync('unzip', args, { maxBuffer: 64 * 1024 * 1024 });
  const entries = unpack('-Z1', zip).toString().trimEnd().split('\n').sort();
  assert.deepEqual(entries, files, 'The ZIP must contain exactly the extension files');
  for (const name of files) {
    const bytes = readFileSync(join(folder, name));
    assert.ok(bytes.length, 'Empty extension file: ' + name);
    assert.ok(unpack('-p', zip, name).equals(bytes), 'Rebuild the ZIP. File mismatch: ' + name);
  }
  assert.equal(readFileSync(zip + '.sha256', 'utf8'), checksum(readFileSync(zip)), 'ZIP checksum mismatch');
  return manifest.version;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [tag, ...extra] = process.argv.slice(2);
  assert.equal(extra.length, 0, 'Usage: npm run verify:release -- [vVERSION]');
  const version = verifyRelease({ tag });
  console.log('Verified the local Kiku-Chrome.zip package for version ' + version);
}
