import { redactPartial, redactSecrets } from './secrets.js';

function apiError(status) {
  if (status === 401) return 'OpenAI rejected your API key. Check it in Settings.';
  if (status === 403 || status === 404) return 'Check that your project has access to GPT-5.4 mini.';
  if (status === 429) return 'You reached an OpenAI usage limit. Wait a moment or check your balance.';
  if (status >= 500) return 'OpenAI is temporarily unavailable. Try again.';
  return 'OpenAI rejected the translation request. Check your settings.';
}

// Live schemas put translation first. Decode only that JSON string. A
// trailing escape or half of a surrogate pair must wait for the next delta.
function captionPreview(onTranslation, apiKey) {
  let prefix = '';
  let last = '';
  let finished = false;
  return delta => {
    if (finished || typeof delta !== 'string') return;
    prefix += delta;
    if (prefix.length > 8192) {
      finished = true;
      return;
    }
    const match = /^\s*\{\s*"translation"\s*:\s*"((?:[^"\\]|\\.)*)(")?/.exec(prefix);
    if (!match) return;
    finished = Boolean(match[2]);
    let text;
    try {
      text = JSON.parse('"' + match[1] + '"').replace(/[\uD800-\uDBFF]$/, '').trim();
    } catch {
      return;
    }
    text = finished ? redactSecrets(text, apiKey) : redactPartial(text, apiKey);
    // A closing quote may arrive on its own. Let the card replace its
    // previous wording as soon as the new translation field is complete.
    if (text && (text !== last || finished)) {
      last = text;
      onTranslation(text, finished);
    }
  };
}

class InterruptedStream extends Error {}

async function readStream(body, signal, onTranslation, apiKey) {
  const preview = captionPreview(onTranslation, apiKey);
  const reader = body.pipeThrough(new TextDecoderStream('utf-8', { fatal: true }), { signal }).getReader();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw new InterruptedStream();
      buffer += value;
      // A single SSE event can span multiple network writes, or vice versa.
      const frames = buffer.split(/\r?\n\r?\n|\r\r/);
      buffer = frames.pop();
      if (buffer.length > 1024 * 1024) throw new InterruptedStream();
      for (const frame of frames) {
        signal.throwIfAborted();
        const data = frame.split(/\r\n?|\n/).filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).trimStart()).join('\n');
        if (!data) continue;
        const event = JSON.parse(data);
        switch (event.type) {
          case 'response.output_text.delta':
            preview(event.delta);
            break;
          case 'response.completed':
            return event.response;
          case 'response.incomplete':
          case 'response.failed':
          case 'error':
            throw new InterruptedStream();
        }
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

// Keep authentication, timeouts and error handling consistent across both translation modes.
export async function requestTranslation({ apiKey, input, instructions, format, signal, onTranslation }) {
  signal?.throwIfAborted();
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('Add your OpenAI API key in Settings.');
  const redact = (_, value) => redactSecrets(value, apiKey);
  const stream = typeof onTranslation === 'function';
  const timeout = AbortSignal.timeout(20_000);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response;
  let data;
  try {
    response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey.trim()}`, 'Content-Type': 'application/json' },
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal: requestSignal,
      body: JSON.stringify({
        model: 'gpt-5.4-mini',
        reasoning: { effort: 'none' },
        store: false,
        ...(stream && { stream }),
        instructions,
        input: JSON.stringify(input, redact),
        text: { format },
      }),
    });
    if (response.ok) {
      const events = response.headers.get('content-type')?.startsWith('text/event-stream');
      data = stream && events ? await readStream(response.body, requestSignal, onTranslation, apiKey) : await response.json();
    }
    requestSignal.throwIfAborted();
  } catch (error) {
    signal?.throwIfAborted();
    if (timeout.aborted) throw new Error('The translation timed out. Try again.');
    if (error instanceof InterruptedStream) throw new Error('OpenAI didn’t finish translating this passage.');
    throw new Error('Kiku couldn’t get a translation from OpenAI. Check your internet connection.');
  }
  if (!response.ok) throw new Error(apiError(response.status));
  // Structured output is itself a JSON string. Decode it before filtering
  // so escaped characters cannot expose a key in captions or copied replies.
  for (const item of Array.isArray(data?.output) ? data.output : []) {
    if (!Array.isArray(item?.content)) continue;
    for (const part of item.content) {
      if (part?.type !== 'output_text') continue;
      try {
        part.text = JSON.stringify(JSON.parse(part.text), redact);
      } catch {
        throw new Error('Kiku couldn’t read the translation from OpenAI.');
      }
    }
  }
  return data;
}
