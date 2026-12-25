import { captureTab, inspectCaptureTab } from './lib/capture.js';
import { prepare, translate } from './lib/local-engine.js';

const byId = id => document.getElementById(id);
const feed = byId('feed');
const turns = byId('turns');
const partial = byId('partial');
const text = byId('text');
const from = byId('from');
const to = byId('to');
let source = 'meet';
let listening, typing;

function show(view, error = '') {
  for (const id of ['setup', 'live', 'manual']) byId(id).hidden = id !== view;
  const alert = byId('alert');
  alert.hidden = !error;
  alert.textContent = error;
  if (error) alert.scrollIntoView({ block: 'nearest' });
}

function stop(error) {
  listening?.abort();
  listening = undefined;
  turns.replaceChildren();
  partial.textContent = '';
  byId('level').value = 0;
  show('setup', error);
}

function scrollDown() {
  feed.scrollTop = feed.scrollHeight;
  byId('latest').hidden = true;
}

function atBottom() {
  return feed.scrollHeight - feed.scrollTop - feed.clientHeight < 40;
}

function update(transcript, translation, input, target) {
  const follow = atBottom();
  byId('waiting').hidden = true;
  partial.textContent = translation ? '' : transcript;
  if (translation) {
    const article = document.createElement('article');
    if (transcript !== translation) {
      const original = document.createElement('p');
      original.className = 'original';
      original.lang = input;
      original.textContent = transcript;
      article.append(original);
    }
    const line = document.createElement('p');
    line.lang = target;
    line.textContent = translation;
    article.append(line);
    turns.append(article);
    // Bound the in-memory transcript even when the panel stays open for hours.
    if (turns.childElementCount > 200) turns.firstElementChild.remove();
  }
  if (follow) scrollDown();
  else byId('latest').hidden = false;
}

async function start() {
  if (listening) return;
  listening = new AbortController();
  const { signal } = listening;
  const input = byId('input').value;
  const target = byId('target').value;
  byId('status').textContent = 'Preparing…';
  byId('stop').textContent = 'Cancel';
  byId('pair').textContent = (input + ' → ' + target).toUpperCase();
  byId('origin').textContent = source === 'meet' ? 'Google Meet audio' : 'Video tab audio';
  byId('waiting').hidden = false;
  byId('waiting').textContent = 'Checking the installed language models…';
  byId('original').parentElement.hidden = input === target;
  byId('latest').hidden = true;
  partial.lang = input;
  show('live');
  const interrupt = message => {
    if (!signal.aborted) stop(message.replace(/\bKiku\b(?! Local)/g, 'Kiku Local'));
  };
  try {
    const selected = await inspectCaptureTab(source);
    if (selected.error) return interrupt(selected.error);
    const attach = await prepare({
      input, target, signal, onError: interrupt,
      onPartial: value => update(value, '', input, target),
      onFinal: result => update(result.text, result.translation, input, target),
    });
    const { stream, audioContext } = await captureTab({
      source, signal, expected: selected, onEnd: interrupt, onLevel: value => { byId('level').value = value; },
    });
    await attach(stream, audioContext);
    if (signal.aborted) return;
    byId('status').textContent = 'Listening';
    byId('stop').textContent = 'Stop & clear';
    byId('waiting').textContent = 'Waiting for speech from the selected tab…';
  } catch (error) {
    interrupt(error.message);
  }
}

const meetingGuide = byId('guide').textContent;
for (const mode of ['meet', 'video']) {
  byId(mode).onclick = () => {
    source = mode;
    for (const id of ['meet', 'video']) byId(id).setAttribute('aria-pressed', id === source);
    byId('guide').textContent = mode === 'meet' ? meetingGuide :
      'On an HTTPS video page, click the Kiku icon marked “Mac” on the toolbar. Start listening, then play the video.';
    show('setup');
  };
}
byId('start').onclick = start;
byId('stop').onclick = () => stop();
byId('latest').onclick = scrollDown;
feed.onscroll = () => { byId('latest').hidden = atBottom(); };

function resetTranslation(clear = false) {
  typing?.abort();
  typing = undefined;
  if (clear) text.value = '';
  byId('result').textContent = '';
  byId('submit').textContent = 'Translate';
  byId('submit').disabled = !text.value.trim();
  show('manual');
}

byId('open-text').onclick = () => {
  from.value = byId('input').value;
  to.value = byId('target').value;
  if (to.value === from.value) to.value = 'es';
  resetTranslation(true);
  text.focus();
};
byId('back').onclick = () => {
  resetTranslation(true);
  show('setup');
  byId('open-text').focus();
};
byId('clear').onclick = () => { resetTranslation(true); text.focus(); };
byId('sample').onclick = () => {
  text.value = {
    ja: '本日の会議は十時から始まります。',
    es: 'La reunión de hoy empieza a las diez.',
    en: 'Today’s meeting starts at ten.',
  }[from.value];
  resetTranslation();
};
byId('swap').onclick = () => {
  [from.value, to.value] = [to.value, from.value];
  if (byId('result').textContent) text.value = byId('result').textContent;
  resetTranslation();
};
for (const field of [from, to]) {
  field.onchange = () => {
    if (from.value === to.value) {
      const other = field === from ? to : from;
      other.value = field.value === 'ja' ? 'es' : 'ja';
    }
    resetTranslation();
  };
}
text.oninput = () => resetTranslation();
byId('manual').onsubmit = async event => {
  event.preventDefault();
  if (typing || !text.value.trim()) return;
  typing = new AbortController();
  const { signal } = typing;
  show('manual');
  byId('submit').disabled = true;
  byId('submit').textContent = 'Translating…';
  try {
    const result = await translate({ input: from.value, target: to.value, text: text.value.trim(), signal });
    if (signal.aborted) return;
    byId('result').lang = to.value;
    byId('result').textContent = result;
  } catch (error) {
    if (!signal.aborted) show('manual', error.message);
  } finally {
    if (!signal.aborted) {
      typing = undefined;
      byId('submit').textContent = 'Translate';
      byId('submit').disabled = false;
    }
  }
};

// Native selects can match :focus-visible after a click.
document.addEventListener('pointerdown', () => document.body.classList.add('pointer-focus'), true);
document.addEventListener('keydown', () => document.body.classList.remove('pointer-focus'), true);
window.addEventListener('pagehide', () => {
  resetTranslation(true);
  stop();
});
document.body.inert = false;
