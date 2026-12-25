import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const defaultExtension = fileURLToPath(new URL('../../extension', import.meta.url));

export async function clickToolbar(context, url) {
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const id = await worker.evaluate(() => chrome.runtime.id);
  const browser = await context.browser().newBrowserCDPSession();
  const { targetInfos } = await browser.send('Target.getTargets', { filter: [{ type: 'tab' }] });
  const { targetId } = targetInfos.find(target => target.url === url);
  await browser.send('Extensions.triggerAction', { id, targetId });
  return { id, browser };
}

// Chrome exposes a side panel as a separate debugging target outside Playwright's pages.
async function openPanel(context, url) {
  const { id, browser } = await clickToolbar(context, url);
  let panel;
  for (let i = 0; i < 100 && !panel; i++) {
    await wait(50);
    const { targetInfos } = await browser.send('Target.getTargets');
    panel = targetInfos.find(target => target.url === `chrome-extension://${id}/sidepanel.html`);
  }
  assert.ok(panel, 'Chrome did not open the extension side panel');
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId: panel.targetId });
  let sequence = 0;
  return async (fn, argument) => {
    const id = ++sequence;
    const expression = `(${fn})(${until}, ${JSON.stringify(argument)})`;
    const params = { expression, awaitPromise: true, returnByValue: true, userGesture: true };
    const message = JSON.stringify({ id, method: 'Runtime.evaluate', params });
    const response = new Promise(resolve => {
      function receive(event) {
        if (event.sessionId !== sessionId) return;
        const data = JSON.parse(event.message);
        if (data.id !== id) return;
        browser.off('Target.receivedMessageFromTarget', receive);
        resolve(data);
      }
      browser.on('Target.receivedMessageFromTarget', receive);
    });
    await browser.send('Target.sendMessageToTarget', { sessionId, message });
    const { result, error } = await response;
    if (error) throw new Error(error.message);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
    return result.result.value;
  };
}

// Serialized into the side panel by openPanel.
async function until(predicate, description, timeout = 5000) {
  const end = performance.now() + timeout;
  while (!await predicate()) {
    if (performance.now() > end) {
      const alerts = document.querySelectorAll('[role=alert]');
      const messages = [...alerts].filter(el => el.checkVisibility()).map(el => el.textContent).join(' ');
      throw new Error(`Timed out waiting for ${description}. ${messages}`);
    }
    await new Promise(resolve => setTimeout(resolve, 30));
  }
}

export async function openAudioTab(t, url, extension = defaultExtension) {
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    // Playwright's global mute also silences tabCapture. Use a null sink below.
    ignoreDefaultArgs: ['--mute-audio'],
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      '--enable-unsafe-extension-debugging',
    ],
  });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  await context.route(/^https?:/, route => {
    if (![url, 'https://example.com/'].includes(route.request().url())) return route.abort();
    return route.fulfill({
      contentType: 'text/html', body: '<body>Audio fixture</body>',
    });
  });
  const [page] = context.pages();
  await page.goto(url);
  const panel = await openPanel(context, url);
  await panel(until => until(() => document.readyState === 'complete', 'panel to load'));
  return { page, panel };
}

export async function openMeeting(t) {
  const { page, panel } = await openAudioTab(t, 'https://meet.google.com/abc-defg-hij');
  return { meet: page, panel };
}

export async function checkLocalLanguageSwaps(panel, sourceId, targetId) {
  const pairs = [['es', 'en'], ['en', 'es'], ['en', 'ja'], ['ja', 'en'], ['ja', 'es'], ['es', 'ja']];
  for (const [from, to] of pairs) {
    const result = await panel((_, [sourceId, targetId, from, to]) => {
      const source = document.getElementById(sourceId);
      const target = document.getElementById(targetId);
      const choose = (field, value) => {
        field.value = value;
        field.dispatchEvent(new Event('change', { bubbles: true }));
      };
      choose(source, from);
      choose(target, to);
      choose(source, to);
      const reversed = [source.value, target.value];
      choose(target, to);
      return [reversed, [source.value, target.value]];
    }, [sourceId, targetId, from, to]);
    assert.deepEqual(result, [[to, from], [from, to]], `Swap ${from} → ${to} from either selector`);
  }
}

export async function checkLocalPartials(panel, originalId, chooseEnglishCaptions) {
  const start = () => panel(async until => {
    const jobs = probe.jobs.length;
    const frames = probe.audio;
    get('start').click();
    await until(() => probe.jobs.length > jobs, 'local model check');
    probe.receive({ type: 'ready', audioProtocol: 'ack-v1' });
    await until(() => probe.audio > frames, 'local tab audio', 10_000);
  });
  await start();
  const visibility = await panel(async (until, id) => {
    probe.receive({ type: 'partial', text: '会議' });
    const before = get('partial').checkVisibility();
    get(id).click();
    const after = get('partial').checkVisibility();
    probe.receive({ type: 'partial', text: '会議です' });
    const updated = get('partial').checkVisibility();
    get('stop').click();
    await until(async () => (await chrome.tabCapture.getCapturedTabs())
      .every(tab => tab.status === 'stopped'), 'tab release');
    return [before, after, updated];
  }, originalId);
  assert.deepEqual(visibility, [true, false, false]);

  await panel(chooseEnglishCaptions);
  await start();
  const transcription = await panel((_, id) => {
    probe.receive({ type: 'partial', text: 'Welcome' });
    const result = {
      checkbox: get(id).checkVisibility(), checked: get(id).checked, lang: get('partial').lang,
      partial: get('partial').checkVisibility() && get('partial').textContent,
    };
    get('stop').click();
    return result;
  }, originalId);
  assert.deepEqual(transcription, { checkbox: false, checked: false, lang: 'en', partial: 'Welcome' });
}

export async function playTone(page, volume) {
  await page.evaluate(async volume => {
    const audio = new AudioContext();
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    gain.gain.value = volume;
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start();
    oscillator.stop(audio.currentTime + 0.5);
    await audio.resume();
  }, volume);
}
