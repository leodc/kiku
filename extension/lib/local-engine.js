const host = 'com.kiku.local';
const audioProtocol = 'ack-v1';
const maxPendingFrames = 24; // 2.4 seconds, matching the bounded Swift queues.
const unavailable = 'Kiku Local could not connect to its Mac helper. Check the installation and try again.';
const audioError = 'Kiku Local could not process audio from this tab. Start again.';
const errors = {
  speech: 'On-device transcription is unavailable. Check that the speech model for this language is installed.',
  translation: 'On-device translation is unavailable. Check the downloaded translation languages in System Settings.',
  protocol: 'Kiku Local and its Mac helper could not communicate. Update the extension and rebuild the Mac helper.',
  overload: 'The Mac helper could not keep up with speech. Close other apps and start again.',
  internal: 'The Mac helper stopped processing. Try again.',
};

const nonempty = value => typeof value === 'string' && value.trim().length > 0;

// Type in the language you read and reply in the language you hear.
// English transcription has no reverse pair, so offer Japanese replies.
export function replyLanguages(spoken, captions) {
  return [captions, spoken === captions ? 'ja' : spoken];
}

// A text request owns a short-lived port. A listening session keeps its
// port after the handshake until the panel aborts or the helper fails.
function request(message, signal, live) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    let port, source, node;
    let ready = false;
    let stopped = false;
    let sent = 0, consumed = 0;
    let timeout = setTimeout(() => fail('The Mac helper took too long to respond. Try again.'), 30_000);

    // Speech pulls silent audio too. Captions and new outgoing frames never
    // extend this deadline. An idle port with no pending audio needs no timer.
    function watchProgress() {
      clearTimeout(timeout);
      if (sent > consumed) timeout = setTimeout(() => fail(errors.overload), 3_000);
    }

    function stop() {
      stopped = true;
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      source?.disconnect();
      if (node) {
        node.port.onmessage = node.onprocessorerror = null;
        node.port.close();
        node.disconnect();
      }
      port?.disconnect();
    }

    function abort() {
      stop();
      reject(signal.reason);
    }

    function fail(reason) {
      if (stopped) return;
      stop();
      if (ready) live.onError(reason);
      else reject(new Error(reason));
    }

    function send(payload) {
      if (stopped) return;
      try {
        port.postMessage(payload);
      } catch {
        fail(unavailable);
      }
    }

    // Capture owns the stream, playback and AudioContext. Branch off the
    // stream only after the local helper has confirmed it can run.
    async function attach(stream, context) {
      signal?.throwIfAborted();
      if (stopped || source) throw new Error(audioError);
      try {
        await context.audioWorklet.addModule(chrome.runtime.getURL('lib/pcm-worklet.js'));
        if (stopped || source) throw new Error(audioError);
        source = context.createMediaStreamSource(stream);
        node = new AudioWorkletNode(context, 'kiku-pcm', { numberOfOutputs: 0 });
        node.onprocessorerror = () => fail(audioError);
        node.port.onmessage = ({ data }) => {
          if (stopped) return;
          if (!(data instanceof ArrayBuffer) || data.byteLength !== 3200) return fail(audioError);
          if (sent - consumed >= maxPendingFrames) return fail(errors.overload);
          sent++;
          if (sent === consumed + 1) watchProgress();
          send({ type: 'audio', pcm: btoa(String.fromCharCode(...new Uint8Array(data))) });
        };
        source.connect(node);
      } catch {
        signal?.throwIfAborted();
        fail(audioError);
        throw new Error(audioError);
      }
    }

    function receive(event) {
      if (stopped) return;
      if (event?.type === 'error') {
        const code = event.code;
        return fail(typeof code === 'string' && Object.hasOwn(errors, code) ? errors[code] : errors.protocol);
      }
      if (live && !ready && event?.type === 'ready') {
        if (event.audioProtocol !== audioProtocol) return fail(errors.protocol);
        ready = true;
        clearTimeout(timeout);
        return resolve(attach);
      }
      if (ready && event?.type === 'ack') {
        if (consumed === sent || event.frame !== String(consumed + 1)) return fail(errors.protocol);
        consumed++;
        return watchProgress();
      }
      if (!live && event?.type === 'final' && nonempty(event.translation)) {
        stop();
        return resolve(event.translation);
      }
      if (ready && nonempty(event?.text)) {
        if (event.type === 'partial') return live.onPartial(event.text);
        if (event.type === 'final' && nonempty(event.translation)) {
          return live.onFinal({ text: event.text, translation: event.translation });
        }
      }
      fail(errors.protocol);
    }

    signal?.addEventListener('abort', abort, { once: true });
    try {
      port = chrome.runtime.connectNative(host);
      port.onDisconnect.addListener(() => {
        // Consume Chrome's diagnostic without exposing local paths or host output.
        void chrome.runtime.lastError;
        fail(unavailable);
      });
      port.onMessage.addListener(receive);
      send(message);
    } catch {
      fail(unavailable);
    }
  });
}

export async function prepare({ input, target, signal, onPartial, onFinal, onError }) {
  if (!['ja', 'en'].includes(input) || !['es', 'en'].includes(target)) throw new Error('Choose a supported language pair.');
  return request({ type: 'start', input, target, audioProtocol }, signal, { onPartial, onFinal, onError });
}

export async function translate({ input, target, text, signal }) {
  const languages = ['ja', 'es', 'en'];
  if (!languages.includes(input) || !languages.includes(target)) throw new Error('Choose a supported language pair.');
  if (!nonempty(text) || text.length > 2000) throw new Error('Enter up to 2,000 characters to translate.');
  return request({ type: 'translate', input, target, text }, signal);
}
