import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { copyExtension } from '../../scripts/local-mac.mjs';
import { checkLocalLanguageSwaps, checkLocalPartials, openAudioTab } from './helper.js';

async function localPanel(t, url) {
  const extension = mkdtempSync(join(tmpdir(), 'kiku-local-browser-'));
  t.after(() => rmSync(extension, { recursive: true, force: true }));
  copyExtension(extension);
  const { panel } = await openAudioTab(t, url, extension);
  await panel(async until => {
    const get = window.get = id => document.getElementById(id);
    await until(() => !document.body.inert && get('start').onclick, 'Kiku Local setup');
    const probe = window.probe = { jobs: [], audio: 0, connections: 0, disconnects: 0, network: 0 };
    window.AudioContext = class extends AudioContext {
      constructor() {
        super({ sinkId: { type: 'none' } });
        probe.context = this;
      }
    };
    window.fetch = window.RTCPeerConnection = function () {
      probe.network++;
      throw new Error('Unexpected network access');
    };
    // Use Chrome's real tab capture and worklet. Simulate only the Mac process.
    chrome.runtime.connectNative = name => {
      if (name !== 'com.kiku.local') throw new Error('Unexpected helper');
      probe.connections++;
      let receive, frame = 0;
      return {
        onMessage: { addListener: callback => { probe.receive = receive = callback; } },
        onDisconnect: { addListener: callback => { probe.fail = callback; } },
        disconnect() { probe.disconnects++; },
        postMessage(message) {
          if (message.type === 'audio') {
            if (atob(message.pcm).length === 3200) {
              probe.audio++;
              receive({ type: 'ack', frame: String(++frame) });
            }
          } else {
            probe.jobs.push(message);
          }
        },
      };
    };
  });
  return panel;
}

test('Local waits for Start and installed models, renders captions and clears the session on Stop', async t => {
  const panel = await localPanel(t, 'https://meet.google.com/abc-defg-hij');
  const result = await panel(async until => {
    const idle = !probe.connections && !(await chrome.tabCapture.getCapturedTabs()).length;
    get('start').click();
    await until(() => probe.jobs.length, 'local preflight');
    const beforeReady = (await chrome.tabCapture.getCapturedTabs()).length;
    probe.receive({ type: 'ready', audioProtocol: 'ack-v1' });
    await until(() => probe.audio > 0, 'PCM from the captured tab', 10000);
    probe.receive({ type: 'partial', text: '会議' });
    const partial = get('partial').textContent;
    probe.receive({ type: 'final', text: '会議です。', translation: 'Es una reunión.' });
    const captions = get('turns').innerText;
    get('original').click();
    const translated = get('turns').innerText;
    get('stop').click();
    probe.receive({ type: 'partial', text: 'late' });
    await until(() => probe.context.state === 'closed', 'audio release');
    return {
      idle, beforeReady, partial, captions, translated, jobs: probe.jobs, network: probe.network,
      closed: probe.disconnects, cleared: !get('turns').textContent && !get('partial').textContent && !get('setup').hidden,
    };
  });
  assert.deepEqual(result.jobs, [{ type: 'start', audioProtocol: 'ack-v1', input: 'ja', target: 'es' }]);
  assert.ok(result.idle && result.cleared);
  assert.equal(result.beforeReady, 0);
  assert.equal(result.network, 0);
  assert.equal(result.partial, '会議');
  assert.match(result.captions, /会議です。/);
  assert.equal(result.translated, 'Es una reunión.');
  assert.equal(result.closed, 1);
});

test('Kiku Local hides partials with Original off but keeps them for English transcription', async t => {
  const panel = await localPanel(t, 'https://meet.google.com/abc-defg-hij');
  await checkLocalPartials(panel, 'original', () => {
    get('input').value = 'en';
    get('target').value = 'en';
  });
});

test('Local rejects the wrong mode, a missing model and loss of the Video helper without cloud fallback', async t => {
  const panel = await localPanel(t, 'https://example.com/watch');
  const result = await panel(async until => {
    get('start').click();
    await until(() => !get('alert').hidden, 'Meeting to reject a video tab');
    const wrongMode = probe.connections;
    get('video').click();
    get('input').value = 'en';
    get('start').click();
    await until(() => probe.jobs.length, 'model check');
    probe.receive({ type: 'error', code: 'speech' });
    await until(() => !get('alert').hidden, 'model error');
    const failed = !probe.context && get('alert').textContent;
    get('start').click();
    await until(() => probe.jobs.length === 2, 'second model check');
    probe.receive({ type: 'ready', audioProtocol: 'ack-v1' });
    await until(() => probe.audio, 'video PCM', 10000);
    probe.fail();
    await until(() => probe.context.state === 'closed', 'loss of helper to stop capture');
    return {
      wrongMode, failed, input: probe.jobs[1].input, network: probe.network, error: get('alert').textContent,
      stopped: get('live').hidden && !get('setup').hidden,
    };
  });
  assert.equal(result.wrongMode, 0);
  assert.match(result.failed, /transcription/);
  assert.equal(result.input, 'en');
  assert.equal(result.network, 0);
  assert.match(result.error, /helper/);
  assert.ok(result.stopped);
});

test('Kiku Local swaps the typed language pair when either selector matches the other', async t => {
  const panel = await localPanel(t, 'https://example.com/');
  await panel(() => get('open-text').click());
  await checkLocalLanguageSwaps(panel, 'from', 'to');
  assert.equal(await panel(() => probe.connections + probe.network), 0);
});

test('Local translates typed text without capture, discards late results and clears on Back', async t => {
  const panel = await localPanel(t, 'https://example.com/');
  const result = await panel(async until => {
    get('open-text').click();
    get('sample').click();
    get('submit').click();
    get('clear').click();
    probe.receive({ type: 'final', text: 'late', translation: 'stale' });
    const stale = get('result').textContent;
    get('sample').click();
    get('submit').click();
    probe.receive({ type: 'final', text: get('text').value, translation: '本日の会議は十時から始まります。' });
    await until(() => get('result').textContent, 'manual result');
    const output = get('result').textContent;
    get('back').click();
    return {
      stale, output, job: probe.jobs[1], closed: probe.disconnects, network: probe.network,
      captures: (await chrome.tabCapture.getCapturedTabs()).length, cleared: !get('text').value && !get('result').textContent,
    };
  });
  assert.equal(result.stale, '');
  assert.equal(result.output, '本日の会議は十時から始まります。');
  assert.deepEqual(result.job, { type: 'translate', input: 'es', target: 'ja', text: 'La reunión de hoy empieza a las diez.' });
  assert.equal(result.closed, 2);
  assert.equal(result.network + result.captures, 0);
  assert.ok(result.cleared);
});
