// Run a local-only manual check in a disposable Chrome for Testing profile.
// Only the fixture is simulated. The extension, audio capture and Mac helper are real.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { registerHost, unpackedId } from './local-mac.mjs';
import { clickToolbar } from '../tests/browser/helper.js';

const build = fileURLToPath(new URL('../artifacts/kiku-local/', import.meta.url));
const combined = process.argv.includes('--combined');
const extension = combined ? fileURLToPath(new URL('../extension', import.meta.url)) : join(build, 'extension');
if (!existsSync(join(build, 'kiku-host')) || !existsSync(join(extension, 'manifest.json'))) {
  throw new Error('Run npm run local:build first.');
}

const clips = [
  ['45208890', '本日の会議は十時から始まります。'],
  ['28555757', 'ご協力いただきありがとうございます。'],
];
const examples = clips.map(([id, transcript], index) => {
  const file = join(build, 'samples', id + '.mp3');
  if (!existsSync(file)) return '';
  return `<article>
    <h2>Sample ${index + 1}</h2>
    <p lang="ja">${transcript}</p>
    <audio controls preload="auto" src="data:audio/mpeg;base64,${readFileSync(file, 'base64')}"></audio>
  </article>`;
}).join('');
const name = combined ? 'Kiku' : 'Kiku Local';
const html = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; media-src data: blob:">
<title>${name} · Japanese audio test</title>
<style>
  body { margin: 0; font: 16px/1.55 system-ui; background: #fbf8f3; color: #16253a }
  main { max-width: 560px; padding: 6vh 6vw; margin: auto }
  header { color: #14664e; font-size: 14px; font-weight: 650 }
  h1 { font-size: clamp(28px, 4vw, 40px); line-height: 1.1; letter-spacing: -.05em; margin: 14px 0 }
  article { border-block-start: 1px solid #d5d7dc; padding: 20px 0 12px }
  article p { font-size: 18px; margin: 8px 0 15px }
  h2 { font-size: 14px; color: #ae361d; margin: 0 }
  audio { width: 100% }
  small { display: block; font-size: 13px; color: #546072; margin: 14px 0 }
</style>
<main>
<header>${name} &nbsp; / &nbsp; Offline demo</header>
<h1>Try Japanese captions</h1>
${combined ?
  '<p>Choose <b>Video</b> and <b>Processing → Local · Mac</b>. Click <b>Start translating</b> and allow the Mac helper when Chrome asks. OpenAI is unavailable in this offline test.</p>' :
  '<p>Choose <b>Video</b> and click <b>Start listening</b>.</p>'}
<p>When the timer starts or you see <b>Listening</b>, play a sample below. Click <b>Stop &amp; clear</b> to finish.</p>
${examples || '<p>Choose a non-confidential Japanese audio sample on this Mac.</p><input type="file" accept="audio/*"><audio controls></audio>'}
<small>${examples ? 'Audio from Mozilla Common Voice 25.0 Japanese (CC0). ' : ''}This test tab is served from memory. Close the window to end the demo.</small>
</main></html>`;

const temp = mkdtempSync(join(tmpdir(), 'kiku-demo-'));
let context;
try {
  const profile = dirname(dirname(registerHost(temp, 'install', combined ? unpackedId(extension) : undefined)));
  const url = 'https://kiku.test/';
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: false, chromiumSandbox: true, viewport: null,
    offline: true, serviceWorkers: 'block', ignoreDefaultArgs: ['--mute-audio'],
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension,
      '--enable-unsafe-extension-debugging'],
  });
  await context.route('**/*', route => route.request().url() === url ?
    route.fulfill({ contentType: 'text/html', body: html }) : route.abort());
  const [page] = context.pages();
  await page.goto(url);
  if (!examples) {
    await page.locator('input').evaluate(input => {
      const audio = document.querySelector('audio');
      input.onchange = () => {
        URL.revokeObjectURL(audio.src);
        if (input.files[0]) audio.src = URL.createObjectURL(input.files[0]);
      };
    });
  }
  await clickToolbar(context, url);
  await new Promise(resolve => page.once('close', resolve));
} finally {
  await context?.close();
  rmSync(temp, { recursive: true, force: true });
}
