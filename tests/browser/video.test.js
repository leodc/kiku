import assert from 'node:assert/strict';
import test from 'node:test';
import { clickToolbar, openAudioTab, playTone } from './helper.js';

// openAudioTab serves only a synthetic document and aborts other web requests.
const youtube = 'https://www.youtube.com/watch?v=KikuTest001';
const netflix = 'https://www.netflix.com/watch/100';

test('Video hides Meeting details and preserves the draft when switching back', { timeout: 20000 }, async t => {
  const { panel } = await openAudioTab(t, netflix);
  const setup = await panel(async until => {
    const get = id => document.getElementById(id);
    await until(() => get('start').onclick, 'panel setup');
    let requests = 0;
    window.fetch = async () => { requests++; throw new Error('Unexpected API call'); };

    function fill(id, value) {
      get(id).value = value;
      get(id).dispatchEvent(new Event('input', { bubbles: true }));
    }
    function switchTo(source) {
      get('source').value = source;
      get('source').dispatchEvent(new Event('change', { bubbles: true }));
      return ['aliases', 'notes', 'key'].map(id => get(id).value);
    }

    const initial = get('source').value;
    fill('aliases', 'Mina, ミナ');
    fill('notes', 'Private Meet notes');
    get('settings').click();
    fill('key', 'fake-account-key');
    get('save-settings').click();
    await until(() => !get('settings-dialog').open, 'save settings');
    get('start').click();
    await until(() => !get('alert').hidden, 'Meet mode to reject the video');
    const message = get('alert').innerText;
    switchTo('video');
    const hidden = ['aliases', 'notes', 'history-notice'].every(id => !get(id).checkVisibility());
    const titleVisible = get('video-title').checkVisibility();
    const label = get('start').innerText;
    const configured = get('key-status').dataset.configured;
    const restored = switchTo('meet');
    return { initial, message, requests, label, hidden, titleVisible, restored, configured };
  });
  assert.equal(setup.initial, 'meet');
  assert.match(setup.message, /Meet/);
  assert.equal(setup.requests, 0);
  assert.equal(setup.label, 'Start translating');
  assert.equal(setup.titleVisible, true);
  assert.equal(setup.hidden, true);
  assert.equal(setup.configured, 'true');
  assert.deepEqual(setup.restored, ['Mina, ミナ', 'Private Meet notes', '']);
});

async function startVideoCapture() {
  const { captureTab } = await import('./lib/capture.js');
  const probe = window.videoProbe = { peak: 0 };
  const { stream, audioContext } = await captureTab({
    source: 'video',
    onLevel(level) { probe.peak = Math.max(probe.peak, level); },
    onEnd(reason) { probe.reason = reason; },
  });
  probe.track = stream.getAudioTracks()[0];
  probe.audio = audioContext;
  await audioContext.setSinkId({ type: 'none' });
  await audioContext.resume();
}

async function checkStopped(panel) {
  const result = await panel(async until => {
    const probe = window.videoProbe;
    await until(() => probe.reason && probe.audio.state === 'closed', 'capture to end');
    return { track: probe.track.readyState, audio: probe.audio.state };
  });
  assert.deepEqual(result, { track: 'ended', audio: 'closed' });
}

test('an open Video panel asks for access on a new YouTube tab and recovers on a toolbar click',
  { timeout: 20000 }, async t => {
    const { page, panel } = await openAudioTab(t, youtube);
    await panel(async until => {
      const get = id => document.getElementById(id);
      await until(() => get('start').onclick, 'panel setup');
      get('source').value = 'video';
      get('source').dispatchEvent(new Event('change'));
      await until(() => get('video-guide').classList.contains('ready'), 'initial tab access');
    });

    await page.goto('https://example.com/');
    const watch = await page.context().newPage();
    await watch.goto(youtube);
    await watch.bringToFront();
    const prompt = await panel(async until => {
      const guide = document.getElementById('video-guide');
      await until(() => guide.innerText.includes('Extensions → Kiku') &&
        document.getElementById('start').disabled, 'per-tab guidance');
      return guide.innerText;
    });
    assert.match(prompt, /Allow access to this tab/);
    assert.doesNotMatch(prompt, /HTTPS|Meet/);

    await panel(async until => {
      const get = id => document.getElementById(id);
      get('source').value = 'meet';
      get('source').dispatchEvent(new Event('change'));
      if (get('start').disabled) throw new Error('Meeting inherited the Video restriction');
      get('source').value = 'video';
      get('source').dispatchEvent(new Event('change'));
      await until(() => get('start').disabled, 'Video to require access again');
    });
    await clickToolbar(page.context(), youtube);
    const captures = await panel(async until => {
      await until(() => document.getElementById('video-guide').innerText.includes('Video tab ready') &&
        !document.getElementById('start').disabled, 'toolbar grant without reopening the panel');
      return chrome.tabCapture.getCapturedTabs();
    });
    assert.deepEqual(captures, []);
    await panel(startVideoCapture);
    await playTone(watch, 0.0001);
    await panel(async until => until(() => window.videoProbe.peak > 0, 'audio on the newly granted tab'));
  });

test('YouTube seeking keeps audio live but switching videos stops capture',
  { timeout: 20000 }, async t => {
    const { page, panel } = await openAudioTab(t, youtube);
    await panel(startVideoCapture);
    await page.evaluate(() => history.replaceState(null, '', '?v=KikuTest001&t=30s'));
    await playTone(page, 0.0001);
    await panel(async until => {
      const probe = window.videoProbe;
      await until(() => probe.peak > 0 && probe.track.readyState === 'live', 'audio after seeking');
    });
    await page.evaluate(() => history.pushState(null, '', '?v=KikuTest002'));
    await checkStopped(panel);
  });

test('Video captures synthetic audio on a Netflix watch page and stops between episodes', { timeout: 20000 }, async t => {
  const { page, panel } = await openAudioTab(t, netflix);
  await panel(startVideoCapture);
  await playTone(page, 0.0001);
  await panel(async until => until(() => window.videoProbe.peak > 0, 'audio on the watch page'));
  await page.evaluate(() => history.pushState(null, '', '/watch/101'));
  await checkStopped(panel);
});

test('reloading a video on another HTTPS site stops capture', { timeout: 20000 }, async t => {
  const { page, panel } = await openAudioTab(t, 'https://player.test/video');
  await panel(startVideoCapture);
  await page.reload();
  await checkStopped(panel);
});
