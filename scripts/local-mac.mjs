import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync,
  renameSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { extensionFiles } from './verify-release.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const artifacts = join(root, 'artifacts');
const development = folder => join(folder, 'kiku-local-dev');
const installed = folder => join(folder, 'kiku-local');
const host = 'com.kiku.local';
const missingRegistration = 'No registered helper. Run npm run local:install first.';
const standaloneId = 'nddkikgmddooiopnomfhodbojkfjjegh';
const localFiles = [
  'background.js', 'local.css', 'manifest.json', 'panel.js', 'sidepanel.html',
];
const sharedFiles = [
  'lib/capture.js', 'lib/local-engine.js', 'lib/pcm-worklet.js',
  'assets/OFL.txt', 'assets/dm-sans-ext.woff2', 'assets/dm-sans.woff2',
  'assets/icon16.png', 'assets/icon32.png', 'assets/icon48.png', 'assets/icon128.png',
  'assets/kiku.jpg', 'assets/mark.svg',
];

function directory(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  assert.ok(lstatSync(path).isDirectory(), 'Expected a directory, not a symbolic link: ' + path);
}

// Chrome hashes a manifest's public key or, for unkeyed unpacked extensions
// on macOS, the absolute directory path. Keep existing Kiku profiles intact.
function extensionId(input) {
  const hash = createHash('sha256').update(input).digest('hex');
  return hash.slice(0, 32).replace(/./g, digit => 'abcdefghijklmnop'[parseInt(digit, 16)]);
}

export function unpackedId(folder = join(root, 'extension')) {
  return extensionId(realpathSync.native(folder));
}

// Use this exact assembly for browser tests and for the unpacked build.
export function copyExtension(destination) {
  const source = join(root, 'local/extension');
  assert.deepEqual(extensionFiles(source), localFiles, 'Review changes to the Kiku Local file list');
  const manifest = JSON.parse(readFileSync(join(source, 'manifest.json'), 'utf8'));
  assert.equal(extensionId(Buffer.from(manifest.key, 'base64')), standaloneId, 'Unexpected Kiku Local extension ID');

  directory(destination);
  assert.equal(readdirSync(destination).length, 0, 'Expected an empty extension directory');
  for (const name of [...localFiles, ...sharedFiles]) {
    const from = join(localFiles.includes(name) ? source : join(root, 'extension'), name);
    assert.ok(lstatSync(from).isFile(), 'Expected a regular file: ' + name);
    const to = join(destination, name);
    directory(dirname(to));
    copyFileSync(from, to);
  }
}

function compileSwift(stage) {
  const [major, minor] = execFileSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8' }).split('.').map(Number);
  assert.ok(major > 26 || (major === 26 && minor >= 4), 'Kiku Local requires macOS 26.4 or later.');
  const native = join(root, 'local/native');
  const sources = readdirSync(native).filter(name => name.endsWith('.swift')).sort().map(name => join(native, name));
  assert.ok(sources.length && sources.every(path => lstatSync(path).isFile()), 'Expected Swift source files.');

  // Swift can default to the build machine's OS even with MACOSX_DEPLOYMENT_TARGET set.
  const info = execFileSync('/usr/bin/xcrun', ['swiftc', '-print-target-info'], { encoding: 'utf8' });
  const [arch] = JSON.parse(info).target.triple.split('-');
  execFileSync('/usr/bin/xcrun', [
    'swiftc', '-target', arch + '-apple-macosx26.4', '-parse-as-library', '-O', ...sources,
    '-module-cache-path', join(stage, 'modules'),
    '-o', join(stage, 'kiku-host'),
  ], { stdio: 'inherit' });
}

function build(output, compile) {
  directory(dirname(output));
  directory(output);
  const binary = join(output, 'kiku-host');
  const current = lstatSync(binary, { throwIfNoEntry: false });
  assert.ok(!current || current.isFile(), 'Expected a regular helper file.');
  const stage = mkdtempSync(join(output, '.build-'));
  const extension = join(output, 'extension');
  const previous = join(stage, 'previous');
  try {
    copyExtension(join(stage, 'extension'));
    compile(stage);
    assert.ok(lstatSync(join(stage, 'kiku-host')).isFile(), 'Expected a compiled helper.');

    // Do not remove a user's unrelated files when replacing a previous build.
    if (lstatSync(extension, { throwIfNoEntry: false })) {
      // The original standalone prototype placed the engine files at the top level.
      const expected = [...localFiles, ...sharedFiles].sort();
      const original = expected.map(name => ({
        'lib/local-engine.js': 'engine.js', 'lib/pcm-worklet.js': 'pcm-worklet.js',
      })[name] ?? name).sort();
      const files = extensionFiles(extension);
      assert.ok(isDeepStrictEqual(files, expected) || isDeepStrictEqual(files, original),
        'Unexpected files in the existing build. Move the extension folder and try again.');
      renameSync(extension, previous);
    }
    try {
      renameSync(join(stage, 'extension'), extension);
      renameSync(join(stage, 'kiku-host'), binary);
    } catch (error) {
      if (lstatSync(previous, { throwIfNoEntry: false })) {
        if (lstatSync(extension, { throwIfNoEntry: false })) renameSync(extension, join(stage, 'extension'));
        renameSync(previous, extension);
      }
      throw error;
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

function validateId(id) {
  assert.ok(typeof id === 'string' && /^[a-p]{32}$/.test(id) && id !== standaloneId,
    'Provide the regular Kiku extension ID shown in chrome://extensions (32 lowercase letters a–p).');
  return id;
}

// The temporary standalone demo omits mainId. The installer grants access to
// the regular Kiku extension too, without replacing IDs for other unpacked copies.
export function registerHost(home, action, mainId, { output = installed(artifacts), compile } = {}) {
  assert.ok(action === 'install' || action === 'uninstall' ||
    (action === 'update' && mainId === undefined && typeof compile === 'function'));
  const origin = mainId === undefined ? undefined : 'chrome-extension://' + validateId(mainId) + '/';
  let folder = home;
  for (const name of ['Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts']) {
    folder = join(folder, name);
    const current = lstatSync(folder, { throwIfNoEntry: false });
    if (current && !current.isDirectory()) throw new Error('Unexpected Chrome directory: ' + folder);
  }
  const file = join(folder, host + '.json');
  if (action !== 'install' && !lstatSync(file, { throwIfNoEntry: false })) {
    if (action === 'update') throw new Error(missingRegistration);
    return file;
  }
  directory(folder);
  // Serialize changes so simultaneous installs cannot drop another allowed ID.
  const stage = file + '.lock';
  mkdirSync(stage, { mode: 0o700 });
  try {
    updateRegistration(file, stage, { action, origin, output, compile });
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  return file;
}

function updateRegistration(file, stage, { action, origin, output, compile }) {
  const registration = {
    name: host,
    description: 'Kiku Local for macOS',
    path: join(output, 'kiku-host'),
    type: 'stdio',
    allowed_origins: ['chrome-extension://' + standaloneId + '/'],
  };
  const current = lstatSync(file, { throwIfNoEntry: false });
  if (current) {
    const conflict = 'Another registration exists. Leaving it untouched: ' + file;
    if (!current.isFile()) throw new Error(conflict);
    let saved;
    try { saved = JSON.parse(readFileSync(file, 'utf8')); }
    catch { throw new Error(conflict); }
    const origins = saved?.allowed_origins;
    if (!Array.isArray(origins) || origins[0] !== registration.allowed_origins[0] ||
        new Set(origins).size !== origins.length ||
        !origins.every(value => typeof value === 'string' && /^chrome-extension:\/\/[a-p]{32}\/$/.test(value)) ||
        !isDeepStrictEqual(saved, { ...registration, allowed_origins: origins })) throw new Error(conflict);

    // Validate the checkout and the existing registration before replacing
    // any files. Updates preserve the registration and every allowed origin.
    if (action !== 'uninstall' && compile) build(output, compile);
    if (action === 'update') return;
    if (action === 'install') {
      if (!origin || origins.includes(origin)) return;
      registration.allowed_origins = [...origins, origin];
    } else {
      if (origins.length > 1 && !origins.includes(origin)) throw new Error(conflict);
      registration.allowed_origins = origins.filter(item => item !== origin);
      if (registration.allowed_origins.length === 1) {
        unlinkSync(file);
        return;
      }
    }
    // Publish a complete replacement only after validating the existing host.
    const pending = join(stage, 'manifest');
    writeFileSync(pending, JSON.stringify(registration, null, 2) + '\n', { mode: 0o600 });
    renameSync(pending, file);
  } else if (action === 'install') {
    if (compile) build(output, compile);
    if (origin) registration.allowed_origins.push(origin);
    writeFileSync(file, JSON.stringify(registration, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  } else if (action === 'update') {
    throw new Error(missingRegistration);
  }
}

// Only install and update may replace the helper loaded by regular Chrome.
// Always compile from the selected checkout, even if a demo build exists.
export function localMac(action, { id, home = homedir(), folder = artifacts, compile = compileSwift } = {}) {
  assert.ok(['install', 'uninstall'].includes(action) || (['build', 'update'].includes(action) && id === undefined),
    'Usage: node scripts/local-mac.mjs build | install [ID] | update | uninstall [ID]');
  if (action === 'build') {
    const output = development(folder);
    build(output, compile);
    return 'Built the isolated demo in ' + output;
  }
  const output = installed(folder);
  const mainId = action === 'update' ? undefined : validateId(id ?? unpackedId());
  const file = registerHost(home, action, mainId, { output, compile });
  if (action === 'update') return 'Updated the Mac helper and extension in ' + output;
  if (action === 'uninstall') return 'Unregistered ' + mainId + ' in ' + file;
  return 'Registered ' + mainId + ' in ' + file + '\nLoad Kiku Local from ' + join(output, 'extension');
}

export function demoProfile(home, combined, folder = artifacts) {
  const output = development(folder);
  const extension = combined ? join(root, 'extension') : join(output, 'extension');
  const stat = path => lstatSync(path, { throwIfNoEntry: false });
  assert.ok(stat(folder)?.isDirectory() && stat(output)?.isDirectory() && stat(extension)?.isDirectory() &&
    stat(join(output, 'kiku-host'))?.isFile() && stat(join(extension, 'manifest.json'))?.isFile(),
    'Run npm run local:build first.');
  const file = registerHost(home, 'install', combined ? unpackedId(extension) : undefined, { output });
  return { extension, profile: dirname(dirname(file)) };
}

// Older Node 22 releases predate import.meta.main.
if (import.meta.main ?? (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)) {
  try {
    const [action, id, ...extra] = process.argv.slice(2);
    assert.equal(extra.length, 0, 'Too many arguments.');
    assert.equal(process.platform, 'darwin', 'Kiku Local requires macOS.');
    console.log(localMac(action, { id }));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
