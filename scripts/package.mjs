import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checksum, extensionFiles } from './verify-release.mjs';

// Review new files explicitly. A local JSON file, note or test must never ship by accident.
const approved = [
  'background.js', 'manifest.json', 'panel.css', 'panel.js', 'sidepanel.html',
  'assets/OFL.txt', 'assets/dm-sans-ext.woff2', 'assets/dm-sans.woff2',
  'assets/icon16.png', 'assets/icon32.png', 'assets/icon48.png', 'assets/icon128.png',
  'assets/kiku.jpg', 'assets/mark.svg',
  'lib/capture.js', 'lib/conversation.js', 'lib/credentials.js', 'lib/history.js', 'lib/interpret.js',
  'lib/meeting-history.js', 'lib/responses.js', 'lib/secrets.js', 'lib/session.js', 'lib/settings.js', 'lib/transcription.js',
  'lib/translate.js', 'lib/translator.js', 'lib/vault.js',
].sort();

export function packageExtension(root) {
  const folder = join(root, 'extension');
  assert.deepEqual(extensionFiles(folder), approved, 'Review the extension file list before packaging');
  const stage = mkdtempSync(join(tmpdir(), 'kiku-zip-'));
  try {
    // Stable order, timestamps and permissions make repeat builds comparable.
    const date = new Date('2000-01-01T00:00:00Z');
    for (const name of approved) {
      const destination = join(stage, name);
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, readFileSync(join(folder, name)), { mode: 0o644 });
      utimesSync(destination, date, date);
    }
    const zip = execFileSync('zip', ['-Xq', '-', ...approved], {
      cwd: stage, env: { PATH: process.env.PATH, TZ: 'UTC' }, maxBuffer: 64 * 1024 * 1024,
    });
    const target = join(root, 'Kiku-Chrome.zip');
    writeFileSync(target, zip);
    writeFileSync(target + '.sha256', checksum(zip));
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  packageExtension(fileURLToPath(new URL('../', import.meta.url)));
}
