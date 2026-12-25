import assert from 'node:assert/strict';
import test from 'node:test';
import { checkLocalPartials, openAudioTab } from './helper.js';

const meeting = 'https://meet.google.com/abc-defg-hij';

// The regular extension can use either provider. Simulate Chrome's optional
// permission and the native process, but exercise real tab capture and PCM.
async function providerPanel(t, url) {
  const { panel } = await openAudioTab(t, url);
  await panel(async until => {
    const get = window.get = id => document.getElementById(id);
    await until(() => !document.body.inert && get('start').onclick, 'setup');
    window.pick = (id, value) => {
      get(id).value = value;
      get(id).dispatchEvent(new Event('change', { bubbles: true }));
    };
    const probe = window.probe = {
      defaultProvider: get('provider').value, grant: true, requests: [], jobs: [], audio: 0,
      connections: 0, closed: 0, captures: 0, network: 0,
    };
    chrome.permissions.contains = async () => Boolean(probe.granted);
    chrome.permissions.request = async request => {
      probe.requests.push(request);
      probe.granted = probe.grant;
      return probe.granted;
    };
    window.fetch = window.RTCPeerConnection = function () {
      probe.network++;
      throw new Error('Unexpected cloud connection');
    };
    const capture = chrome.tabCapture.getMediaStreamId.bind(chrome.tabCapture);
    chrome.tabCapture.getMediaStreamId = options => {
      probe.captures++;
      return capture(options);
    };
    window.AudioContext = class extends AudioContext {
      constructor() {
        super({ sinkId: { type: 'none' } });
        probe.context = this;
      }
    };
    chrome.runtime.connectNative = name => {
      probe.connections++;
      if (!probe.granted || name !== 'com.kiku.local') throw new Error('Unexpected native connection');
      let receive, frame = 0;
      return {
        onMessage: { addListener: callback => { probe.receive = receive = callback; } },
        onDisconnect: { addListener: callback => { probe.fail = callback; } },
        disconnect() { probe.closed++; },
        postMessage(message) {
          if (message.type === 'audio' && Object.keys(message).length === 2 && atob(message.pcm).length === 3200) {
            probe.audio++;
            if (!probe.stalled) receive({ type: 'ack', frame: String(++frame) });
          } else {
            probe.jobs.push(message);
          }
        },
      };
    };
  });
  return panel;
}

test('Local keeps OpenAI credentials, notes, suggestions and saved history out of a Meet session', async t => {
  const panel = await providerPanel(t, meeting);
  const result = await panel(async until => {
    get('settings').click();
    get('profile-name').value = 'Mina, ミナ';
    get('key').value = 'sk-fake-provider-test-credential';
    get('remember-key').click();
    get('save-history').click();
    get('save-settings').click();
    await until(() => !get('settings-dialog').open && !get('history-notice').hidden, 'saved profile');
    get('notes').value = 'Ticket ABC-123 is under review.';
    get('notes').dispatchEvent(new Event('input'));
    pick('provider', 'local');
    const hidden = ['key-status', 'history-open', 'history-notice', 'notes', 'aliases']
      .every(id => !get(id).checkVisibility()) && !get('notes').value && !get('aliases').value;
    const idle = !probe.requests.length && !probe.connections && !probe.captures;
    get('start').click();
    await until(() => probe.jobs.length, 'native preflight');
    const preflight = get('provider').disabled && !probe.captures;
    // A queued change event must not reroute an already-started session.
    pick('provider', 'openai');
    probe.receive({ type: 'ready', audioProtocol: 'ack-v1' });
    await until(() => probe.audio > 0, 'local tab audio', 10_000);
    probe.receive({ type: 'partial', text: 'ミナさん' });
    const partial = get('partial').textContent;
    probe.receive({ type: 'final', text: 'ミナさん、進捗は？', translation: 'Mina, ¿cómo vas?' });
    const caption = get('turns').innerText;
    const isolated = get('provider').disabled && get('provider').value === 'local' && !get('context').checkVisibility() &&
      !get('suggestion').checkVisibility() &&
      ![...get('turns').querySelectorAll('button, .tag')].some(node => node.checkVisibility());
    const active = get('active-provider').innerText;
    get('stop').click();
    await until(() => !get('setup').hidden && probe.context.state === 'closed', 'stop and return to setup');
    const cleared = !get('turns').textContent && !get('partial').textContent && !get('provider').disabled;
    pick('provider', 'openai');
    probe.receive({ type: 'final', text: 'late', translation: 'stale' });
    const { listMeetings } = await import('./lib/history.js');
    return {
      initial: probe.defaultProvider, hidden, idle, preflight, partial, caption, isolated, active, cleared,
      requests: probe.requests, jobs: probe.jobs, closed: probe.closed, network: probe.network,
      history: (await listMeetings()).length, late: get('turns').textContent,
      restored: [get('aliases').value, get('notes').value, get('key-status').dataset.configured],
    };
  });
  assert.equal(result.initial, 'openai');
  assert.ok(result.hidden && result.idle && result.preflight);
  assert.deepEqual(result.requests, [{ permissions: ['nativeMessaging'] }]);
  assert.deepEqual(result.jobs, [{ type: 'start', audioProtocol: 'ack-v1', input: 'ja', target: 'es' }]);
  assert.equal(result.partial, 'ミナさん');
  assert.match(result.caption, /Mina, ¿cómo vas\?/);
  assert.match(result.active, /Local/);
  assert.ok(result.isolated && result.cleared);
  assert.equal(result.closed, 1);
  assert.equal(result.network, 0);
  assert.equal(result.history, 0);
  assert.equal(result.late, '');
  assert.deepEqual(result.restored, ['Mina, ミナ', 'Ticket ABC-123 is under review.', 'true']);
});

test('Local hides partials with Original off but keeps them for English transcription', async t => {
  const panel = await providerPanel(t, meeting);
  await panel(() => pick('provider', 'local'));
  await checkLocalPartials(panel, 'local-original', () => {
    pick('local-language', 'en');
    get('en').click();
  });
});

test('Local Video needs no key and fails closed on missing models or helper disconnection', async t => {
  const panel = await providerPanel(t, 'https://example.com/watch');
  const result = await panel(async until => {
    pick('source', 'video');
    pick('provider', 'local');
    pick('local-language', 'en');
    await until(() => !get('start').disabled, 'eligible video');
    get('start').click();
    await until(() => probe.jobs.length, 'model check');
    probe.receive({ type: 'error', code: 'speech' });
    await until(() => !get('alert').hidden && !get('start').disabled, 'model error');
    const failed = !probe.captures && get('alert').textContent;
    get('start').click();
    await until(() => probe.jobs.length === 2, 'retry on the same provider');
    probe.receive({ type: 'ready', audioProtocol: 'ack-v1' });
    await until(() => probe.audio, 'video audio', 10_000);
    probe.receive({ type: 'final', text: 'Thank you.', translation: 'Gracias.' });
    const caption = get('turns').innerText;
    probe.fail();
    await until(() => probe.context.state === 'closed' && !get('setup').hidden, 'helper loss to stop capture');
    return {
      failed, caption, jobs: probe.jobs, network: probe.network, error: get('alert').textContent,
      provider: get('provider').value, remaining: get('turns').textContent, settings: get('settings-dialog').open,
    };
  });
  assert.match(result.failed, /transcription/);
  assert.deepEqual(result.jobs, Array(2).fill({ type: 'start', audioProtocol: 'ack-v1', input: 'en', target: 'es' }));
  assert.match(result.caption, /Gracias\./);
  assert.equal(result.network, 0);
  assert.match(result.error, /helper/i);
  assert.equal(result.provider, 'local');
  assert.equal(result.remaining, '');
  assert.equal(result.settings, false);
});

test('denying native messaging blocks Local before either provider or tab capture starts', async t => {
  const panel = await providerPanel(t, meeting);
  const result = await panel(async until => {
    probe.grant = false;
    pick('provider', 'local');
    get('start').click();
    await until(() => !get('alert').hidden && !get('setup').hidden, 'permission error');
    return {
      requests: probe.requests, provider: get('provider').value, settings: get('settings-dialog').open,
      attempts: probe.captures + probe.connections + probe.network, disabled: get('provider').disabled,
    };
  });
  assert.deepEqual(result, {
    requests: [{ permissions: ['nativeMessaging'] }], provider: 'local', settings: false, attempts: 0, disabled: false,
  });
});

test('an outdated Mac helper blocks capture and a stalled one releases the tab', async t => {
  const panel = await providerPanel(t, meeting);
  const result = await panel(async until => {
    pick('provider', 'local');
    get('start').click();
    await until(() => probe.jobs.length, 'helper preflight');
    probe.receive({ type: 'ready' });
    await until(() => !get('alert').hidden, 'protocol mismatch');
    const beforeRetry = { captured: probe.captures, message: get('alert').textContent };
    probe.stalled = true;
    get('start').click();
    await until(() => probe.jobs.length === 2, 'updated helper');
    probe.receive({ type: 'ready', audioProtocol: 'ack-v1' });
    await until(() => probe.context?.state === 'closed' && !get('setup').hidden, 'stalled helper cleanup', 10_000);
    return {
      beforeRetry, sent: probe.audio, message: get('alert').textContent,
      closed: probe.closed, network: probe.network, provider: get('provider').value,
    };
  });
  assert.equal(result.beforeRetry.captured, 0);
  assert.match(result.beforeRetry.message, /rebuild the Mac helper/);
  assert.ok(result.sent > 0 && result.sent <= 24);
  assert.match(result.message, /keep up/);
  assert.equal(result.closed, 2);
  assert.equal(result.network, 0);
  assert.equal(result.provider, 'local');
});

test('cancelling Local preflight keeps a late ready event from capturing after a switch to OpenAI', async t => {
  const panel = await providerPanel(t, meeting);
  const result = await panel(async until => {
    pick('provider', 'local');
    get('start').click();
    await until(() => probe.jobs.length, 'native preflight');
    get('stop').click();
    await until(() => !get('setup').hidden && !get('provider').disabled, 'cancelled preflight');
    pick('provider', 'openai');
    probe.receive({ type: 'ready', audioProtocol: 'ack-v1' });
    get('start').click();
    await until(() => get('settings-dialog').open, 'OpenAI key prompt');
    return {
      provider: get('provider').value, connections: probe.connections, closed: probe.closed,
      captures: probe.captures, network: probe.network,
    };
  });
  assert.deepEqual(result, { provider: 'openai', connections: 1, closed: 1, captures: 0, network: 0 });
});
