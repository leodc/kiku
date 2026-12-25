import { interpret, interpretPreview, recoverReading } from './interpret.js';
import { joinSpeech } from './transcription.js';
import { speakerNumber } from './meet-speakers.js';

const endsSentence = /(?:[。！？!?]|(?<!\.)\.)[」』）”"')’»]*$/u;
const abbreviation = /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Sra|Srta|Dra|e\.g|i\.e)\.$/iu;
const previewInterval = 900;
const maxConcurrent = 3;
const maxWaiting = 12;
// Reserve half the queue for speech during bursts of optional work.
const maxExtraBacklog = maxWaiting / 2;

// Keep the transcript in speech order while translations run concurrently.
// A late completion must never replace a newer question or a manual selection.
export function conversation({
  options, signal, onChange, onSelect, translate = interpret, preview = interpretPreview, recover = recoverReading,
}) {
  const video = options.source === 'video';
  const history = [];
  const recovering = new Set();
  const queue = [];
  let active = 0;
  let activeExtras = 0;
  let sequence = 0;
  let selectedThrough = 0;
  let selected;
  let draft;

  function showReply(turn) {
    selected = turn;
    onSelect(turn);
  }

  async function restoreReading(turn) {
    const { reply } = turn;
    let reading;
    try {
      reading = await recover({
        apiKey: options.apiKey, ja: reply.ja, meaning: reply[options.target ?? 'es'], signal,
      });
    } catch {
      // The caption and Japanese answer are still usable if this optional request fails.
    }
    finishReading(turn, reading);
  }

  function finishReading(turn, reading) {
    recovering.delete(turn);
    if (signal.aborted) return;
    turn.recovering = false;
    if (reading) {
      turn.reply.romaji = reading;
      onChange(turn);
    }
    if (selected === turn) onSelect(turn);
  }

  function showPreview(turn, text, complete) {
    if (!text || text === turn.preview) return;
    // Keep the last readable line while a rephrased translation starts streaming.
    if (turn.preview && !complete && !text.startsWith(turn.preview)) return;
    turn.preview = text;
    onChange(turn);
  }

  async function run({ turn, order, force, includeReading }) {
    // Stream only the caption. Replies and saved history require a valid final result.
    let streaming = true;
    const onTranslation = force ? undefined : (text, complete) => {
      if (!signal.aborted && streaming) showPreview(turn, text, complete);
    };
    try {
      const result = await translate({
        ...options, text: turn.text, history: turn.history, includeReading, force, onTranslation, signal,
      });
      if (signal.aborted) return;
      // A suggestion must never reclassify or retranslate a completed turn.
      if (force) turn.reply = result.reply;
      else Object.assign(turn, result);
      turn.recovering = !video && Boolean(turn.reply?.ja && !turn.reply.romaji);
      if (turn.recovering) recovering.add(turn);
      if (!video && turn.reply && order >= selectedThrough) {
        selectedThrough = order;
        showReply(turn);
      }
    } catch (error) {
      if (!signal.aborted) turn.error = error.message;
    } finally {
      streaming = false;
      turn.preview = '';
      turn.pending = false;
      if (!signal.aborted) onChange(turn);
    }
  }

  // Keep one worker available for speech even if suggestions or pronunciation
  // requests are slow. Take captions in speech order before optional work.
  async function drain() {
    if (active >= maxConcurrent || signal.aborted) return;
    active++;
    if (active === maxConcurrent) draft?.active?.abort();
    try {
      while (queue.length && !signal.aborted) {
        const caption = queue.findIndex(job => !job.reading && !job.force);
        if (caption === -1 && activeExtras >= maxConcurrent - 1) break;
        const [task] = queue.splice(Math.max(0, caption), 1);
        if (caption === -1) activeExtras++;
        if (task.reading) {
          await restoreReading(task.turn);
        } else {
          await run(task);
          task.resolve();
          if (task.turn.recovering && !signal.aborted) {
            if (queue.length < maxExtraBacklog) queue.push({ turn: task.turn, reading: true });
            else finishReading(task.turn);
          }
        }
        if (caption === -1) activeExtras--;
      }
    } finally {
      active--;
      if (draft) refresh(draft);
    }
  }

  function enqueue(turn, requested = false) {
    if (turn.pending || signal.aborted) return;
    const force = !video && requested && Boolean(turn.translation);
    if (queue.length >= (force ? maxExtraBacklog : maxWaiting)) {
      turn.preview = '';
      turn.error = 'Too many translations are waiting. Retry this passage in a moment.';
      onChange(turn);
      return;
    }
    const order = ++sequence;
    if (requested) selectedThrough = order;
    turn.pending = true;
    turn.error = '';
    onChange(turn);
    return new Promise(resolve => {
      queue.push({ turn, order, force, includeReading: options.includeReading, resolve });
      drain();
    });
  }

  function commit(turn) {
    history.push(turn.text);
    if (history.length > (video ? 2 : 4)) history.shift();
    enqueue(turn);
    return turn;
  }

  function add(text, time) {
    if (signal.aborted || !text.trim()) return;
    return commit({ text, time, history: history.slice() });
  }

  // Start the first translation immediately. While it runs, coalesce incoming
  // tokens into one latest snapshot instead of queuing a request for each one.
  async function refresh(item) {
    if (options.previews === false || active >= maxConcurrent || signal.aborted) return;
    const { turn } = item;
    if (item !== draft || item.active || item.timer || item.lastText === turn.text) return;
    const wait = item.nextAt - Date.now();
    if (wait > 0) {
      item.timer = setTimeout(() => {
        item.timer = null;
        refresh(item);
      }, wait);
      return;
    }
    item.lastText = turn.text;
    item.nextAt = Date.now() + previewInterval;
    const controller = item.active = new AbortController();
    const requestSignal = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(4000)]);
    const onTranslation = (text, complete) => {
      if (item === draft && item.active === controller && !requestSignal.aborted) {
        showPreview(turn, text, complete);
      }
    };
    try {
      const result = await preview({
        apiKey: options.apiKey, target: options.target, text: turn.text, history: turn.history,
        signal: requestSignal, onTranslation,
      });
      onTranslation(result.translation, true);
    } catch {
      // A failed preview is disposable. The full turn still gets its normal retry UI.
    } finally {
      if (item.active === controller) item.active = null;
      if (draft === item) refresh(item);
    }
  }

  function refreshPreviews() {
    if (!draft || signal.aborted) return;
    if (options.previews !== false) return refresh(draft);
    clearTimeout(draft.timer);
    draft.active?.abort();
    draft.active = draft.timer = draft.lastText = undefined;
    if (draft.turn.preview) {
      draft.turn.preview = '';
      onChange(draft.turn);
    }
  }

  function cancelDraft() {
    if (!draft) return;
    clearTimeout(draft.timer);
    draft.active?.abort();
    draft = undefined;
  }

  signal.addEventListener('abort', () => {
    for (const task of queue) {
      task.turn.pending = false;
      task.turn.preview = '';
      task.resolve?.();
    }
    queue.length = 0;
    for (const turn of recovering) turn.recovering = false;
    if (recovering.has(selected)) onSelect(selected);
    recovering.clear();
    if (!draft) return;
    const { turn } = draft;
    cancelDraft();
    // Remove the original transcript too, even if Original is currently hidden.
    turn.text = turn.preview = '';
    onChange(turn);
  }, { once: true });

  function closeTurn() {
    if (!draft || !draft.prefix || signal.aborted) return;
    const { turn, prefix } = draft;
    turn.speaker = draft.confirmedSpeaker;
    cancelDraft();
    if (turn.text !== prefix) turn.preview = '';
    turn.text = prefix;
    turn.pending = turn.provisional = false;
    return commit(turn);
  }

  // The transcriber delivers ordered snapshots. Only completed audio items
  // become part of the prefix. A corrected final replaces its entire partial.
  function update({ text, final, speaker }, time) {
    if (video || signal.aborted) return;
    if (!text && !final) return;
    // A speaker estimate can flicker while the item is still being transcribed.
    if (final && text && draft?.prefix && speaker && draft.speaker && speaker !== draft.speaker) closeTurn();
    if (!draft) {
      if (!text) return;
      const turn = { time, history: history.slice(), provisional: true, pending: true };
      draft = { turn, prefix: '', nextAt: 0 };
    }
    const { turn, prefix } = draft;
    // Raw provider labels can delimit turns but never reach the panel or
    // history. Don't assign a whole card to a speaker on mixed evidence.
    const number = speakerNumber(speaker);
    turn.speaker = prefix ? draft.confirmedSpeaker : number;
    if (prefix && text && number !== draft.confirmedSpeaker) turn.speaker = undefined;
    turn.text = joinSpeech(prefix, text);
    if (!turn.text) {
      cancelDraft();
      onChange(turn);
      return;
    }
    if (final) {
      if (text && speaker) draft.speaker = speaker;
      draft.confirmedSpeaker = turn.speaker;
      draft.prefix = turn.text;
      // Short pauses and continuous-audio commits are transport boundaries.
      // Close on a sentence, sustained silence, a new speaker, or a long run-on.
      const complete = endsSentence.test(turn.text) && !abbreviation.test(turn.text);
      if (complete || turn.text.length >= 200) return closeTurn();
    }
    onChange(turn);
    refresh(draft);
    return turn;
  }

  function dismiss() {
    selectedThrough = ++sequence;
    showReply(null);
  }

  function select(turn) {
    if (turn.pending || (video && !turn.error)) return;
    if (turn.reply) {
      selectedThrough = ++sequence;
      showReply(turn);
    } else if (!signal.aborted) {
      return enqueue(turn, true);
    }
  }

  return { add, update, closeTurn, select, dismiss, refreshPreviews };
}
