import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const extension = fileURLToPath(new URL('../../extension', import.meta.url));
const aliases = 'Mina, ミナ';

function temporaryProfile(t) {
  const profileDir = mkdtempSync(join(tmpdir(), 'kiku-history-'));
  let context;
  const requests = [];
  t.after(async () => {
    await context?.close();
    rmSync(profileDir, { recursive: true, force: true });
    assert.deepEqual(requests, []);
  });
  return async function openPanel(legacyProfile) {
    await context?.close();
    context = await chromium.launchPersistentContext(profileDir, {
      channel: 'chromium', headless: true,
      args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
    });
    context.setDefaultTimeout(7000);
    await context.route(/^https?:/, route => {
      requests.push(route.request().url());
      return route.abort();
    });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    if (legacyProfile) {
      await worker.evaluate(profile => chrome.storage.local.set({ profile }), legacyProfile);
    }
    const page = context.pages()[0];
    await page.goto(new URL('sidepanel.html', worker.url()).href);
    await page.waitForFunction(() => Boolean(document.querySelector('#start').onclick));
    return page;
  };
}

async function saveSettings(page) {
  await page.click('#save-settings');
  await page.waitForSelector('#settings-dialog', { state: 'hidden' });
}

async function saveTestMeeting(page, id = 'first') {
  return page.evaluate(async id => {
    const { recordMeeting, saveMeeting } = await import('./lib/history.js');
    const first = id === 'first';
    const turn = first ? {
      text: 'テストの進捗はどうですか？', time: '00:10', translation: 'How is testing going?',
      addressed: true, reply: { es: 'Ya terminé.', ja: '終わりました。', romaji: 'Owarimashita.' },
    } : {
      text: '明日、設計を確認します。', time: '00:07', translation: 'We will review the design tomorrow.',
    };
    return saveMeeting(recordMeeting({
      id, source: 'meet', target: 'en', startedAt: Date.now() - (first ? 60_000 : 1000), turns: [turn],
    }));
  }, id);
}

async function savedIds(page) {
  return page.evaluate(async () => {
    const { listMeetings } = await import('./lib/history.js');
    return (await listMeetings()).map(record => record.id);
  });
}

async function entries(page, count) {
  await page.waitForFunction(n => document.querySelectorAll('#history-list button').length === n, count);
  return page.locator('#history-list button');
}

test('History explains future dates and can clear them even when no meetings are visible', async t => {
  const page = await temporaryProfile(t)({ saveHistory: true });
  await page.setViewportSize({ width: 320, height: 540 });
  assert.equal(await saveTestMeeting(page), true);
  await page.evaluate(async () => {
    const { meetingWriter, listMeetings } = await import('./lib/history.js');
    const writer = meetingWriter('es', () => { throw new Error('Saving failed'); });
    writer.track({ text: '会議', translation: 'Reunión' });
    await listMeetings();
    window.originalNow = Date.now;
    Date.now = () => window.originalNow() - 3600000;
  });
  await page.click('#history-open');
  await page.waitForSelector('#history-clear');
  assert.match(await page.innerText('#history-note'), /2 saved meetings have a future date.*clock/);
  assert.ok(await page.isHidden('#history-search'));
  assert.doesNotMatch(await page.innerText('#history'), /How is testing|Reunión|No saved meetings/);
  await page.click('#history .close');
  await page.evaluate(() => { Date.now = window.originalNow; });
  await page.click('#history-open');
  await entries(page, 2);
  assert.doesNotMatch(await page.innerText('#history-note'), /future date/);
  await page.click('#history .close');

  await page.setViewportSize({ width: 640, height: 720 });
  await page.evaluate(() => { Date.now = () => window.originalNow() - 3600000; });
  await page.click('#history-open');
  await page.waitForSelector('#history-clear');
  await page.focus('#history-clear');
  await page.keyboard.press('Enter');
  assert.match(await page.innerText('#confirm-title'), /including meetings with future dates/);
  await page.click('#confirm-delete');
  await page.waitForSelector('#history-list .history-empty');
  assert.ok(await page.isHidden('#history-clear'));
  await page.evaluate(() => { Date.now = window.originalNow; });
  assert.deepEqual(await savedIds(page), []);
  const keys = await page.evaluate(async () => Object.keys(await chrome.storage.local.get(null)));
  assert.ok(!keys.some(key => key.startsWith('meeting')));
});

test('a late history read cannot repopulate the dialog after another panel clears it', async t => {
  const page = await temporaryProfile(t)({ saveHistory: true });
  const other = await page.context().newPage();
  await other.goto(page.url());
  await other.waitForFunction(() => Boolean(document.querySelector('#start').onclick));
  assert.equal(await saveTestMeeting(page), true);
  // Hold one completed read after the outer lock is released so deletion can run.
  await page.evaluate(() => {
    const request = navigator.locks.request.bind(navigator.locks);
    navigator.locks.request = async (name, ...args) => {
      if (name !== 'kiku-profile') return request(name, ...args);
      navigator.locks.request = request;
      const result = await request(name, ...args);
      await new Promise(resolve => { window.releaseOldRead = resolve; });
      return result;
    };
  });
  await page.click('#history-open');
  await page.waitForFunction(() => Boolean(window.releaseOldRead));
  await page.click('#history .close');
  await page.click('#history-open');
  await (await entries(page, 1)).first().click();
  await page.click('#history-delete');
  assert.ok(await page.isVisible('#history-confirm'));

  await other.click('#history-open');
  await entries(other, 1);
  await other.click('#history-clear');
  await other.click('#confirm-delete');
  await page.waitForSelector('#history-confirm', { state: 'hidden' });
  await page.waitForSelector('#history-list .history-empty');
  await page.evaluate(async () => {
    window.releaseOldRead();
    await new Promise(resolve => requestAnimationFrame(resolve));
  });
  assert.equal(await page.locator('#history-list button').count(), 0);
  assert.equal(await page.textContent('#history-turns'), '');
  assert.equal(await page.textContent('#history-date'), '');
  assert.equal(await saveTestMeeting(page), false);
  assert.deepEqual(await savedIds(other), []);
});

test('another panel waits for an in-flight save and renewed consent only applies to new meetings', async t => {
  const page = await temporaryProfile(t)({ saveHistory: true });
  const other = await page.context().newPage();
  await other.goto(page.url());
  await other.waitForFunction(() => Boolean(document.querySelector('#start').onclick));
  await other.click('#settings');
  await other.uncheck('#save-history');
  await page.evaluate(async () => {
    const { meetingHistory } = await import('./lib/meeting-history.js');
    const { local } = chrome.storage;
    const set = local.set.bind(local);
    local.set = async changes => {
      local.set = set;
      await new Promise(resolve => { window.resumeSave = resolve; });
      await set(changes);
    };
    const { profile } = await local.get('profile');
    // Do not mount the observer. Simulate a panel with delayed notifications.
    window.previous = meetingHistory({ settings: profile });
    previous.begin('meet', 'en');
    previous.track({ text: '挨拶', translation: 'Greeting' });
  });
  await page.waitForFunction(() => Boolean(window.resumeSave));
  await other.click('#save-settings');
  await other.waitForFunction(async () =>
    (await navigator.locks.query()).pending.some(lock => lock.name === 'kiku-profile'));
  assert.ok(await other.isVisible('#settings-dialog'));
  await page.evaluate(() => window.resumeSave());
  await other.waitForSelector('#settings-dialog', { state: 'hidden' });
  assert.equal((await savedIds(page)).length, 1);
  await other.click('#settings');
  await other.check('#save-history');
  await saveSettings(other);
  const saved = await page.evaluate(async () => {
    const { meetingHistory } = await import('./lib/meeting-history.js');
    const { listMeetings } = await import('./lib/history.js');
    const { profile } = await chrome.storage.local.get('profile');
    previous.track({ text: '遅延', translation: 'Late' });
    window.currentArchive = meetingHistory({ settings: profile });
    currentArchive.begin('meet', 'en');
    currentArchive.track({ text: '新規', translation: 'New' });
    return (await listMeetings()).map(item => item.turns.map(turn => turn.translation));
  });
  assert.deepEqual(saved, [['New'], ['Greeting']]);
  await other.click('#settings');
  await other.check('#show-japanese');
  await saveSettings(other);
  const after = await page.evaluate(async () => {
    const { listMeetings } = await import('./lib/history.js');
    currentArchive.track({ text: '次', translation: 'Next' });
    return (await listMeetings())[0].turns.map(turn => turn.translation);
  });
  assert.deepEqual(after, ['New', 'Next']);
});

test('a key saved in Video authenticates a typed translation after restarting Chromium', async t => {
  const openPanel = temporaryProfile(t);
  const page = await openPanel();
  const key = 'fake-key-for-restart-test';
  await page.selectOption('#source', 'video');
  await page.click('#settings');
  await page.fill('#key', key);
  await page.check('#remember-key');
  await saveSettings(page);

  const reopened = await openPanel();
  await reopened.evaluate(key => {
    window.fetch = async (url, { headers }) => {
      if (url !== 'https://api.openai.com/v1/responses' ||
          new Headers(headers).get('Authorization') !== 'Bearer ' + key) return new Response(null, { status: 401 });
      const text = JSON.stringify({ translation: 'ありがとう', reading: 'Arigatō' });
      const content = [{ type: 'output_text', text }];
      return Response.json({ status: 'completed', output: [{ type: 'message', content }] });
    };
  }, key);
  await reopened.click('#translate-open');
  await reopened.fill('#translate-input', 'Thank you');
  await reopened.click('#translate-submit');
  assert.equal(await reopened.innerText('#translate-output p[lang="ja-Latn"]'), 'Arigatō');
});

test('migrates aliases, requires opt-in and restores encrypted history after restarting Chromium', async t => {
  const openPanel = temporaryProfile(t);
  const page = await openPanel({ aliases, romajiOnly: true });
  await page.click('#settings');
  assert.equal(await page.inputValue('#profile-name'), aliases);
  assert.ok(await page.isChecked('#romaji-only'));
  assert.ok(!await page.isChecked('#save-history'));
  const migrated = await page.evaluate(async () => (await chrome.storage.local.get('profile')).profile);
  assert.ok(migrated.aliases.data);
  assert.ok(!JSON.stringify(migrated).includes(aliases));
  await page.check('#save-history');
  await page.keyboard.press('Escape');
  assert.equal(await saveTestMeeting(page), false);
  await page.click('#settings');
  await page.check('#save-history');
  await saveSettings(page);
  assert.equal(await saveTestMeeting(page), true);
  const stored = await page.evaluate(() => chrome.storage.local.get(null));
  assert.ok(stored['meeting:first'].payload.data);
  assert.doesNotMatch(JSON.stringify(stored), /Mina|ミナ|テスト|How is testing|Owarimashita/);

  const reopened = await openPanel();
  assert.equal(await reopened.inputValue('#aliases'), aliases);
  await reopened.click('#history-open');
  const list = await entries(reopened, 1);
  assert.equal(await list.locator('.history-pair').innerText(), 'To EN');
  await list.first().click();
  assert.equal(await reopened.innerText('#history-title'), 'Google Meet');
  assert.equal(await reopened.locator('#history-turns .speaker-badge').count(), 0);
  assert.equal(await reopened.locator('#history-turns .source-language').count(), 0);
  assert.match(await reopened.innerText('#history-turns'), /How is testing going/);
  await reopened.click('#history-turns details summary');
  assert.match(await reopened.innerText('#history-turns'), /Owarimashita/);
  // Older versions stored Spanish replies even if the meeting target was English.
  assert.equal(await reopened.innerText('#history-turns [data-field=es] p'), 'Ya terminé.');
  assert.doesNotMatch(await reopened.innerText('#history-turns'), /終わりました|テスト/);
  await reopened.click('#history .close');
  await reopened.click('#settings');
  assert.ok(await reopened.isChecked('#save-history'));
  await reopened.uncheck('#save-history');
  await saveSettings(reopened);
  assert.equal(await saveTestMeeting(reopened, 'second'), false);
  await reopened.click('#help');
  await reopened.click('#forget');
  await reopened.click('#confirm-forget');
  await reopened.waitForSelector('#info', { state: 'hidden' });
  const cleared = await reopened.evaluate(() => chrome.storage.local.get(null));
  assert.ok(!cleared.profile);
  assert.ok(!Object.keys(cleared).some(key => key.startsWith('meeting:')));
});

test('a late Meet title is searchable and speaker colors survive a browser restart', async t => {
  const openPanel = temporaryProfile(t);
  const page = await openPanel({ saveHistory: true });
  const saved = await page.evaluate(async () => {
    const { meetingHistory } = await import('./lib/meeting-history.js');
    const { listMeetings } = await import('./lib/history.js');
    const archive = meetingHistory({ settings: { saveHistory: true } });
    const turn = { time: '00:04', sourceLanguage: 'ja', text: 'おはよう。', translation: 'Good morning.' };
    archive.begin('video', 'en');
    archive.setTitle('Video title');
    archive.track(turn);
    archive.begin('meet', 'en');
    archive.setTitle('Meet - abc-defg-hij');
    archive.track({ ...turn, speaker: 1, addressed: true });
    archive.track({ ...turn, speaker: 2 });
    archive.track({ ...turn, speaker: 1 });
    const before = await listMeetings();
    archive.setTitle('Meet - Sprint <review>');
    archive.end();
    archive.setTitle('Stale title');
    return { before, after: await listMeetings() };
  });
  assert.equal(saved.before.length, 1);
  assert.equal(saved.before[0].title, undefined);
  assert.deepEqual(saved.after, [{ ...saved.before[0], title: 'Sprint <review>' }]);

  const reopened = await openPanel();
  await reopened.click('#history-open');
  const list = await entries(reopened, 1);
  assert.equal(await list.locator('.history-name').innerText(), 'Sprint <review>');
  await reopened.fill('#history-search', 'no match');
  await entries(reopened, 0);
  await reopened.fill('#history-search', 'SPRINT');
  await (await entries(reopened, 1)).first().click();
  assert.equal(await reopened.innerText('#history-title'), 'Sprint <review>');
  const badges = reopened.locator('#history-turns time + .speaker-badge');
  assert.deepEqual(await badges.allInnerTexts(), ['Speaker 1', 'Speaker 2', 'Speaker 1']);
  const colors = await badges.evaluateAll(nodes => nodes.map(node => {
    const style = getComputedStyle(node);
    return [style.color, style.backgroundColor, style.borderColor];
  }));
  assert.deepEqual(colors[0], colors[2]);
  assert.notDeepEqual(colors[0], colors[1]);
  assert.equal(await reopened.innerText('#history-turns .speaker-badge + .source-language + .tag'), 'For you?');
  await reopened.click('#history .close');
  await reopened.waitForFunction(() => document.querySelector('#history-title').textContent === 'Meeting history');
  assert.equal(await reopened.textContent('#history-turns'), '');
});

test('history identifies mixed and single-language meetings and shows original text once', async t => {
  const page = await temporaryProfile(t)({ saveHistory: true, showJapanese: true, showRomaji: true });
  await page.evaluate(async () => {
    const { saveMeeting } = await import('./lib/history.js');
    const base = { source: 'meet', target: 'es', startedAt: Date.now() };
    const english = { text: 'It is ready.', sourceLanguage: 'en', translation: 'Está listo.', reading: 'It is ready.' };
    const mixed = { text: 'Thanks, ミナさん。', sourceLanguage: 'mul', translation: 'Gracias, Mina.' };
    await saveMeeting({ ...base, id: 'meeting', turns: [
      { text: 'おはよう。', sourceLanguage: 'ja', translation: 'Buenos días.', reading: 'Ohayō.' },
      english,
      { text: 'Perfecto.', sourceLanguage: 'es', translation: 'Perfecto.' },
    ] });
    await saveMeeting({ ...base, id: 'english', startedAt: base.startedAt - 1000, turns: [english] });
    await saveMeeting({ ...base, id: 'mixed', startedAt: base.startedAt - 2000, turns: [mixed] });
  });
  await page.click('#history-open');
  const list = await entries(page, 3);
  assert.deepEqual(await list.locator('.history-pair').allInnerTexts(), ['Mixed → ES', 'EN → ES', 'Mixed → ES']);
  await list.first().click();
  const turns = page.locator('#history-turns');
  assert.deepEqual(await turns.locator('.source-language').allInnerTexts(), ['JA', 'EN', 'ES']);
  assert.deepEqual(await turns.locator('.original').evaluateAll(lines => lines.map(line =>
    [line.lang, line.dir, line.textContent])), [['ja', 'auto', 'おはよう。'], ['en', 'auto', 'It is ready.']]);
  assert.deepEqual(await turns.locator('.reading').allInnerTexts(), ['Ohayō.']);
  assert.deepEqual(await turns.locator('.translation').allInnerTexts(), ['Buenos días.', 'Está listo.', 'Perfecto.']);
  await page.click('#history-back');
  await list.last().click();
  assert.equal(await turns.locator('.source-language').innerText(), 'MIX');
});

test('searches saved Meet text and replies, confirms deletion and clears history independently', async t => {
  const openPanel = temporaryProfile(t);
  const page = await openPanel();
  await page.click('#settings');
  await page.fill('#profile-name', aliases);
  await page.check('#save-history');
  await saveSettings(page);
  assert.equal(await saveTestMeeting(page), true);
  assert.equal(await saveTestMeeting(page, 'second'), true);
  await page.click('#history-open');
  await entries(page, 2);
  await page.fill('#history-search', 'no match');
  await entries(page, 0);
  await page.fill('#history-search', 'DESIGN');
  await (await entries(page, 1)).first().click();
  assert.match(await page.innerText('#history-turns'), /review the design/);
  await page.click('#history-back');
  await page.fill('#history-search', 'Owarimashita');
  await (await entries(page, 1)).first().click();
  assert.match(await page.innerText('#history-turns'), /How is testing going/);
  await page.click('#history-delete');
  await page.click('#history-confirm .close');
  assert.deepEqual(await savedIds(page), ['second', 'first']);
  await page.click('#history-delete');
  await page.click('#confirm-delete');
  await page.fill('#history-search', '');
  await entries(page, 1);
  assert.deepEqual(await savedIds(page), ['second']);
  await page.click('#history-clear');
  await page.click('#confirm-delete');
  await entries(page, 0);
  await page.click('#history .close');
  await page.reload();
  await page.waitForFunction(() => Boolean(document.querySelector('#start').onclick));
  assert.equal(await page.inputValue('#aliases'), aliases);
  const stored = await page.evaluate(() => chrome.storage.local.get(null));
  assert.ok(stored.profile.saveHistory);
  assert.ok(!Object.keys(stored).some(key => key.startsWith('meeting:')));
});
