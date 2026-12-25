import { protectStorage, loadDraft, resetId, withProfile } from './lib/session.js';
import { containsSecret, redactSecrets } from './lib/secrets.js';
import { interpret, interpretPreview, recoverReading } from './lib/interpret.js';
import { meetingTitle } from './lib/history.js';
import { observeMeetSpeakers } from './lib/meet-speakers.js';
import { meetingHistory } from './lib/meeting-history.js';
import { textTranslator } from './lib/translator.js';
import { settingsMenu } from './lib/settings.js';
import { captureTab, inspectCaptureTab } from './lib/capture.js';
import { startTranscription } from './lib/transcription.js';
import { conversation } from './lib/conversation.js';
import { prepare, replyLanguages } from './lib/local-engine.js';

const byId = id => document.getElementById(id);
const feed = byId('feed');
const earlier = byId('earlier');
const newer = byId('newer');
const pageSize = 150;
const status = byId('status');
const notes = byId('notes');
const aliases = byId('aliases');
const provider = byId('provider');
const spoken = byId('local-language');
let local = false;
let target = 'es';
let source = 'meet';
let meetingDraft = {};
let videoTarget;
const meetingPrivacy = byId('privacy').textContent;
let draftKey;
let current;
let toastTimer;
let followedScrollTop = 0;
let guideRevision = 0;

const settings = settingsMenu({
  isVideo: () => source === 'video',
  isListening: () => Boolean(current && !current.controller.signal.aborted),
  onReset: clearPanel,
  onKeyChanged: () => {
    if (local) return;
    translator.keyChanged();
    finish('Kiku stopped listening because the OpenAI API key changed.');
  },
  onChange: profile => {
    const follow = nearBottom();
    const panel = byId('panel');
    panel.classList.toggle('romaji-only', profile.romajiOnly);
    updateOriginalVisibility();
    panel.classList.toggle('show-romaji', profile.showRomaji);
    current?.chat?.refreshPreviews?.();
    showAliases();
    if (!profile.saveHistory) archive.end();
    byId('history-notice').hidden = local || source !== 'meet' || !profile.saveHistory;
    if (follow) scrollDown();
  },
});

const archive = meetingHistory({ settings, appendLine, toast, speakerBadge });
const translator = textTranslator({
  settings, appendLine, isLocal: () => local, allowLocal,
  localDirection: () => replyLanguages(spoken.value, target),
});

// Request the optional permission directly from Start or a typed submission.
async function allowLocal() {
  const granted = await chrome.permissions.request({ permissions: ['nativeMessaging'] }).catch(() => false);
  if (!granted) throw new Error('Local processing needs permission to communicate with the Mac helper. Nothing was sent.');
  if (typeof chrome.runtime.connectNative !== 'function') {
    throw new Error('Chrome hasn’t enabled the Mac helper in this panel. Close and reopen Kiku, then try again.');
  }
}

// Store the default for future panels. Another window never reroutes this one.
function saveProcessing() {
  const processing = { provider: provider.value, language: spoken.value };
  const generation = settings.generation;
  withProfile(async () => {
    if (generation === await resetId()) await chrome.storage.local.set({ processing });
  }).catch(() => toast('Couldn’t save the processing choice. Check it next time you open Kiku.'));
}

function updateOriginalVisibility() {
  // When both languages match, the partial transcript is the caption.
  const visible = local ? spoken.value === target || byId('local-original').checked : settings.showJapanese;
  byId('panel').classList.toggle('show-japanese', visible);
}

function setProvider(value) {
  local = value !== 'openai';
  provider.value = local ? 'local' : 'openai';
  translator.reset();
  byId('panel').classList.toggle('local', local);
  updateOriginalVisibility();
  byId('active-provider').textContent = local ? 'Local' : 'OpenAI';
  byId('settings').hidden = byId('key-status').hidden = byId('auto-detect').hidden = local;
  byId('local-guide').hidden = byId('spoken-choice').hidden = !local;
  changeSource();
}

function toast(text) {
  const box = byId('toast');
  box.textContent = text;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, 1900);
}

function saveDraft() {
  if (local) return;
  byId('count').textContent = notes.value.length;
  if (source === 'video') {
    videoTarget = target;
    return;
  }
  meetingDraft.context = notes.value;
  meetingDraft.target = target;
  persistDraft(meetingDraft.epoch);
}

function persistDraft(expectedEpoch, consumed = false) {
  if (!draftKey) return;
  const failed = () => toast(consumed ?
    'Couldn’t clear the previous draft. Check Meeting details when you reopen Kiku.' :
    'Kiku couldn’t save the draft for this session.');
  chrome.runtime.sendMessage({
    type: 'storeDraft', id: draftKey, draft: meetingDraft, expectedEpoch, generation: settings.generation,
  }).then(saved => { if (!saved) failed(); }, failed);
}

function consumeDraft(session) {
  const { epoch, aliases: override } = meetingDraft;
  session.override = override;
  meetingDraft = { target, epoch: crypto.randomUUID() };
  notes.value = '';
  byId('count').textContent = '0';
  byId('meeting-fields').open = false;
  showAliases();
  persistDraft(epoch, true);
}

// Indicate what will be shared even when the details are folded.
function showMeetingSummary() {
  const names = aliases.value.trim();
  const context = notes.value.trim();
  byId('meeting-summary').textContent = names && context ? 'Names & notes' :
    names ? 'Names' : context ? 'Notes' : 'Optional';
}

function showAliases() {
  const override = meetingDraft.aliases;
  aliases.value = local || source === 'video' ? '' : override ?? settings.aliases;
  byId('use-profile').hidden = override === undefined || !settings.aliases;
  showMeetingSummary();
}

function guardMeetingInput(field) {
  if (!containsSecret(field.value)) return;
  field.value = redactSecrets(field.value);
  alertUser('Kiku removed a possible API key. Enter keys only in Settings.');
}

function saveAliases() {
  if (local || source !== 'meet') return;
  guardMeetingInput(aliases);
  if (aliases.value === settings.aliases) delete meetingDraft.aliases;
  else meetingDraft.aliases = aliases.value;
  showAliases();
  saveDraft();
}

async function refreshVideoGuide() {
  if (current || source !== 'video') return;
  const revision = ++guideRevision;
  const { error, needsAccess } = await inspectCaptureTab('video');
  if (current || source !== 'video' || revision !== guideRevision) return;

  const guide = byId('video-guide');
  guide.classList.toggle('ready', !error);
  guide.querySelector('use').setAttribute('href', needsAccess ? '#i-lock' : error ? '#i-play' : '#i-check');
  guide.querySelector('h2').textContent = needsAccess ? 'Allow access to this tab' :
    error ? 'Check the video tab' : 'Video tab ready';
  guide.querySelector('p').textContent = error || '';
  byId('start').disabled = Boolean(error);
}

function changeSource() {
  if (current) return;
  source = byId('source').value;
  const video = source === 'video';
  byId('panel').classList.toggle('video', video);
  byId('meeting-title').hidden = video;
  byId('meeting-fields').open = false;
  byId('history-open').hidden = byId('meeting-fields').hidden = video || local;
  byId('video-guide').hidden = byId('video-title').hidden = !video;
  byId('start').disabled = video;
  refreshVideoGuide();
  byId('history-notice').hidden = video || local || !settings.saveHistory;
  alertUser('');
  notes.value = video || local ? '' : meetingDraft.context || '';
  showAliases();
  byId('count').textContent = notes.value.length;
  if (!local) setTarget(video ? videoTarget ?? target : meetingDraft.target ?? 'es');
  byId('source-picker').querySelector('use').setAttribute('href', video ? '#i-play' : '#i-camera');
  byId('start').querySelector('span').textContent = video ? 'Start translating' : 'Start listening';
  byId('privacy').textContent = local ?
    'Get consent first. Kiku translates on this Mac and clears captions when you stop.' : video ?
    'Only share permitted audio and transcripts with OpenAI. API charges apply. Video captions aren’t saved.' :
    meetingPrivacy;
}

function setTarget(lang) {
  target = lang;
  for (const id of ['es', 'en']) byId(id).setAttribute('aria-pressed', id === lang);
  if (local) translator.refresh();
}

function showDetails() {
  if (local || source !== 'meet' || !current) return;
  const data = current.options;
  byId('who').textContent = data.aliases || 'No aliases';
  byId('what').textContent = data.context || 'No notes';
  byId('details').showModal();
}

function alertUser(message) {
  const alert = byId('alert');
  alert.textContent = message || '';
  alert.hidden = !message;
  if (message) alert.scrollIntoView({ block: 'center' });
}

function elapsed(start) {
  const seconds = Math.floor((performance.now() - start) / 1000);
  return [Math.floor(seconds / 60), seconds % 60].map(v => String(v).padStart(2, '0')).join(':');
}

function nearBottom() {
  if (!newer.hidden) return false;
  // A scroll event from following the last caption may arrive after the footer
  // grows again. Only a change in position can mean the reader scrolled away.
  return feed.scrollTop === followedScrollTop || feed.scrollHeight - feed.scrollTop - feed.clientHeight < 38;
}

function scrollDown() {
  feed.scrollTop = feed.scrollHeight;
  followedScrollTop = feed.scrollTop;
  byId('latest').hidden = true;
}

function showPartial(text) {
  const follow = nearBottom();
  byId('waiting').hidden = Boolean(text || byId('turns').childElementCount);
  byId('partial').hidden = byId('listening').hidden = !text;
  byId('partial').textContent = text;
  if (follow) scrollDown();
}

function speakerBadge(number) {
  const badge = document.createElement('span');
  badge.className = 'speaker-badge';
  badge.textContent = 'Speaker ' + number;
  // Space successive speakers around the color wheel, including on archive replay.
  badge.style.setProperty('--hue', (220 + (number - 1) * 137.508) % 360);
  return badge;
}

// Cloud sessions retain text for review until Back. Keep only a window of
// cards mounted and leave it in place when the reader scrolls into the past.
function showPage(offset, align) {
  const { items } = current;
  const boundary = align === 'top' ? current.offset + pageSize : current.offset - 1;
  for (const turn of items.slice(current.offset, current.offset + pageSize)) turn.element = null;
  current.offset = Math.max(0, Math.min(offset, items.length - pageSize));
  byId('turns').replaceChildren();
  for (const turn of items.slice(current.offset, current.offset + pageSize)) drawTurn(turn);
  earlier.hidden = !current.offset;
  newer.hidden = current.offset + pageSize >= items.length;
  feed.focus({ preventScroll: true });
  if (align === 'latest') return scrollDown();
  followedScrollTop = null;
  items[boundary]?.element?.scrollIntoView({ block: align === 'top' ? 'start' : 'end' });
  byId('latest').hidden = nearBottom();
}

function renderTurn(turn) {
  if (!turn.text) {
    if (!local && current.items.at(-1) === turn) current.items.pop();
    turn.element?.remove();
    newer.hidden = current.offset + pageSize >= current.items.length;
    showPartial('');
    return;
  }
  if (!local) archive.track(turn);
  // Keep the streaming feed navigable. Only a validated caption should be
  // announced, once, including when a reply or reading is added later.
  if (turn.translation && !turn.announced) {
    const log = byId('announcements');
    const entry = document.createElement('p');
    entry.lang = target;
    entry.textContent = turn.translation;
    log.append(entry);
    if (log.childElementCount > 5) log.firstElementChild.remove();
    turn.announced = true;
  }
  const follow = nearBottom();
  byId('waiting').hidden = true;
  if (!local && !turn.element) {
    const { items } = current;
    if (turn.position !== undefined) return; // Offscreen reply or late completion.
    turn.position = items.length;
    items.push(turn);
    if (items.length > current.offset + pageSize) {
      if (!follow) {
        newer.hidden = byId('latest').hidden = false;
        return;
      }
      const first = items[current.offset++];
      first.element.remove();
      first.element = null;
      earlier.hidden = false;
    }
  }
  drawTurn(turn);
  if (follow) scrollDown();
  else byId('latest').hidden = false;
}

function drawTurn(turn) {
  if (!turn.element) {
    const article = byId('turn').content.firstElementChild.cloneNode(true);
    article.querySelector('time').textContent = turn.time;
    if (!local) article.querySelector('button').onclick = () => current.chat.select(turn);
    turn.element = article;
    turn.shownSpeaker = undefined;
    if (turn === current.selection) article.classList.add('selected');
    byId('turns').append(article);
  }
  const article = turn.element;
  if (turn.speaker !== turn.shownSpeaker) {
    article.querySelector('.speaker-badge')?.remove();
    if (turn.speaker) article.querySelector('time').after(speakerBadge(turn.speaker));
    turn.shownSpeaker = turn.speaker;
  }
  const language = article.querySelector('.source-language');
  language.hidden = !turn.sourceLanguage;
  language.textContent = turn.sourceLanguage === 'mul' ? 'MIX' : turn.sourceLanguage?.toUpperCase() || '';
  const original = article.querySelector('.original');
  original.lang = turn.sourceLanguage || '';
  original.textContent = turn.text;
  article.querySelector('.reading').textContent = turn.reading || '';
  const tag = article.querySelector('.tag');
  tag.hidden = !turn.addressed;
  tag.title = turn.reason || '';
  const output = article.querySelector('.translation');
  const stopped = current.controller.signal.aborted;
  const caption = turn.translation || (!stopped && turn.preview);
  original.hidden = turn.text === caption;
  output.lang = caption ? target : 'en';
  output.textContent = [caption, turn.error].filter(Boolean).join('\n') ||
    (stopped ? 'Translation canceled' : 'Translating…');
  output.classList.toggle('pending', !caption && turn.pending);
  output.classList.toggle('streaming', !stopped && Boolean(turn.preview));
  output.classList.toggle('failed', Boolean(turn.error));
  const action = article.querySelector('button');
  if (local) {
    action.remove();
    const turns = byId('turns');
    if (turns.childElementCount > 200) turns.firstElementChild.remove();
    return;
  }
  action.classList.toggle('has-reply', Boolean(turn.reply));
  action.disabled = turn.pending;
  action.hidden = stopped ? !turn.reply : source === 'video' ? !turn.error : !turn.translation && turn.pending;
  action.querySelector('span').textContent = turn.reply ? 'View reply' :
    turn.pending ? 'Thinking…' : turn.error ? 'Retry' : 'Suggest';
  action.title = action.querySelector('span').textContent;
}

function appendLine(container, field, value, recovering = false) {
  const [label, lang] = {
    es: ['Spanish', 'es'], en: ['English', 'en'], romaji: ['Rōmaji', 'ja-Latn'], ja: ['Japanese', 'ja'],
  }[field];
  const line = byId('line').content.firstElementChild.cloneNode(true);
  line.dataset.field = field;
  line.querySelector('h3').textContent = label;
  if (field === 'romaji' && !value) {
    line.querySelector('p').textContent = recovering ? 'Checking pronunciation…' : 'Reading unavailable';
    line.querySelector('p').lang = 'en';
    line.querySelector('button').remove();
    container.append(line);
    return;
  }
  line.querySelector('p').textContent = value;
  line.querySelector('p').lang = lang;
  const button = line.querySelector('button');
  button.setAttribute('aria-label', 'Copy ' + label);
  button.title = 'Copy ' + label;
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(value);
      button.querySelector('use').setAttribute('href', '#i-check');
      setTimeout(() => button.querySelector('use').setAttribute('href', '#i-copy'), 1600);
    } catch {
      const range = document.createRange();
      range.selectNodeContents(line.querySelector('p'));
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      if (!line.closest('dialog')) toast('Select the text to copy it.');
    }
  };
  container.append(line);
}

function selectTurn(turn) {
  const follow = nearBottom();
  if (current) current.selection = turn;
  byId('turns').querySelector('.selected')?.classList.remove('selected');
  const suggestion = byId('suggestion');
  suggestion.hidden = !turn;
  byId('reply').replaceChildren();
  if (!turn) return;
  turn.element?.classList.add('selected');
  for (const field of [target, 'romaji', 'ja']) {
    appendLine(byId('reply'), field, turn.reply[field], turn.recovering);
  }
  suggestion.scrollTop = 0;
  if (follow) scrollDown();
}

function setState(state, label, stopLabel, icon) {
  status.dataset.state = state;
  status.textContent = label;
  byId('stop').hidden = !stopLabel;
  byId('stop').querySelector('span').textContent = stopLabel || '';
  byId('stop').querySelector('use').setAttribute('href', '#i-' + icon);
}

function release() {
  if (!current) return;
  archive.end();
  current.controller.abort();
  clearInterval(current.timer);
}

function reset(message, keepTypedText = false) {
  release();
  current = null;
  provider.disabled = false;
  if (!keepTypedText) translator.reset();
  byId('monitor').hidden = true;
  byId('quick-tools').hidden = false;
  byId('controls').hidden = byId('meeting').hidden = true;
  byId('tools').hidden = byId('setup').hidden = false;
  byId('turns').replaceChildren();
  earlier.hidden = newer.hidden = true;
  byId('announcements').replaceChildren();
  byId('feed-title').textContent = 'Conversation';
  byId('feed-title').removeAttribute('title');
  byId('origin').textContent = 'Tab audio only';
  byId('who').textContent = byId('what').textContent = '';
  selectTurn(null);
  showPartial('');
  byId('details').close();
  alertUser(message);
  refreshVideoGuide();
}

function finish(reason) {
  if (!current || current.controller.signal.aborted) return;
  if (!current.started) return reset(reason, true);
  if (local) return reset(reason);
  release();
  showPartial('');
  setState('ended', 'Listening stopped');
  byId('monitor').hidden = true;
  translator.reset();
  byId('quick-tools').hidden = true;
  byId('back').hidden = false;
  byId('reuse-details').hidden = source !== 'meet' ||
    (current.override === undefined && !current.options.context);
  byId('endMessage').hidden = !reason;
  byId('endMessage').textContent = reason || '';
  for (const action of byId('turns').querySelectorAll('button:not(.has-reply)')) action.hidden = true;
  for (const pending of feed.querySelectorAll('.pending, .streaming')) {
    pending.classList.remove('streaming');
    pending.classList.add('pending');
    pending.lang = 'en';
    pending.textContent = 'Translation canceled';
  }
  byId('waiting').querySelector('h2').textContent = 'Listening stopped';
  byId('waiting').querySelector('p').textContent = 'Kiku didn’t detect any speech.';
}

// A request receives a fresh credential after the session and key are checked.
// The live conversation and its archived turns never own the credential.
function authenticated(request) {
  return async input => {
    input.signal.throwIfAborted();
    const apiKey = await settings.getApiKey();
    input.signal.throwIfAborted();
    return request({ ...input, apiKey });
  };
}

async function startOpenAI(session, interrupt) {
  const { signal } = session.controller;
  // Bind Start to this tab before waiting for the shared credential lock.
  const selected = await inspectCaptureTab(source);
  signal.throwIfAborted();
  if (selected.error) throw new Error(selected.error);
  const video = source === 'video';
  const options = {
    source, target,
    get includeReading() { return settings.showRomaji; },
    get previews() { return settings.previews; },
  };
  let keywords = [];
  if (!video) {
    options.aliases = aliases.value.trim();
    options.context = notes.value.trim();
    options.names = options.aliases.split(/[,、，;]+/).map(v => v.trim()).filter(Boolean);
    const tickets = options.context.match(/\b[A-Z][A-Z0-9]{1,12}-\d+\b/g) || [];
    keywords = [...new Set([...options.names, ...tickets])];
  }
  const chat = conversation({
    options, signal, onChange: renderTurn, onSelect: selectTurn,
    translate: authenticated(interpret), preview: authenticated(interpretPreview), recover: authenticated(recoverReading),
  });
  Object.assign(session, { options, chat });
  archive.begin(source, target);
  const apiKey = await settings.getApiKey();
  if (signal.aborted) return;
  if (!video && (containsSecret(options.aliases, apiKey) || containsSecret(options.context, apiKey))) {
    throw new Error('Remove the API key from meeting notes and aliases before starting.');
  }
  const { stream, audioContext, meetTab } = await captureTab({
    source, expected: selected, signal, onEnd: interrupt, onLevel: level => { byId('level').value = level; },
    onMeetingTitle(value, room) {
      const heading = byId('feed-title');
      if (signal.aborted || heading.title) return;
      const title = meetingTitle(value, apiKey, room);
      if (!title) return;
      heading.textContent = heading.title = title;
      archive.setTitle(title);
    },
  });
  if (signal.aborted) return;
  await startTranscription({
    stream, audioContext, signal, source, apiKey, keywords,
    ...(video ? {
      onPartial: showPartial,
      onFinal: text => chat.add(text, elapsed(session.started ?? performance.now())),
    } : {
      getSpeaker: observeMeetSpeakers(meetTab, signal, number => {
        byId('origin').replaceChildren(number ? speakerBadge(number) : 'Google Meet audio');
      }),
      onItem: item => chat.update(item, elapsed(session.started ?? performance.now())),
      onPause: chat.closeTurn,
    }),
    onError: error => interrupt(error.message),
  });
}

// Local captions arrive translated. Never construct an OpenAI conversation,
// read a key, run a preview, or attach a history writer to this session.
async function startLocal(session, interrupt) {
  const { signal } = session.controller;
  const input = spoken.value;
  const [selected] = await Promise.all([inspectCaptureTab(source), allowLocal()]);
  signal.throwIfAborted();
  if (selected.error) throw new Error(selected.error);
  const attach = await prepare({
    input, target, signal, onError: interrupt,
    onPartial: showPartial,
    onFinal({ text, translation }) {
      showPartial('');
      renderTurn({ text, translation, sourceLanguage: input, time: elapsed(session.started ?? performance.now()) });
    },
  });
  const { stream, audioContext } = await captureTab({
    source, expected: selected, signal, onEnd: interrupt, onLevel: value => { byId('level').value = value; },
  });
  await attach(stream, audioContext);
}

async function start() {
  if (current) return;
  if (!local && !settings.configured) return settings.open(true);
  alertUser('');
  const video = source === 'video';
  const session = current = { controller: new AbortController(), items: [], offset: 0 };
  const { signal } = session.controller;
  provider.disabled = true;
  byId('tools').hidden = byId('setup').hidden = true;
  byId('controls').hidden = byId('meeting').hidden = false;
  byId('reuse-details').hidden = byId('back').hidden = byId('endMessage').hidden = byId('latest').hidden = true;
  byId('monitor').hidden = false;
  byId('level').value = 0;
  byId('pair').textContent = (local ? spoken.value.toUpperCase() : 'Auto') + ' → ' + target.toUpperCase();
  byId('context').hidden = local || video;
  byId('local-display').hidden = !local || spoken.value === target;
  byId('partial').lang = local ? spoken.value : '';
  updateOriginalVisibility();
  byId('feed-title').removeAttribute('title');
  byId('feed-title').textContent = video ? 'Live captions' : 'Conversation';
  byId('origin').textContent = video ? 'Tab audio' : 'Google Meet audio';
  byId('waiting').querySelector('h2').textContent = video ? 'Connecting to video' : 'Connecting to Meet';
  byId('waiting').querySelector('p').textContent = 'Starting live transcription…';

  setState('connecting', 'Connecting', 'Cancel', 'close');
  const interrupt = reason => { if (!signal.aborted) finish(reason); };
  try {
    if (local) await startLocal(session, interrupt);
    else await startOpenAI(session, interrupt);
    if (signal.aborted) return;
    session.started = performance.now();
    if (!local && !video) consumeDraft(session);
    setState('live', '00:00', local ? 'Stop & clear' : 'Stop', 'stop');
    session.timer = setInterval(() => { status.textContent = elapsed(session.started); }, 1000);
    byId('waiting').querySelector('h2').textContent = 'Waiting for audio';
    byId('waiting').querySelector('p').textContent = video ?
      'Play the video with sound on. Protected content may be silent.' :
      local ? 'Listening for speech on this Mac.' : 'Kiku will detect the language as people speak.';
  } catch (error) {
    interrupt(error.message);
  }
}

function clearPanel() {
  archive.reset();
  meetingDraft = {};
  videoTarget = undefined;
  byId('source').value = 'meet';
  reset();
  spoken.value = 'ja';
  byId('local-original').checked = true;
  setProvider('openai');
  byId('forget-confirm').close();
  byId('info').close();
  byId('helper-setup').close();
}

async function initialize() {
  try {
    await protectStorage();
  } catch {
    byId('panel').inert = byId('panel').hidden = true;
    byId('storage-failure').hidden = document.body.inert = false;
    byId('retry-storage').onclick = () => location.reload();
    byId('retry-storage').focus();
    return;
  }
  try {
    await settings.load();
  } catch {
    toast('Kiku couldn’t load your settings.');
  }
  archive.mount();
  byId('version').textContent = 'Kiku ' + chrome.runtime.getManifest().version;
  // A local reload only reads files already on disk. Store builds update via Chrome.
  chrome.management.getSelf().then(({ installType }) => {
    if (installType !== 'development') return;
    byId('local-update').hidden = false;
    byId('reload').onclick = () => chrome.runtime.reload();
  }).catch(() => {});
  byId('source').value = 'meet';
  try {
    const { id } = await chrome.windows.getCurrent();
    // A panel can stay open across tabs. A toolbar click grants access only in its own tab.
    const refreshInWindow = ({ windowId }) => {
      if (windowId === id) refreshVideoGuide();
    };
    chrome.action.onClicked.addListener(refreshInWindow);
    chrome.tabs.onActivated.addListener(refreshInWindow);
    chrome.tabs.onUpdated.addListener((_id, change, tab) => {
      if (tab.active && (change.status || change.url)) refreshInWindow(tab);
    });
    draftKey = 'draft:' + id;
    meetingDraft = await loadDraft(draftKey);
  } catch {
    toast('This draft will be lost when you close the panel.');
  }
  byId('source').onchange = changeSource;
  // Native selects and dialog buttons can match :focus-visible after a click.
  document.addEventListener('pointerdown', () => document.body.classList.add('pointer-focus'), true);
  document.addEventListener('keydown', () => document.body.classList.remove('pointer-focus'), true);
  byId('install-command').textContent = 'npm run local:install -- ' + chrome.runtime.id;
  byId('local-original').onchange = () => {
    const follow = nearBottom();
    updateOriginalVisibility();
    if (follow) scrollDown();
  };
  provider.onchange = () => {
    if (current) {
      provider.value = local ? 'local' : 'openai';
      return;
    }
    setProvider(provider.value);
    saveProcessing();
  };
  spoken.onchange = () => {
    translator.refresh();
    saveProcessing();
  };
  try {
    const { processing } = await chrome.storage.local.get('processing');
    spoken.value = processing?.language === 'en' ? 'en' : 'ja';
    setProvider(processing === undefined ? 'openai' : processing?.provider);
  } catch {
    setProvider('local');
    toast('Couldn’t load the processing choice. Kiku is set to Local.');
  }
  for (const lang of ['es', 'en']) byId(lang).onclick = () => { setTarget(lang); saveDraft(); };
  notes.oninput = () => {
    guardMeetingInput(notes);
    showMeetingSummary();
    saveDraft();
  };
  aliases.oninput = saveAliases;
  byId('use-profile').onclick = () => {
    delete meetingDraft.aliases;
    showAliases();
    saveDraft();
  };
  byId('help').onclick = () => byId('info').showModal();
  byId('local-guide').onclick = () => byId('helper-setup').showModal();
  for (const close of document.querySelectorAll('dialog .close')) close.onclick = () => close.closest('dialog').close();
  byId('context').onclick = showDetails;
  const confirmation = byId('forget-confirm');
  byId('forget').onclick = () => confirmation.showModal();
  byId('confirm-forget').onclick = async () => {
    if (!confirmation.open) return;
    confirmation.close();
    byId('forget').disabled = true;
    try {
      await settings.forget(archive.clear);
    } catch {
      byId('info').close();
      return alertUser('Kiku couldn’t clear all your data. Please try again.');
    } finally {
      byId('forget').disabled = false;
    }
    toast('Kiku data cleared in all windows');
  };
  byId('start').onclick = start;
  byId('dismiss').onclick = () => current?.chat?.dismiss();
  byId('stop').onclick = () => finish();
  byId('back').onclick = () => reset();
  byId('reuse-details').onclick = () => {
    if (!current?.started || !current.controller.signal.aborted || local || source !== 'meet') return;
    meetingDraft.aliases = current.override;
    notes.value = current.options.context;
    showAliases();
    saveDraft();
    reset();
    byId('meeting-fields').open = true;
    notes.focus();
  };
  earlier.onclick = () => showPage(current.offset - pageSize, 'bottom');
  newer.onclick = () => showPage(current.offset + pageSize, 'top');
  byId('latest').onclick = () => {
    if (!newer.hidden) showPage(current.items.length, 'latest');
    else scrollDown();
  };
  feed.onscroll = () => {
    const follow = nearBottom();
    followedScrollTop = follow ? feed.scrollTop : null;
    byId('latest').hidden = follow;
  };
  // Keep following new captions as the translator grows, unless the reader scrolled up.
  function followLatest() {
    if (current && nearBottom()) scrollDown();
  }
  window.addEventListener('resize', followLatest);
  new ResizeObserver(followLatest).observe(byId('quick-tools'));
  window.addEventListener('pagehide', release);
  document.body.inert = false;
}

initialize();
