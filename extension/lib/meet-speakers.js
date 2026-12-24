export function speakerNumber(value) {
  return Number.isInteger(value) && value > 0 && value <= 10000 ? value : undefined;
}

// Chrome serializes this function into the selected Meet document's isolated
// world. Keep the map here so participant IDs never enter the panel or history.
function installObserver(room, name) {
  const inRoom = () => location.origin === 'https://meet.google.com' &&
    (location.pathname === '/' + room || location.pathname === '/' + room + '/');
  if (!inRoom()) return false;

  const runtime = chrome.runtime;
  const timeout = setTimeout(cancel, 5000);
  runtime.onConnect.addListener(connect);
  function cancel() {
    clearTimeout(timeout);
    runtime.onConnect.removeListener(connect);
  }

  function connect(port) {
    if (port.name !== name || port.sender?.id !== runtime.id ||
        port.sender.url !== runtime.getURL('sidepanel.html')) return;
    cancel();
    const tiles = '[data-participant-id], [data-requested-participant-id]';
    const excluded = '[hidden], [aria-hidden="true"], [data-is-self="true"], [data-self="true"], ' +
      '[data-is-presenting="true"], [data-is-presentation="true"], [data-participant-type="presentation"], ' +
      '[data-is-muted="true"], [data-muted="true"]';
    const speaking = '[data-is-speaking="true"], [data-speaking="true"], [aria-label="Speaking" i], ' +
      '[aria-label="Hablando" i], [aria-label="発言中"]';
    const people = new Map();
    const meters = new WeakMap();
    let last, sentAt = 0;
    const timer = setInterval(sample, 80);
    port.onDisconnect.addListener(stop);
    window.addEventListener('pagehide', stop, { once: true });
    sample();

    function stop() {
      clearInterval(timer);
      window.removeEventListener('pagehide', stop);
      people.clear();
      port.disconnect();
    }

    function visible(node) {
      return node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    }

    // Meet can animate its audio bars by shifting a sprite. Cache candidates
    // instead of scanning all descendants on every tick. Require movement
    // followed by two raised samples, never a static background or icon.
    function meterActive(tile, id, now) {
      let meter = meters.get(tile);
      if (!meter || meter.id !== id || meter.bars.some(bar => !tile.contains(bar.node)) ||
          (!meter.found && now - meter.scanned >= 2000)) {
        const bars = [];
        for (const node of tile.querySelectorAll('div, span, i')) {
          if (node.closest(tiles) !== tile) continue;
          const style = getComputedStyle(node);
          if (!style.backgroundImage.includes('data:')) continue;
          bars.push({ node, x: style.backgroundPositionX, moved: -Infinity });
        }
        meter = { id, bars, scanned: now, raised: false, active: -Infinity };
        meters.set(tile, meter);
      }
      let raised = false;
      for (const bar of meter.bars) {
        const x = getComputedStyle(bar.node).backgroundPositionX;
        if (x !== bar.x) {
          bar.x = x;
          bar.moved = now;
        }
        // A meter can park at a non-zero offset. Drop stale positions.
        if (now - bar.moved < 750 && parseFloat(x) && visible(bar.node)) raised = true;
      }
      if (raised && meter.raised) {
        meter.active = now;
        meter.found = true;
      }
      meter.raised = raised;
      return now - meter.active < 320;
    }

    function activeSpeaker(now) {
      let active;
      for (const tile of document.querySelectorAll(tiles)) {
        const id = tile.dataset.participantId || tile.dataset.requestedParticipantId;
        if (!id || id.length > 512 || tile.closest(excluded) || !visible(tile)) continue;
        if (tile.matches('[data-is-speaking="false"], [data-speaking="false"]')) continue;
        const marker = tile.matches(speaking) || [...tile.querySelectorAll(speaking)].some(node =>
          node.closest(tiles) === tile && visible(node));
        if (!marker && !meterActive(tile, id, now)) continue;
        if (active && active !== id) return null;
        active = id;
      }
      if (!active) return null;
      if (!people.has(active) && people.size < 10000) people.set(active, people.size + 1);
      return people.get(active) ?? null;
    }

    function sample() {
      if (!inRoom()) return stop();
      const now = performance.now();
      const speaker = activeSpeaker(now);
      if (speaker === last && now - sentAt < 900) return;
      last = speaker;
      sentAt = now;
      try { port.postMessage(speaker); } catch { stop(); }
    }
  }
  return true;
}

// Bind only to the document that passed the room check. Audio must continue
// if page access is denied or Meet stops exposing a recognizable indicator.
export function observeMeetSpeakers({ tabId, room }, signal, onChange) {
  let port, expiry, speaker = null;
  const name = 'kiku-speaker-' + crypto.randomUUID();

  function update(value) {
    clearTimeout(expiry);
    const number = speakerNumber(value) ?? null;
    if (number) expiry = setTimeout(() => update(null), 2200);
    if (number === speaker) return;
    speaker = number;
    onChange(speaker);
  }

  function stop() {
    signal.removeEventListener('abort', stop);
    port?.disconnect();
    update(null);
  }

  async function start() {
    if (signal.aborted) return;
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] }, world: 'ISOLATED', func: installObserver, args: [room, name],
    });
    if (signal.aborted || !frame?.result || !frame.documentId) return;
    port = chrome.tabs.connect(tabId, { documentId: frame.documentId, name });
    port.onMessage.addListener(value => { if (!signal.aborted) update(value); });
    port.onDisconnect.addListener(() => {
      // Read lastError when a navigation won the race with connect().
      void chrome.runtime.lastError;
      stop();
    });
    signal.addEventListener('abort', stop, { once: true });
  }

  start().catch(stop);
  return () => speaker;
}
