import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

function canBuild() {
  if (process.platform !== 'darwin') return false;
  const recent = version => {
    const [major, minor] = version.split('.').map(Number);
    return major > 26 || (major === 26 && minor >= 4);
  };
  const run = (name, ...args) => execFileSync(name, args, { encoding: 'utf8', stdio: 'pipe' });
  try {
    run('xcode-select', '-p');
    const sdk = join(run('xcrun', '--show-sdk-path').trim(), 'SDKSettings.json');
    return recent(run('sw_vers', '-productVersion')) && recent(JSON.parse(readFileSync(sdk)).Version);
  } catch {
    return false;
  }
}

function frame(job) {
  const body = Buffer.from(JSON.stringify(job));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(body.length);
  return Buffer.concat([size, body]);
}

// Keep stdin open during each request, like Chrome. Only the EOF case closes the port.
async function request(host, message, expected) {
  const child = spawn(host, { timeout: 5_000 });
  const output = [], diagnostics = [];
  child.stdout.on('data', bytes => output.push(bytes));
  child.stderr.on('data', bytes => diagnostics.push(bytes));
  if (message) {
    child.stdin.write(message.subarray(0, 2));
    child.stdin.write(message.subarray(2));
  } else {
    child.stdin.end();
  }
  const [code, signal] = await once(child, 'close');
  assert.equal(signal, null);
  assert.equal(code, expected?.type === 'error' ? 1 : 0);
  assert.equal(diagnostics.length, 0);
  const data = Buffer.concat(output);
  if (!expected) return assert.equal(data.length, 0);
  assert.equal(data.readUInt32LE(), data.length - 4);
  assert.deepEqual(JSON.parse(data.subarray(4)), expected);
}

test('native host accepts framed UTF-8, rejects invalid jobs and stops on EOF without loading models',
  { skip: !canBuild() }, async t => {
    const folder = mkdtempSync(join(tmpdir(), 'kiku-native-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const host = join(folder, 'host');
    const source = fileURLToPath(new URL('../local/native/', import.meta.url));
    execFileSync('xcrun', ['swiftc', '-parse-as-library', '-module-cache-path', join(folder, 'modules'),
      join(source, 'Kiku.swift'), join(source, 'Messaging.swift'), join(source, 'Processing.swift'), '-o', host], {
      env: { ...process.env, MACOSX_DEPLOYMENT_TARGET: '26.4' },
    });

    const text = 'おはようございます。';
    const job = { type: 'translate', input: 'ja', target: 'ja', text };
    await request(host, frame(job), { type: 'final', text, translation: text });
    const error = { type: 'error', code: 'protocol' };
    for (const body of [
      frame({ ...job, text: ' ' }), frame({ ...job, text: '🦊'.repeat(1_001) }),
      frame({ ...job, input: 'de' }), frame({ type: 'start', input: 'es', target: 'ja' }),
      frame({ type: 'start', input: 'ja', target: 'en', audioProtocol: 'unknown' }),
      frame({ type: 'start', input: 'ja', target: 'en', audioProtocol: 'ack-v1', extra: 'ignored' }),
      frame({ type: 'audio', pcm: 'AAAA' }), Buffer.from([1, 0, 0, 0, 123]), Buffer.from([1, 128, 0, 0]),
    ]) await request(host, body, error);
    await request(host);
  });
