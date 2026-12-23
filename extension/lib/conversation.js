import { interpret } from './interpret.js';

// Keep the transcript in speech order while translations run concurrently.
// A late completion must never replace a newer question or a manual selection.
export function conversation({ options, signal, onChange, onSelect, translate = interpret }) {
  const video = options.source === 'video';
  const history = [];
  let sequence = 0;
  let selectedThrough = 0;

  async function run(turn, requested = false) {
    if (turn.pending || signal.aborted) return;
    const order = ++sequence;
    if (requested) selectedThrough = order;
    const force = !video && requested && Boolean(turn.translation);
    // Stream only the caption. Replies and saved history require a valid final result.
    const onTranslation = force ? undefined : text => {
      if (signal.aborted || !turn.pending || text === turn.preview) return;
      turn.preview = text;
      onChange(turn);
    };
    turn.pending = true;
    turn.error = '';
    onChange(turn);
    try {
      const result = await translate({
        ...options, text: turn.text, history: turn.history, force, onTranslation, signal,
      });
      if (signal.aborted) return;
      // Asking for a reply should not discard a previously requested reading.
      if (turn.reading && !result.reading) result.reading = turn.reading;
      Object.assign(turn, result);
      if (!video && turn.reply && order >= selectedThrough) {
        selectedThrough = order;
        onSelect(turn);
      }
    } catch (error) {
      if (!signal.aborted) turn.error = error.message;
    } finally {
      turn.preview = '';
      turn.pending = false;
      if (!signal.aborted) onChange(turn);
    }
  }

  function add(text, time) {
    if (signal.aborted || !text.trim()) return;
    const turn = { text, time, history: history.slice() };
    history.push(text);
    if (history.length > (video ? 2 : 4)) history.shift();
    run(turn);
    return turn;
  }

  function dismiss() {
    selectedThrough = ++sequence;
    onSelect(null);
  }

  function select(turn) {
    if (turn.pending || (video && !turn.error)) return;
    if (turn.reply) {
      selectedThrough = ++sequence;
      onSelect(turn);
    } else if (!signal.aborted) {
      return run(turn, true);
    }
  }

  return { add, select, dismiss };
}
