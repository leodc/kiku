import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';

const extension = fileURLToPath(new URL('../../extension', import.meta.url));
const profile = 'Mina, ミナ';
const fakeKey = 'sk-fake-value-for-offline-tests';
const meetingToggle = '#meeting-fields > summary';

async function openPanel(t, folder = extension) {
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${folder}`, `--load-extension=${folder}`],
  });
  t.after(() => context.close());
  context.setDefaultTimeout(5000);
  const requests = [];
  await context.route(/^https?:/, route => { requests.push(route.request().url()); return route.abort(); });
  t.after(() => assert.deepEqual(requests, []));
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const page = context.pages()[0];
  await page.goto(new URL('sidepanel.html', worker.url()).href);
  await page.waitForFunction(() => Boolean(document.querySelector('#start').onclick));
  return page;
}

async function saveSettings(page) {
  await page.click('#save-settings');
  await page.waitForSelector('#settings-dialog', { state: 'hidden' });
}

async function reloadPanel(page) {
  await page.reload();
  await page.waitForFunction(() => Boolean(document.querySelector('#start').onclick));
}

async function checkCollapsedMeeting(page, state) {
  assert.ok(await page.isVisible(meetingToggle));
  assert.equal(await page.getAttribute('#meeting-fields', 'open'), null);
  assert.ok(await page.isHidden('#aliases'));
  assert.ok(await page.isHidden('#notes'));
  assert.equal(await page.innerText('#meeting-summary'), state);
}

async function checkCredential(page, configured) {
  assert.equal(await page.getAttribute('#key-status', 'data-configured'), String(configured));
  // Escape hides a native dialog before the browser dispatches its close event.
  await page.waitForFunction(() => document.getElementById('key').value === '');
  const storage = await page.evaluate(async key => {
    const contains = async area => JSON.stringify(await chrome.storage[area].get(null)).includes(key);
    return { local: await contains('local'), session: await contains('session'), sync: await contains('sync') };
  }, fakeKey);
  assert.deepEqual(storage, { local: false, session: false, sync: false });
  assert.equal(await page.evaluate(async () => {
    const { openaiKey } = await chrome.storage.session.get('openaiKey');
    return Boolean(openaiKey?.data && openaiKey?.iv && openaiKey.v === 1);
  }), configured);
}

test('the English setup starts empty and offers Meeting and Video', async t => {
  const page = await openPanel(t);
  await page.setViewportSize({ width: 320, height: 640 });
  assert.equal(await page.getAttribute('html', 'lang'), 'en');
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 320);
  await checkCollapsedMeeting(page, 'Optional');
  assert.match(await page.innerText(meetingToggle), /Meeting details/);
  assert.ok(await page.isVisible('#key-status'));
  assert.ok(await page.isHidden('#active-provider'));
  assert.ok(await page.isHidden('#local-guide'));
  const setup = page.locator('#setup');
  assert.ok(await setup.evaluate(el => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth));
  assert.equal(await page.inputValue('#aliases'), '');
  assert.equal(await page.inputValue('#notes'), '');
  assert.equal(await page.getAttribute('#es', 'aria-pressed'), 'true');
  assert.deepEqual(await page.locator('#source option').evaluateAll(options => options.map(o => o.value)),
    ['meet', 'video']);
  assert.equal(await page.innerText('#start'), 'Start listening');
  assert.equal(await page.innerText('.languages > span'), 'Auto-detect');
  assert.ok(await page.locator('.languages > span').evaluate(el => el.clientHeight < 30));
  await page.selectOption('#source', 'video');
  assert.ok(await page.isHidden(meetingToggle));
  assert.equal(await page.innerText('#start'), 'Start translating');
  assert.equal(await page.innerText('.languages > span'), 'Auto-detect');
});

test('buttons and selects underline keyboard focus only and keep the system outline in forced colors', async t => {
  const page = await openPanel(t);
  async function checkFocus(selector, indicator) {
    const actual = await page.locator(selector).evaluate(el => ({
      focused: document.activeElement === el,
      outline: getComputedStyle(el).outlineStyle !== 'none',
      underline: getComputedStyle(el).backgroundImage.includes('linear-gradient('),
    }));
    assert.deepEqual(actual, { focused: true, outline: indicator === 'outline', underline: indicator === 'underline' }, selector);
  }
  await page.selectOption('#source', 'video');
  await page.selectOption('#provider', 'local');
  for (const selector of ['#source', '#provider', '#en']) {
    await page.click(selector);
    await checkFocus(selector, 'none');
    await page.keyboard.press('Escape');
  }
  await page.focus('#provider');
  await page.keyboard.press('Shift+Tab');
  await checkFocus('#source', 'underline');
  for (const selector of ['#provider', '#local-language', '#es', '#en']) {
    await page.keyboard.press('Tab');
    await checkFocus(selector, 'underline');
  }
  await page.click('#local-guide');
  await checkFocus('#helper-setup .close', 'none');
  await page.keyboard.press('Escape');
  await checkFocus('#local-guide', 'underline');
  await page.click('#translate-open');
  await page.keyboard.press('Shift+Tab');
  await checkFocus('#translate-target', 'underline');
  await page.emulateMedia({ forcedColors: 'active' });
  await page.keyboard.press('Shift+Tab');
  await checkFocus('#translate-source', 'outline');
  await page.keyboard.press('Escape');
  await checkFocus('#translate-open', 'outline');
});

test('sensitive fields opt out of spelling services and form history', async t => {
  const page = await openPanel(t);
  const fields = await page.locator('textarea, input:not([type=radio], [type=checkbox])')
    .evaluateAll(nodes => nodes.map(({ id, spellcheck, autocomplete }) => ({ id, spellcheck, autocomplete })));
  assert.equal(fields.length, 6);
  for (const field of fields) {
    assert.equal(field.spellcheck, false, field.id);
    assert.equal(field.autocomplete, 'off', field.id);
  }
});

test('settings cancel cleanly and save the API key only for this Chrome session', async t => {
  const page = await openPanel(t);
  await page.click('#start');
  await page.waitForSelector('#key:focus');
  assert.equal(await page.getAttribute('#key', 'type'), 'password');
  await page.fill('#key', fakeKey);
  await page.fill('#profile-name', 'Discard this');
  await page.click('#reveal');
  assert.equal(await page.getAttribute('#key', 'type'), 'text');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#settings-dialog', { state: 'hidden' });
  await checkCredential(page, false);
  await page.click('#key-status');
  assert.equal(await page.getAttribute('#key', 'type'), 'password');
  assert.equal(await page.inputValue('#profile-name'), '');
  await page.fill('#key', fakeKey);
  await saveSettings(page);
  await reloadPanel(page);
  await checkCredential(page, true);

  await page.click('#start');
  await page.waitForSelector('#alert');
  assert.match(await page.innerText('#alert'), /Google Meet/);
  await page.click('#settings');
  assert.equal(await page.inputValue('#key'), '');
  await page.click('#remove-key');
  await page.click('#settings-dialog .close');
  await checkCredential(page, true);
  await page.click('#settings');
  await page.click('#remove-key');
  await saveSettings(page);
  await checkCredential(page, false);
});

async function hasSavedKey(page) {
  return page.evaluate(async () => 'rememberedOpenaiKey' in await chrome.storage.local.get('rememberedOpenaiKey'));
}

test('retention changes require Save and can reuse an existing key without revealing it', async t => {
  const page = await openPanel(t);
  await page.click('#settings');
  await page.check('#remember-key');
  await page.click('#save-settings');
  await page.waitForSelector('#settings-error');
  assert.equal(await hasSavedKey(page), false);
  await page.uncheck('#remember-key');
  await page.fill('#key', fakeKey);
  await saveSettings(page);

  await page.selectOption('#source', 'video');
  await page.click('#settings');
  await page.check('#remember-key');
  await page.keyboard.press('Escape');
  await checkCredential(page, true);
  assert.equal(await hasSavedKey(page), false);
  await page.click('#settings');
  assert.equal(await page.inputValue('#key'), '');
  await page.check('#remember-key');
  await saveSettings(page);
  assert.equal(await hasSavedKey(page), true);
  assert.equal(await page.innerText('#key-status span'), 'Saved here');

  await reloadPanel(page);
  await page.click('#settings');
  await page.uncheck('#remember-key');
  await saveSettings(page);
  assert.equal(await hasSavedKey(page), false);
  await checkCredential(page, true);
  await page.evaluate(() => chrome.storage.session.clear());
  await reloadPanel(page);
  await checkCredential(page, false);
});

test('a stale panel cannot restore a removed key and Clear my data clears all panels', async t => {
  const first = await openPanel(t);
  await first.click('#settings');
  await first.fill('#key', fakeKey);
  await first.check('#remember-key');
  await saveSettings(first);
  const second = await first.context().newPage();
  await second.goto(first.url());
  await second.waitForFunction(() => document.querySelector('#start').onclick);
  await second.click('#settings');
  await second.fill('#key', 'uncommitted-replacement');

  await first.click('#key-status');
  await first.click('#remove-key');
  await saveSettings(first);
  await second.waitForSelector('#key-status[data-configured=false]', { state: 'attached' });
  await second.click('#save-settings');
  await second.waitForSelector('#settings-error');
  assert.match(await second.innerText('#settings-error'), /another window/);
  await second.keyboard.press('Escape');
  await reloadPanel(first);
  assert.equal(await hasSavedKey(first), false);
  await checkCredential(first, false);

  await first.click('#settings');
  await first.fill('#key', fakeKey);
  await first.check('#remember-key');
  await saveSettings(first);
  await second.waitForSelector('#key-status[data-configured=true]');
  await first.click('#help');
  await first.click('#forget');
  assert.ok(await first.locator('#forget-confirm .close').evaluate(el => el === document.activeElement));
  await first.keyboard.press('Escape');
  await first.waitForSelector('#forget-confirm', { state: 'hidden' });
  assert.ok(await hasSavedKey(second));
  await first.click('#forget');
  await first.click('#confirm-forget');
  await first.waitForSelector('#info', { state: 'hidden' });
  await second.waitForSelector('#key-status[data-configured=false]');
  assert.equal(await hasSavedKey(second), false);
  await checkCredential(second, false);
});

test('an encryption failure saves no credential and exposes no error details', async t => {
  const page = await openPanel(t);
  await page.evaluate(() => {
    crypto.subtle.encrypt = async () => { throw new Error('Private encryption error'); };
  });
  await page.click('#settings');
  await page.fill('#key', fakeKey);
  await page.check('#remember-key');
  await page.click('#save-settings');
  await page.waitForSelector('#settings-error');
  assert.doesNotMatch(await page.innerText('#settings-error'), /Private|sk-fake/);
  await page.keyboard.press('Escape');
  await checkCredential(page, false);
  assert.equal(await hasSavedKey(page), false);
});

test('a damaged profile cannot prevent removal of the independent remembered key', async t => {
  const page = await openPanel(t);
  await page.click('#settings');
  await page.fill('#profile-name', profile);
  await page.fill('#key', fakeKey);
  await page.check('#remember-key');
  await saveSettings(page);
  await page.evaluate(async () => {
    const { profile } = await chrome.storage.local.get('profile');
    profile.aliases.data = 'invalid';
    await chrome.storage.local.set({ profile });
  });
  await reloadPanel(page);
  await page.click('#settings');
  await page.click('#remove-key');
  await saveSettings(page);
  await checkCredential(page, false);
  assert.equal(await hasSavedKey(page), false);
  const aliasData = await page.evaluate(async () => (await chrome.storage.local.get('profile')).profile.aliases.data);
  assert.equal(aliasData, 'invalid');
});

test('unreadable saved keys stay removable and cannot fall back to a stale session key', async t => {
  const page = await openPanel(t);
  await page.evaluate(async key => {
    const { seal } = await import('./lib/vault.js');
    await chrome.storage.local.set({ rememberedOpenaiKey: await seal('wrong purpose', 'profile:aliases') });
    await chrome.storage.session.set({ openaiKey: key });
  }, fakeKey);
  await reloadPanel(page);
  assert.equal(await page.getAttribute('#key-status', 'data-configured'), 'false');
  await page.click('#settings');
  assert.match(await page.innerText('#key-hint'), /couldn’t read/);
  await page.click('#remove-key');
  await saveSettings(page);
  await reloadPanel(page);
  assert.equal(await hasSavedKey(page), false);
  await checkCredential(page, false);
});

test('Video isolates the meeting profile and forget clears all settings', async t => {
  const page = await openPanel(t);
  await page.click('#settings');
  await page.fill('#profile-name', profile);
  await page.fill('#key', fakeKey);
  await page.check('#romaji-only');
  await saveSettings(page);
  await checkCollapsedMeeting(page, 'Names');
  assert.equal(await page.inputValue('#aliases'), profile);
  // Simulate a fresh Chrome session without assuming how preferences are encoded.
  await page.evaluate(() => chrome.storage.session.clear());
  await reloadPanel(page);
  await checkCredential(page, false);
  assert.equal(await page.inputValue('#aliases'), profile);
  await page.click('#settings');
  assert.ok(await page.isChecked('#romaji-only'));
  await page.fill('#key', fakeKey);
  await saveSettings(page);
  await page.click(meetingToggle);
  await page.fill('#aliases', 'Team alias');
  await page.fill('#notes', 'Private notes');
  await page.selectOption('#source', 'video');
  assert.ok(await page.isHidden('#meeting-fields'));
  assert.equal(await page.getAttribute('#meeting-fields', 'open'), null);
  assert.equal(await page.inputValue('#aliases'), '');
  assert.equal(await page.inputValue('#notes'), '');
  assert.ok(await page.isHidden('#history-open'));
  await page.click('#en');
  await page.click('#settings');
  for (const id of ['profile-name', 'storage-settings', 'reply-settings']) assert.ok(await page.isHidden('#' + id));
  assert.equal(await page.inputValue('#profile-name'), '');
  await page.check('#show-japanese');
  await saveSettings(page);
  await page.selectOption('#source', 'meet');
  await checkCollapsedMeeting(page, 'Names & notes');
  assert.equal(await page.inputValue('#aliases'), 'Team alias');
  assert.equal(await page.inputValue('#notes'), 'Private notes');
  assert.equal(await page.getAttribute('#es', 'aria-pressed'), 'true');
  assert.ok(await page.isVisible('#history-open'));
  await page.selectOption('#source', 'video');
  assert.equal(await page.getAttribute('#en', 'aria-pressed'), 'true');
  await page.selectOption('#source', 'meet');
  await checkCredential(page, true);
  await reloadPanel(page);
  assert.equal(await page.inputValue('#aliases'), 'Team alias');
  await page.click('#settings');
  assert.equal(await page.inputValue('#profile-name'), profile);
  assert.ok(await page.isChecked('#romaji-only'));
  await page.click('#settings-dialog .close');
  await page.click('#help');
  await page.click('#forget');
  await page.click('#confirm-forget');
  await page.waitForSelector('#info', { state: 'hidden' });
  await reloadPanel(page);
  await checkCredential(page, false);
  assert.equal(await page.inputValue('#notes'), '');
  assert.equal(await page.inputValue('#aliases'), '');
  await page.click('#settings');
  assert.equal(await page.inputValue('#profile-name'), '');
  assert.ok(await page.isChecked('#romaji-both'));
});

test('conversation extras and suggested replies can be configured independently', async t => {
  const page = await openPanel(t);
  await page.evaluate(aliases => chrome.storage.local.set({ profile: { aliases, romajiOnly: true } }), profile);
  await reloadPanel(page);
  assert.equal(await page.inputValue('#aliases'), profile);
  await page.click('#settings');
  assert.ok(await page.isChecked('#romaji-only'));
  assert.ok(!await page.isChecked('#show-romaji'));
  assert.ok(!await page.isChecked('#show-japanese'));
  await page.check('#show-romaji');
  await saveSettings(page);
  await reloadPanel(page);
  await page.click('#settings');
  assert.ok(await page.isChecked('#romaji-only'));
  assert.ok(await page.isChecked('#show-romaji'));
  assert.ok(!await page.isChecked('#show-japanese'));
});

test('the meeting summary reveals only which fields are filled and restores the collapsed draft on reload', async t => {
  const page = await openPanel(t);
  await page.click(meetingToggle);
  const notes = 'Discuss the new schedule.\nConfirm availability.';
  await page.fill('#notes', notes);
  assert.equal(await page.innerText('#meeting-summary'), 'Notes');
  await page.fill('#aliases', profile);
  assert.equal(await page.innerText('#meeting-summary'), 'Names & notes');
  await page.click('#en');
  await reloadPanel(page);
  await checkCollapsedMeeting(page, 'Names & notes');
  const summary = await page.locator(meetingToggle).evaluate(el => el.outerHTML);
  assert.doesNotMatch(summary, /Mina|ミナ|Discuss the new schedule|Confirm availability/);
  assert.equal(await page.getAttribute('#en', 'aria-pressed'), 'true');
  assert.equal(await page.inputValue('#aliases'), profile);
  assert.equal(await page.inputValue('#notes'), notes);

  await page.click(meetingToggle);
  await page.selectOption('#provider', 'local');
  assert.ok(await page.isHidden('#meeting-fields'));
  assert.equal(await page.getAttribute('#meeting-fields', 'open'), null);
  assert.equal(await page.inputValue('#aliases'), '');
  assert.equal(await page.inputValue('#notes'), '');
  await page.selectOption('#provider', 'openai');
  await checkCollapsedMeeting(page, 'Names & notes');
  await page.click(meetingToggle);
  assert.equal(await page.inputValue('#aliases'), profile);
  assert.equal(await page.inputValue('#notes'), notes);
  await page.fill('#notes', '');
  assert.equal(await page.innerText('#meeting-summary'), 'Names');
  await page.fill('#aliases', '');
  assert.equal(await page.innerText('#meeting-summary'), 'Optional');
});

test('the startup check can read its local manifest without any outside requests', async t => {
  const page = await openPanel(t);
  const worker = page.context().serviceWorkers()[0];
  const result = await worker.evaluate(async () => {
    const local = await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' });
    const panels = await chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'] });
    return [(await local.json()).version, chrome.runtime.getManifest().version, panels.length];
  });
  assert.equal(result[0], result[1]);
  assert.equal(result[2], 0);
});

async function reloadExtension(page) {
  await page.click('#help');
  await page.click('#local-update summary');
  assert.match(await page.innerText('#version'), /^Kiku \d+\.\d+\.\d+$/);
  const context = page.context();
  const panelURL = page.url();
  // A command-line loaded extension works initially with Developer mode off,
  // but Chrome disables it on reload. Mirror the documented installation
  // steps in this test's fresh temporary profile.
  const manager = await context.newPage();
  await manager.goto('chrome://extensions/');
  const devMode = manager.locator('#devMode');
  if (!await devMode.isChecked()) await devMode.click();
  await page.bringToFront();
  const restarted = context.waitForEvent('serviceworker', { timeout: 10000 });
  await page.click('#reload').catch(error => {
    if (!page.isClosed()) throw error; // Reload tears down the panel.
  });
  await restarted;
  const reopened = await context.newPage();
  await reopened.goto(panelURL);
  await reopened.waitForFunction(() => Boolean(document.querySelector('#start').onclick));
  return reopened;
}

test('unpacked builds can reload their local files and retain only the saved profile by default', async t => {
  const page = await openPanel(t);
  await page.click('#settings');
  await page.fill('#profile-name', profile);
  await page.fill('#key', fakeKey);
  assert.ok(!await page.isChecked('#remember-key'));
  await saveSettings(page);
  await checkCredential(page, true);
  const reopened = await reloadExtension(page);
  assert.equal(await reopened.inputValue('#aliases'), profile);
  await checkCredential(reopened, false);
});

test('updating an unpacked extension preserves an opted-in key without exposing it', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'kiku-update-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  cpSync(extension, folder, { recursive: true });
  const page = await openPanel(t, folder);
  await page.click('#settings');
  await page.fill('#key', fakeKey);
  await page.check('#remember-key');
  await saveSettings(page);
  const storage = await page.evaluate(async key => {
    const { local, sync, session } = chrome.storage;
    const saved = await local.get(null);
    const { data, iv, v } = saved.rememberedOpenaiKey ?? {};
    return {
      encrypted: Boolean(data && iv && v === 1),
      plaintext: JSON.stringify([saved, await sync.get(null)]).includes(key),
      session: 'openaiKey' in await session.get(null),
    };
  }, fakeKey);
  assert.deepEqual(storage, { encrypted: true, plaintext: false, session: false });

  const file = join(folder, 'manifest.json');
  const manifest = JSON.parse(readFileSync(file, 'utf8'));
  const version = [Number(manifest.version.split('.')[0]) + 1, 0, 0].join('.');
  writeFileSync(file, JSON.stringify({ ...manifest, version }));
  const reopened = await reloadExtension(page);
  assert.equal(await reopened.evaluate(() => chrome.runtime.getManifest().version), version);
  assert.equal(await reopened.getAttribute('#key-status', 'data-configured'), 'true');
  assert.equal(await reopened.evaluate(async () => 'openaiKey' in await chrome.storage.session.get(null)), false);
  await reopened.click('#settings');
  assert.ok(await reopened.isChecked('#remember-key'));
  assert.equal(await reopened.inputValue('#key'), '');
  assert.ok(await reopened.isHidden('#reveal'));
});

test('the bottom translator leaves setup usable and handles plain Enter, line breaks and IME input', async t => {
  const page = await openPanel(t);
  await page.setViewportSize({ width: 320, height: 480 });
  await page.selectOption('#source', 'video');
  assert.ok(await page.isHidden('#translator'));
  await page.click('#translate-open');
  assert.ok(await page.isVisible('#translate-input:focus'));
  assert.equal(await page.locator(':modal').count(), 0);
  await page.click('#en');
  assert.equal(await page.getAttribute('#en', 'aria-pressed'), 'true');
  assert.equal(await page.inputValue('#translate-target'), 'ja');
  await page.click('#translate-settings');
  await page.keyboard.press('Escape');
  assert.ok(await page.isVisible('#translator'));
  await page.click('#translate-settings');
  await page.fill('#key', fakeKey);
  await saveSettings(page);
  await page.evaluate(() => {
    window.translationInputs = [];
    window.fetch = async (url, { body }) => {
      window.translationInputs.push(JSON.parse(JSON.parse(body).input).text);
      const text = JSON.stringify({ translation: 'ありがとうございました。', reading: 'Arigatō gozaimashita. '.repeat(60) });
      return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text }] }] });
    };
  });
  await page.fill('#translate-input', 'Thank you');
  await page.press('#translate-input', 'Shift+Enter');
  await page.keyboard.type('very much');
  await page.dispatchEvent('#translate-input', 'keydown', { key: 'Enter', isComposing: true });
  assert.ok(await page.isEnabled('#translate-submit'));
  await page.press('#translate-input', 'Enter');
  await page.waitForSelector('#translate-output .copy');
  assert.deepEqual(await page.evaluate(() => window.translationInputs), ['Thank you\nvery much']);
  const box = await page.locator('#translator').boundingBox();
  assert.ok(box.y + box.height <= 480 && box.y >= 480 * 0.65);
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 320);
  assert.ok(await page.locator('#translate-output').evaluate(el => el.scrollHeight > el.clientHeight));
  await page.fill('#translate-input', 'A new phrase');
  assert.equal(await page.textContent('#translate-output'), '');
  await page.keyboard.press('Escape');
  assert.ok(await page.isVisible('#translate-open:focus'));
  assert.equal(await page.inputValue('#translate-input'), '');
});

test('typed translation works in both directions without sharing meeting data or starting capture', async t => {
  const page = await openPanel(t);
  const phrase = 'Can I share my screen?';
  const japanese = '画面を共有してもいいですか？';
  const reading = 'Gamen o kyōyū shite mo ii desu ka?';
  const spanish = '¿Puedo compartir mi pantalla?';
  await page.evaluate(({ japanese, reading, spanish }) => {
    window.translationRequests = [];
    window.fetch = async (url, { body }) => {
      if (url !== 'https://api.openai.com/v1/responses') throw new Error('Unexpected request');
      const request = JSON.parse(body);
      window.translationRequests.push(request);
      const answer = request.instructions.includes('into Japanese') ?
        { translation: japanese, reading } : { translation: spanish };
      const content = [{ type: 'output_text', text: JSON.stringify(answer) }];
      return Response.json({ status: 'completed', output: [{ type: 'message', content }] });
    };
  }, { japanese, reading, spanish });

  await page.click(meetingToggle);
  await page.fill('#aliases', 'Private alias');
  await page.fill('#notes', 'Private notes');
  await page.click('#translate-open');
  assert.equal(await page.inputValue('#translate-target'), 'ja');
  await page.click('#translate-settings');
  await page.fill('#key', fakeKey);
  await saveSettings(page);
  assert.ok(await page.isVisible('#translator'));
  assert.ok(await page.isDisabled('#translate-submit'));
  await page.fill('#translate-input', phrase);
  assert.equal(await page.evaluate(() => window.translationRequests.length), 0);
  await page.click('#translate-submit');
  const output = page.locator('#translate-output');
  assert.equal(await output.locator('p[lang="ja-Latn"]').innerText(), reading);
  assert.equal(await output.locator('p').count(), 1);
  assert.equal(await output.locator('.copy:visible').count(), 1);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text; } } });
  });
  await output.getByRole('button', { name: 'Copy Rōmaji' }).click();
  assert.equal(await page.evaluate(() => window.copied), reading);

  await page.selectOption('#translate-target', 'es');
  await page.fill('#translate-input', japanese);
  await page.press('#translate-input', 'Control+Enter');
  assert.equal(await output.locator('p[lang="es"]').innerText(), spanish);
  assert.equal(await output.locator('.copy:visible').count(), 1);
  const requests = await page.evaluate(() => window.translationRequests);
  assert.deepEqual(requests.map(r => JSON.parse(r.input)), [{ text: phrase }, { text: japanese }]);
  assert.doesNotMatch(JSON.stringify(requests), /Private alias|Private notes/);
  assert.match(requests[1].instructions, /into natural Mexican Spanish/);
  assert.deepEqual(await page.evaluate(() => chrome.tabCapture.getCapturedTabs()), []);
  const stored = await page.evaluate(async () => JSON.stringify(await Promise.all(
    ['session', 'local', 'sync'].map(area => chrome.storage[area].get(null)),
  )));
  for (const text of [phrase, japanese, reading, spanish]) assert.ok(!stored.includes(text));
  await page.click('#translate-close');
  assert.ok(await page.isHidden('#translator'));
  assert.equal(await page.inputValue('#translate-input'), '');
  await page.click('#translate-open');
  assert.equal(await page.inputValue('#translate-target'), 'ja');
  assert.equal(await output.textContent(), '');
  assert.equal(await page.inputValue('#notes'), 'Private notes');
});

test('typed translation preserves Japanese when the returned pronunciation repeats the input', async t => {
  const page = await openPanel(t);
  await page.click('#settings');
  await page.fill('#key', fakeKey);
  await saveSettings(page);
  await page.evaluate(() => {
    const text = JSON.stringify({ translation: 'また明日。', reading: 'Hasta mañana.' });
    const content = [{ type: 'output_text', text }];
    window.fetch = async () => Response.json({ status: 'completed', output: [{ type: 'message', content }] });
  });
  await page.click('#translate-open');
  await page.fill('#translate-input', 'Hasta mañana');
  await page.click('#translate-submit');
  const output = page.locator('#translate-output');
  assert.equal(await output.locator('[lang=ja]').innerText(), 'また明日。');
  assert.match(await output.innerText(), /Reading unavailable/);
  assert.equal(await output.locator('.copy').count(), 1);
  assert.equal(await output.locator('.copy').getAttribute('aria-label'), 'Copy Japanese');
});

test('typed translation hides error details and cancels the pending retry on Escape', async t => {
  const page = await openPanel(t);
  await page.click('#settings');
  await page.fill('#key', fakeKey);
  await saveSettings(page);
  await page.evaluate(() => {
    let first = true;
    window.fetch = async (url, { signal }) => {
      if (first) {
        first = false;
        return new Response('Private provider details', { status: 429 });
      }
      window.pendingTranslation = signal;
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    };
  });
  await page.click('#translate-open');
  await page.fill('#translate-input', 'Please repeat that.');
  await page.click('#translate-submit');
  await page.waitForSelector('#translate-error');
  assert.doesNotMatch(await page.innerText('#translate-error'), /Private provider details/);
  await page.click('#translate-submit');
  await page.waitForFunction(() => window.pendingTranslation && !window.pendingTranslation.aborted);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.pendingTranslation.aborted);
  await page.click('#translate-open');
  assert.equal(await page.inputValue('#translate-input'), '');
  assert.ok(await page.isHidden('#translate-error'));
  assert.ok(await page.isDisabled('#translate-submit'));
});

test('rejects credentials outside Settings and hides an unsaved key on blur and storage failure', async t => {
  const page = await openPanel(t);
  await page.click('#settings');
  await page.fill('#profile-name', 'Mina ' + fakeKey);
  await page.fill('#key', fakeKey);
  await page.click('#reveal');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  assert.equal(await page.getAttribute('#key', 'type'), 'password');
  await page.click('#save-settings');
  await page.waitForSelector('#settings-error');
  assert.match(await page.innerText('#settings-error'), /aliases/);
  assert.ok(!await page.evaluate(async () => (await chrome.storage.local.get('profile')).profile));
  await page.fill('#profile-name', profile);
  await page.fill('#key', 'Bearer ' + fakeKey);
  await page.click('#save-settings');
  assert.match(await page.innerText('#settings-error'), /without spaces/);
  await page.fill('#key', fakeKey);
  await saveSettings(page);
  await page.click(meetingToggle);
  await page.fill('#aliases', 'ミナ' + fakeKey);
  await page.fill('#notes', 'Update ' + fakeKey);
  await page.click('#en');
  await reloadPanel(page);
  assert.equal(await page.inputValue('#aliases'), 'ミナ[redacted]');
  assert.equal(await page.inputValue('#notes'), 'Update [redacted]');
  await page.click('#translate-open');
  await page.fill('#translate-input', 'Translate ' + fakeKey);
  await page.click('#translate-submit');
  await page.waitForSelector('#translate-error');
  assert.match(await page.innerText('#translate-error'), /possible API key/);
  assert.equal(await page.inputValue('#translate-input'), '');
  await page.keyboard.press('Escape');
  await checkCredential(page, true);
});

test('failed key storage transitions cannot leave a stale session fallback', async t => {
  const page = await openPanel(t);
  await page.click('#settings');
  await page.fill('#key', fakeKey);
  await saveSettings(page);
  await page.click('#settings');
  await page.check('#remember-key');
  await page.fill('#key', 'sk-new-fake-replacement');
  await page.click('#reveal');
  await page.evaluate(() => {
    chrome.storage.local.set = async () => { throw new Error('private details'); };
  });
  await page.click('#save-settings');
  await page.waitForSelector('#settings-error');
  assert.doesNotMatch(await page.innerText('#settings-error'), /private details|sk-new/);
  assert.equal(await page.getAttribute('#key', 'type'), 'password');
  assert.equal(await page.inputValue('#key'), '');
  await reloadPanel(page);
  await checkCredential(page, false);
  assert.equal(await hasSavedKey(page), false);
});

test('Clear my data purges every draft and closes sensitive views in other panels', async t => {
  const page = await openPanel(t);
  await page.click('#settings');
  await page.fill('#profile-name', profile);
  await page.fill('#key', fakeKey);
  await page.check('#save-history');
  await saveSettings(page);
  await page.click(meetingToggle);
  await page.fill('#notes', 'Project draft');
  const second = await page.context().newPage();
  await second.goto(page.url());
  await second.waitForFunction(() => document.getElementById('start').onclick);
  await second.click(meetingToggle);
  await second.fill('#notes', 'Another meeting');
  await second.click('#translate-open');
  await second.fill('#translate-input', 'Private translation');
  await page.evaluate(async () => {
    const { storeDraft } = await import('./lib/session.js');
    await storeDraft('draft:345', { context: 'Other window', target: 'en' }, undefined);
  });
  await page.click('#help');
  await page.click('#forget');
  await page.click('#confirm-forget');
  await second.waitForSelector('#translator', { state: 'hidden' });
  await checkCollapsedMeeting(second, 'Optional');
  assert.equal(await second.inputValue('#translate-input'), '');
  assert.equal(await second.inputValue('#aliases'), '');
  assert.equal(await second.inputValue('#notes'), '');
  const remaining = await page.evaluate(async () => {
    const { storeDraft } = await import('./lib/session.js');
    await storeDraft('draft:345', { context: 'Delayed write' }, undefined);
    return Object.keys(await chrome.storage.session.get(null)).filter(key => key.startsWith('draft:'));
  });
  assert.deepEqual(remaining, []);
  await reloadPanel(second);
  await checkCredential(second, false);
  assert.equal(await second.inputValue('#notes'), '');
});

test('a stale profile editor cannot enable history again or restore erased names', async t => {
  const page = await openPanel(t);
  await page.click('#settings');
  await page.fill('#profile-name', profile);
  await page.check('#save-history');
  await saveSettings(page);
  const second = await page.context().newPage();
  await second.goto(page.url());
  await second.waitForFunction(() => document.getElementById('start').onclick);
  await second.click('#settings');
  await page.click('#settings');
  await page.uncheck('#save-history');
  await page.fill('#profile-name', '');
  await saveSettings(page);
  await second.click('#save-settings');
  await second.waitForSelector('#settings-error');
  assert.match(await second.innerText('#settings-error'), /another window/);
  const saved = await page.evaluate(async () => (await chrome.storage.local.get('profile')).profile);
  assert.equal(saved.saveHistory, false);
  assert.equal(saved.aliases, '');
  await page.click('#help');
  await page.click('#forget');
  await page.click('#confirm-forget');
  await second.waitForSelector('#settings-dialog', { state: 'hidden' });
  assert.equal(await second.inputValue('#profile-name'), '');
  assert.equal(await second.inputValue('#key'), '');
});

test('new panels remember the selected processor without rerouting an open panel', async t => {
  const first = await openPanel(t);
  await first.setViewportSize({ width: 320, height: 560 });
  await first.selectOption('#provider', 'local');
  await first.selectOption('#local-language', 'en');
  await first.waitForFunction(async () => (await chrome.storage.local.get('processing')).processing?.language === 'en');
  await reloadPanel(first);
  assert.equal(await first.inputValue('#provider'), 'local');
  assert.equal(await first.inputValue('#local-language'), 'en');
  assert.ok(await first.isHidden('#key-status'));
  assert.ok(await first.isHidden('#meeting-fields'));
  assert.ok(await first.isHidden('#active-provider'));
  assert.ok(await first.isHidden('#helper-setup'));
  await first.click('#local-guide');
  await first.waitForSelector('#helper-setup:modal');
  const id = await first.evaluate(() => chrome.runtime.id);
  assert.equal(await first.innerText('#install-command'), 'npm run local:install -- ' + id);
  await first.keyboard.press('Escape');
  await first.waitForSelector('#helper-setup', { state: 'hidden' });
  await first.click('#translate-open');
  assert.ok(await first.isHidden('#local-guide'));
  assert.ok(await first.isVisible('#translate-provider'));
  await first.fill('#translate-input', 'ローカル');
  assert.equal(await first.evaluate(() => document.body.scrollWidth), 320);

  const second = await first.context().newPage();
  await second.goto(first.url());
  await second.waitForFunction(() => !document.body.inert);
  assert.equal(await second.inputValue('#provider'), 'local');
  await second.selectOption('#provider', 'openai');
  await second.waitForFunction(async () => (await chrome.storage.local.get('processing')).processing?.provider === 'openai');
  assert.equal(await first.inputValue('#provider'), 'local');
  assert.equal(await first.inputValue('#translate-input'), 'ローカル');
  await second.click('#help');
  await second.click('#forget');
  await second.click('#confirm-forget');
  await first.waitForFunction(() => !document.getElementById('translate-input').value);
  assert.ok(await second.evaluate(async () => !('processing' in await chrome.storage.local.get('processing'))));
  assert.deepEqual(await first.evaluate(() => chrome.storage.sync.get(null)), {});
});

test('OpenAI binds Start to the original tab and preserves unsent text after failed setup', async t => {
  const page = await openPanel(t);
  await page.click('#settings');
  await page.fill('#key', fakeKey);
  await saveSettings(page);
  await page.click(meetingToggle);
  await page.fill('#notes', 'Review the schedule');
  await page.click('#translate-open');
  await page.fill('#translate-input', 'Unsent draft');
  const result = await page.evaluate(async () => {
    const get = id => document.getElementById(id);
    const tab = { id: 42, url: 'https://meet.google.com/abc-defg-hij', status: 'complete' };
    let selected, attempts = 0;
    chrome.tabs.query = async () => [selected];
    chrome.tabCapture.getMediaStreamId = async () => { attempts++; return ''; };
    const messages = [];
    for (const change of [{ id: 101 }, { url: 'https://meet.google.com/xyz-abcd-xyz' }, { url: undefined }, null]) {
      selected = tab;
      let started;
      await navigator.locks.request('kiku-credential', () => {
        started = get('start').onclick();
        selected = { ...tab, ...change };
        if (!change) get('stop').click();
      });
      await started;
      messages.push(get('alert').textContent);
    }
    return { attempts, messages };
  });
  assert.equal(result.attempts, 0);
  assert.match(result.messages[0], /selected tab changed/);
  assert.match(result.messages[1], /selected tab changed/);
  assert.match(result.messages[2], /toolbar/);
  assert.equal(result.messages[3], '');
  assert.equal(await page.inputValue('#translate-input'), 'Unsent draft');
  assert.equal(await page.inputValue('#notes'), 'Review the schedule');
});

test('a delayed settings refresh leaves unrelated startup errors visible', async t => {
  const page = await openPanel(t);
  await page.click('#settings');
  await page.fill('#key', fakeKey);
  await saveSettings(page);
  await page.evaluate(async () => {
    chrome.tabs.query = async () => [{ id: 5, url: 'https://example.com/', status: 'complete' }];
    await document.getElementById('start').onclick();
    const { profile } = await chrome.storage.local.get('profile');
    await chrome.storage.local.set({ profile: { ...profile, id: crypto.randomUUID(), showJapanese: true } });
  });
  await page.waitForSelector('#panel.show-japanese');
  assert.match(await page.innerText('#alert'), /Meet/);
  assert.ok(await page.isVisible('#alert'));
});

// Keep the panel, service worker, storage and interpreter real. The tab, audio
// graph and both OpenAI endpoints are entirely in memory for lifecycle tests.
async function simulateSession(page) {
  await page.evaluate(() => {
    const probe = window.probe = { hints: [], requests: [], room: 'abc-defg-hij' };
    chrome.tabs.query = async () => [{ id: 42, status: 'complete', url: 'https://meet.google.com/' + probe.room }];
    chrome.tabCapture.getMediaStreamId = async () => 'offline';
    chrome.scripting.executeScript = async () => [];
    navigator.mediaDevices.getUserMedia = async () => {
      const track = probe.track = {
        addEventListener() {}, removeEventListener() {}, readyState: 'live',
        stop() { this.readyState = 'ended'; },
      };
      return { getTracks: () => [track], getAudioTracks: () => [track] };
    };
    window.AudioContext = class {
      state = 'running';
      currentTime = 0;
      createMediaStreamSource() { return { context: this, connect() {}, disconnect() {} }; }
      createAnalyser() { return { getFloatTimeDomainData() {} }; }
      async close() {}
    };
    window.RTCPeerConnection = class {
      addTrack() {}
      createDataChannel() { return probe.channel = { close() {}, send() {} }; }
      async createOffer() { return { sdp: 'offline' }; }
      async setLocalDescription() {}
      async setRemoteDescription() { probe.channel.onopen(); }
      close() {}
    };
    window.fetch = async (url, { body }) => {
      if (url.endsWith('/client_secrets')) {
        const { session } = JSON.parse(body);
        probe.hints.push(session.audio.input.transcription.keywords ?? []);
        return Response.json({ session, value: 'offline-test' });
      }
      if (url.endsWith('/calls')) return new Response('offline');
      const input = JSON.parse(JSON.parse(body).input);
      probe.requests.push(input);
      const result = { translation: 'Hello', sourceLanguage: 'ja', addressed: false, reason: '', reply: null };
      const content = [{ type: 'output_text', text: JSON.stringify(result) }];
      return Response.json({ status: 'completed', output: [{ type: 'message', content }] });
    };
    probe.send = (id, type, fields) => probe.channel.onmessage({
      data: JSON.stringify({ item_id: String(id), type, ...fields }),
    });
    probe.complete = id => {
      probe.send(id, 'input_audio_buffer.committed');
      probe.send(id, 'conversation.item.input_audio_transcription.completed', { transcript: 'こんにちは。' });
    };
  });
}

test('a stalled first transcript releases the track and requires another Start', async t => {
  const page = await openPanel(t);
  await page.click('#settings');
  await page.fill('#key', fakeKey);
  await saveSettings(page);
  await page.clock.install();
  await simulateSession(page);
  await page.click('#start');
  await page.waitForSelector('#status[data-state=live]');
  await page.evaluate(() => {
    window.probe.send(1, 'input_audio_buffer.committed');
    window.probe.complete(2);
  });
  await page.clock.fastForward(21_000);
  assert.equal(await page.getAttribute('#status', 'data-state'), 'ended');
  assert.match(await page.innerText('#endMessage'), /stalled.*again/);
  assert.equal(await page.evaluate(() => window.probe.track.readyState), 'ended');
  await page.evaluate(() => window.probe.complete(1));
  await page.clock.fastForward(60_000);
  assert.equal(await page.locator('#turns article').count(), 0);
  assert.equal(await page.evaluate(() => window.probe.hints.length), 1);
  await page.click('#back');
  await page.click('#start');
  await page.waitForSelector('#status[data-state=live]');
  assert.equal(await page.evaluate(() => window.probe.hints.length), 2);
  await page.click('#stop');
});

test('a completed startup consumes overrides once and permits explicit reuse after Stop', async t => {
  const page = await openPanel(t);
  await page.click('#settings');
  await page.fill('#profile-name', 'Default');
  await page.fill('#key', fakeKey);
  await saveSettings(page);
  await page.click(meetingToggle);
  await page.fill('#aliases', 'Mina');
  await page.fill('#notes', 'Review ABC-123');
  await simulateSession(page);
  for (const reuse of [true, false]) {
    await page.click('#start');
    await page.waitForSelector('#status[data-state=live]');
    await page.evaluate(() => window.probe.complete(1));
    await page.waitForSelector('#turns .translation:not(.pending)');
    await page.click('#context');
    assert.equal(await page.innerText('#what'), 'Review ABC-123');
    await page.click('#details .close');
    await page.click('#stop');
    await page.click(reuse ? '#reuse-details' : '#back');
    assert.equal(await page.inputValue('#aliases'), reuse ? 'Mina' : 'Default');
    assert.equal(await page.inputValue('#notes'), reuse ? 'Review ABC-123' : '');
  }
  await page.waitForFunction(async () => {
    const { id } = await chrome.windows.getCurrent();
    const { loadDraft } = await import('./lib/session.js');
    const draft = await loadDraft('draft:' + id);
    return draft.epoch && !draft.context && !draft.aliases;
  });
  assert.equal(await page.evaluate(async () => {
    const { id } = await chrome.windows.getCurrent();
    const { storeDraft } = await import('./lib/session.js');
    return storeDraft('draft:' + id, { context: 'Delayed note' }, undefined);
  }), false);
  await reloadPanel(page);
  assert.equal(await page.inputValue('#notes'), '');
  await simulateSession(page);
  await page.evaluate(() => { window.probe.room = 'xyz-abcd-xyz'; });
  await page.click('#start');
  await page.waitForSelector('#status[data-state=live]');
  await page.evaluate(() => window.probe.complete(1));
  await page.waitForSelector('#turns .translation:not(.pending)');
  const [hints, request] = await page.evaluate(() => [window.probe.hints[0], window.probe.requests[0]]);
  assert.deepEqual(hints, ['Default']);
  assert.deepEqual(request.names, ['Default']);
  assert.equal(request.context, '');
  await page.click('#stop');
  assert.ok(await page.isHidden('#reuse-details'));
});

test('storage protection failure exposes only an accessible retry', async t => {
  const page = await openPanel(t);
  await page.addInitScript(() => {
    if (sessionStorage.retrying) return;
    sessionStorage.retrying = 'yes';
    chrome.storage.local.setAccessLevel = async () => { throw new Error('synthetic failure'); };
  });
  await page.reload();
  await page.waitForSelector('#storage-failure [role=alert]');
  assert.ok(await page.isHidden('#panel'));
  assert.ok(await page.evaluate(() => document.getElementById('panel').inert && !document.body.inert));
  assert.equal(await page.evaluate(() => document.activeElement.id), 'retry-storage');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !!document.getElementById('start').onclick);
  assert.ok(await page.isVisible('#start'));
});

test('the live announcement log receives final captions once and Stop removes partial originals', async t => {
  const page = await openPanel(t);
  await page.click('#settings');
  await page.fill('#key', fakeKey);
  await page.check('#show-japanese');
  await saveSettings(page);
  await simulateSession(page);
  await page.click('#start');
  await page.waitForSelector('#status[data-state=live]');
  await page.evaluate(() => {
    const { send } = window.probe;
    send(1, 'input_audio_buffer.committed');
    send(1, 'conversation.item.input_audio_transcription.delta', { delta: '途中' });
  });
  await page.waitForSelector('#turns .original');
  assert.equal(await page.locator('#announcements p').count(), 0);
  await page.evaluate(() => window.probe.complete(1));
  await page.waitForSelector('#announcements p', { state: 'attached' });
  await page.evaluate(() => {
    window.probe.send(2, 'input_audio_buffer.committed');
    window.probe.send(2, 'conversation.item.input_audio_transcription.delta', { delta: '未完' });
  });
  await page.waitForSelector('#turns article:nth-child(2)');
  await page.click('#stop');
  assert.deepEqual(await page.locator('#announcements p').allTextContents(), ['Hello']);
  assert.deepEqual(await page.locator('#turns .original').allTextContents(), ['こんにちは。']);
  await page.click('#back');
  assert.equal(await page.textContent('#announcements'), '');
});

test('Meeting can disable previews without losing final captions or changing Video settings', async t => {
  const page = await openPanel(t);
  await page.click('#settings');
  assert.ok(await page.isChecked('#previews'));
  await page.uncheck('#previews');
  await page.fill('#key', fakeKey);
  await saveSettings(page);
  await reloadPanel(page);
  await page.selectOption('#source', 'video');
  await page.click('#settings');
  assert.ok(await page.isHidden('#preview-settings'));
  await saveSettings(page);
  await page.selectOption('#source', 'meet');
  await simulateSession(page);
  await page.click('#start');
  await page.waitForSelector('#status[data-state=live]');
  await page.evaluate(() => {
    window.probe.send(1, 'input_audio_buffer.committed');
    window.probe.send(1, 'conversation.item.input_audio_transcription.delta', { delta: '途中' });
  });
  await page.click('#settings');
  assert.ok(!await page.isChecked('#previews'));
  await page.click('#settings-dialog .close');
  await page.evaluate(() => window.probe.complete(1));
  await page.waitForSelector('#turns .translation:not(.pending)');
  assert.deepEqual(await page.evaluate(() => window.probe.requests.map(r => r.text)), ['こんにちは。']);
  await page.click('#stop');
});

test('long sessions bound mounted cards and preserve earlier captions while new speech arrives', async t => {
  const page = await openPanel(t);
  await page.setViewportSize({ width: 345, height: 720 });
  await page.click('#settings');
  await page.fill('#key', fakeKey);
  await page.check('#show-japanese');
  await saveSettings(page);
  await simulateSession(page);
  await page.click('#start');
  await page.waitForSelector('#status[data-state=live]');
  async function send(first, count) {
    for (let start = first; start < first + count; start += 8) {
      await page.evaluate(([start, end]) => {
        const { send } = window.probe;
        for (let id = start; id < end; id++) {
          send(id, 'input_audio_buffer.committed');
          send(id, 'conversation.item.input_audio_transcription.completed', { transcript: 'Turn ' + id + '.' });
        }
      }, [start, Math.min(start + 8, first + count)]);
      await page.waitForFunction(() => !document.querySelector('#turns .pending'));
    }
  }
  await send(1, 160);
  const cards = page.locator('#turns article');
  assert.equal(await cards.count(), 150);
  assert.equal(await cards.last().locator('.original').textContent(), 'Turn 160.');
  await page.click('#earlier');
  assert.equal(await cards.first().locator('.original').textContent(), 'Turn 1.');
  await send(161, 3);
  assert.equal(await cards.first().locator('.original').textContent(), 'Turn 1.');
  assert.ok(await page.isVisible('#newer'));
  await page.click('#latest');
  assert.equal(await cards.last().locator('.original').textContent(), 'Turn 163.');
  assert.equal(await cards.count(), 150);
  await page.click('#stop');
  await page.click('#earlier');
  assert.equal(await cards.first().locator('.original').textContent(), 'Turn 1.');
  assert.equal(await page.locator('#turns button:visible').count(), 0);
  await page.click('#newer');
  assert.equal(await cards.last().locator('.original').textContent(), 'Turn 163.');
  await page.click('#back');
  assert.equal(await cards.count(), 0);
});
