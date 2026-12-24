import assert from 'node:assert/strict';
import test from 'node:test';
import { openAudioTab } from './helper.js';

async function observe(until, room = 'abc-defg-hij') {
  const { observeMeetSpeakers } = await import('./lib/meet-speakers.js');
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const controller = new AbortController();
  const changes = [];
  const read = observeMeetSpeakers({ tabId: tab.id, room }, controller.signal, value => changes.push(value));
  window.observerProbe = { controller, changes, read };
}

test('Meet detects animated audio meters, drops stale readings and resets numbers after stop', async t => {
  const { page, panel } = await openAudioTab(t, 'https://meet.google.com/abc-defg-hij');
  // The three bars have no speaking attribute. Only the computed CSS changes.
  await page.evaluate(() => {
    document.body.innerHTML = `
      <style>
        .bar { display: inline-block; width: 5px; height: 15px; background-position-x: 0px;
          background-image: url("data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs="); }
        .raised .bar { background-position-x: -5px; }
        .raised .bar:nth-child(2) { background-position-x: -20px; }
      </style>
      <div data-participant-id="first" data-speaking="true">First</div>
      <div data-participant-id="other" role="listitem" id="other">
        <div class="bar"></div><div class="bar"></div><div class="bar"></div>
      </div>
      <div data-participant-id="static" class="raised"><div class="bar"></div></div>`;
  });
  const waitFor = n => panel((until, n) => until(() => window.observerProbe.read() === n, 'meter ' + n), n);
  await panel(observe);
  await waitFor(1);
  await page.evaluate(() => {
    document.querySelector('[data-speaking]').remove();
    document.querySelector('#other').classList.add('raised');
  });
  await waitFor(2);
  await waitFor(null);
  await page.evaluate(() => { document.querySelector('#other').dataset.isSpeaking = 'true'; });
  await waitFor(2);
  assert.deepEqual(await panel(() => {
    const { controller, read, changes } = window.observerProbe;
    controller.abort();
    return [read(), changes.at(-1)];
  }), [null, null]);
  await panel(observe);
  await waitFor(1);
  await page.evaluate(() => history.pushState({}, '', '/aaa-bbbb-ccc'));
  await waitFor(null);
  assert.deepEqual(await panel(() => window.observerProbe.changes), [1, null]);
});

test('observer rejects a mismatched room before reading indicators', async t => {
  const { page, panel } = await openAudioTab(t, 'https://meet.google.com/abc-defg-hij');
  await page.evaluate(() => { document.body.innerHTML = '<div data-participant-id="a" data-speaking="true">A</div>'; });
  // Exercise the actual serialized function in an isolated Chrome world.
  const results = await panel(async until => {
    const { observeMeetSpeakers } = await import('./lib/meet-speakers.js');
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const run = chrome.scripting.executeScript.bind(chrome.scripting);
    const results = [];
    chrome.scripting.executeScript = async request => {
      const response = await run(request);
      results.push([request.world, request.target.frameIds, response[0].result]);
      return response;
    };
    const controller = new AbortController();
    observeMeetSpeakers({ tabId: tab.id, room: 'wrong-room-code' }, controller.signal, () => {});
    await until(() => results.length === 1, 'room rejection');
    controller.abort();
    return results;
  });
  assert.deepEqual(results, [['ISOLATED', [0], false]]);
});
