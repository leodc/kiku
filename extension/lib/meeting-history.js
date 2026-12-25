import { historySummary, meetingWriter, deleteMeeting, clearMeetings, wasDeleted } from './history.js';

const byId = id => document.getElementById(id);
const date = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' });

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function direction({ turns, target }) {
  const languages = new Set(turns.map(turn => turn.sourceLanguage).filter(Boolean));
  const to = target.toUpperCase();
  if (!languages.size) return 'To ' + to;
  const from = languages.size > 1 || languages.has('mul') ? 'Mixed' : [...languages][0].toUpperCase();
  return from + ' → ' + to;
}

export function meetingHistory({ settings, appendLine, toast, speakerBadge }) {
  const dialog = byId('history');
  const search = byId('history-search');
  const list = byId('history-list');
  const turns = byId('history-turns');
  const confirm = byId('history-confirm');
  const error = byId('history-error');
  let records = [];
  let pending = 0;
  let active;
  let recording;
  let revision = 0;

  function fail() {
    error.hidden = false;
    error.textContent = 'Kiku couldn’t access meeting history. Try again.';
  }

  function showList() {
    active = undefined;
    turns.replaceChildren();
    byId('history-back').hidden = byId('history-detail').hidden = true;
    byId('history-home').hidden = false;
    const note = byId('history-note');
    note.textContent = settings.saveHistory ?
      'On · Encrypted in this profile. Up to 20 meetings for 30 days.' :
      'Saving is off. Turn it on in Settings before your next Meet call.';
    if (pending) {
      note.textContent += ' ' + (pending === 1 ? '1 saved meeting has' : pending + ' saved meetings have') +
        ' a future date. Check your device clock and reopen History to see ' + (pending === 1 ? 'it.' : 'them.');
    }
    byId('history-clear').hidden = !records.length && !pending;
    search.hidden = !records.length;
    byId('history-title').textContent = 'Meeting history';
    const query = search.value.trim().toLowerCase();
    list.replaceChildren();
    for (const meeting of records) {
      const match = meeting.title?.toLowerCase().includes(query) ? meeting.turns[0] : meeting.turns.find(turn =>
        [turn.translation, turn.text, turn.reading, ...Object.values(turn.reply ?? {})]
          .some(text => text.toLowerCase().includes(query)));
      if (!match) continue;
      const item = element('button', '', 'history-item');
      const count = meeting.turns.length;
      const info = element('span', '', 'row');
      info.append(element('time', date.format(meeting.startedAt)),
        element('span', direction(meeting), 'history-pair'));
      const preview = element('span', match.translation, 'history-preview');
      preview.lang = meeting.target;
      item.append(info);
      if (meeting.title) {
        const name = element('span', meeting.title, 'history-name');
        name.dir = 'auto';
        item.append(name);
      }
      item.append(preview, element('small', count + (count === 1 ? ' message' : ' messages')));
      item.onclick = () => showMeeting(meeting);
      list.append(item);
    }
    if (!list.childElementCount && (query || !pending)) {
      list.append(element('p', query ? 'No matching meetings.' : 'No saved meetings yet.', 'history-empty'));
    }
    dialog.scrollTop = 0;
  }

  function showMeeting(meeting) {
    active = meeting;
    byId('history-home').hidden = true;
    byId('history-back').hidden = byId('history-detail').hidden = false;
    byId('history-title').textContent = meeting.title || 'Google Meet';
    byId('history-date').textContent = date.format(meeting.startedAt);
    turns.replaceChildren();
    if (meeting.truncated) turns.append(element('p', 'Only the most recent messages fit in this record.', 'hint'));
    for (const turn of meeting.turns) {
      const row = element('article');
      const meta = element('div', '', 'meta');
      meta.append(element('time', turn.time));
      if (turn.speaker) meta.append(speakerBadge(turn.speaker));
      const language = turn.sourceLanguage;
      if (language) meta.append(element('span', language === 'mul' ? 'MIX' : language.toUpperCase(), 'source-language'));
      if (turn.addressed) meta.append(element('span', 'For you?', 'tag'));
      row.append(meta);
      for (const [text, lang, style] of [
        [settings.showJapanese && turn.text !== turn.translation && turn.text, language || '', 'original'],
        [settings.showRomaji && turn.reading, 'ja-Latn', 'reading'],
        [turn.translation, meeting.target, 'translation'],
      ]) {
        if (!text) continue;
        const line = element('p', text, style);
        line.lang = lang;
        if (style === 'original') line.dir = 'auto';
        row.append(line);
      }
      if (turn.reply) {
        const details = element('details');
        details.append(element('summary', 'Suggested reply'));
        const fields = [turn.reply.en ? 'en' : 'es', 'romaji'];
        if (!settings.romajiOnly) fields.push('ja');
        for (const field of fields) {
          appendLine(details, field, turn.reply[field]);
        }
        row.append(details);
      }
      turns.append(row);
    }
    dialog.scrollTop = 0;
    byId('history-back').focus();
  }

  function clearView() {
    revision++;
    confirm.close();
    records = [];
    pending = 0;
    active = undefined;
    search.value = '';
    list.replaceChildren();
    turns.replaceChildren();
    byId('history-title').textContent = 'Meeting history';
    byId('history-date').textContent = '';
    byId('history-detail').hidden = byId('history-back').hidden = true;
    byId('history-home').hidden = byId('history-clear').hidden = true;
    error.hidden = true;
  }

  function reset() {
    recording = undefined;
    clearView();
    dialog.close();
  }

  async function refresh() {
    const request = ++revision;
    error.hidden = true;
    try {
      const result = await historySummary();
      if (!dialog.open || request !== revision) return;
      records = result.records;
      pending = result.pending;
      showList();
    } catch {
      if (dialog.open && request === revision) fail();
    }
  }

  function askDelete() {
    byId('confirm-title').textContent = active ? 'Delete this meeting?' :
      pending ? 'Clear all history, including meetings with future dates?' : 'Clear all meeting history?';
    confirm.showModal();
  }

  function mount() {
    byId('history-open').hidden = false;
    byId('history-open').onclick = () => {
      clearView();
      dialog.showModal();
      refresh();
    };
    dialog.onclose = () => {
      if (!dialog.open) clearView();
    };
    byId('history-settings').onclick = () => {
      dialog.close();
      settings.open();
      byId('save-history').focus();
    };
    byId('history-back').onclick = showList;
    search.oninput = showList;
    byId('history-clear').onclick = byId('history-delete').onclick = askDelete;
    byId('confirm-delete').onclick = async () => {
      if (!dialog.open || !confirm.open) return;
      const id = active?.id;
      clearView();
      const request = revision;
      try {
        if (id) await deleteMeeting(id);
        else await clearMeetings();
        if (dialog.open && request === revision) await refresh();
      } catch {
        if (dialog.open && request === revision) fail();
      }
    };
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'session' && changes.historyBarrier && recording && wasDeleted(recording, changes.historyBarrier.newValue)) {
        recording = undefined;
      }
      if (area !== 'local') return;
      if (recording && changes.profile) {
        const profile = changes.profile.newValue;
        if (!profile?.saveHistory || profile.historyConsent !== recording.historyConsent) recording = undefined;
      }
      // Deleting a meeting in another window must also stop further saves here.
      if (recording && changes['meeting:' + recording.id]?.oldValue &&
          !changes['meeting:' + recording.id].newValue) recording = undefined;
      if (dialog.open && Object.keys(changes).some(key => key.startsWith('meeting:') && !changes[key].newValue)) {
        clearView();
        refresh();
      }
    });
    historySummary().catch(() => toast('Couldn’t check saved meetings.'));
  }

  function begin(source, target) {
    recording = settings.saveHistory && source === 'meet'
      ? meetingWriter(target, () => toast('Couldn’t save meeting history.'), settings.historyConsent)
      : undefined;
  }

  return {
    mount, begin, reset,
    setTitle(value) { recording?.setTitle(value); },
    track(turn) { recording?.track(turn); },
    end() { recording = undefined; },
    clear() { reset(); return clearMeetings(); },
  };
}
