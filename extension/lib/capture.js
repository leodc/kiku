const sources = {
  meet: {
    name: 'Google Meet',
    invite: 'Open your Google Meet call and click the Kiku icon in the Chrome toolbar.',
    matches(url) {
      if (url.hostname !== 'meet.google.com') return;
      // Meet room codes have three lowercase groups, up to 128 characters.
      // Require redirects from nicknames or lookup links to finish first.
      const code = /^\/([a-z]+-[a-z]+-[a-z]+)\/?$/.exec(url.pathname)?.[1];
      if (code && code.length <= 128) return code;
    },
  },
  video: {
    name: 'video',
    invite: 'Open an HTTPS video page and click the Kiku icon in Chrome’s toolbar.',
    matches(url) {
      const host = url.hostname.replace(/\.$/, '');
      if (['meet.google.com', 'chromewebstore.google.com', 'chrome.google.com'].includes(host)) return;

      // YouTube updates the timestamp and playlist in place while seeking.
      // Include the origin so a different site can never reuse this identity.
      if (['www.youtube.com', 'youtube.com', 'm.youtube.com'].includes(host) && url.pathname === '/watch') {
        const ids = url.searchParams.getAll('v');
        if (ids.length !== 1 || !/^[a-zA-Z0-9_-]+$/.test(ids[0])) return;
        return url.origin + '/watch?v=' + ids[0];
      }
      // Other players may encode a media change in the path, query or hash.
      return url.href;
    },
  },
};

function mediaId(site, location) {
  if (!location) return;
  let url;
  try { url = new URL(location); } catch { return; }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return;
  return site.matches(url);
}

function monitorLevel(source, onLevel) {
  if (!onLevel) return;
  const analyser = source.context.createAnalyser();
  analyser.fftSize = 2048;
  source.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  return setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    let power = 0;
    for (const sample of samples) power += sample * sample;
    onLevel(Math.min(1, 5 * Math.sqrt(power / samples.length)));
  }, 100);
}

// Chrome may return a tab ID without its URL until the user invokes Kiku on that tab.
export async function inspectCaptureTab(mode) {
  if (!Object.hasOwn(sources, mode)) return { error: 'Choose a valid audio source.' };
  const { tabs, tabCapture } = globalThis.chrome ?? {};
  if (!tabs || !tabCapture) return { error: 'Tab audio capture is unavailable in this browser.' };

  const [tab] = await tabs.query({ active: true, currentWindow: true }).catch(() => []);
  if (!Number.isInteger(tab?.id)) return { error: 'Select a tab in this Chrome window and try again.' };
  if (tab.pendingUrl || tab.status === 'loading') {
    return { error: `Wait for the ${sources[mode].name} tab to finish loading and try again.` };
  }
  if (!tab.url) {
    return {
      needsAccess: true,
      error: 'On this tab, click the Kiku fox in Chrome’s toolbar or choose Extensions → Kiku, even if this panel is already open.',
    };
  }
  if (mode === 'video' && mediaId(sources.meet, tab.url)) {
    return { error: 'Select Meeting to translate a Google Meet call.' };
  }
  const selectedId = mediaId(sources[mode], tab.url);
  if (!selectedId) return { error: sources[mode].invite };
  return { tab, selectedId };
}

// Recheck at Start. A previous setup check never authorizes a later capture.
export async function captureTab({ source: mode = 'meet', signal, onEnd, onLevel, onMeetingTitle, expected }) {
  signal?.throwIfAborted();
  const { tab, selectedId, error } = await inspectCaptureTab(mode);
  signal?.throwIfAborted();
  if (error) throw new Error(error);
  // A local model may take several seconds to prepare after the user's click.
  if (expected && (expected.tab.id !== tab.id || expected.selectedId !== selectedId)) {
    throw new Error('The selected tab changed. Return to your tab and start again.');
  }
  const { tabs, tabCapture } = chrome;
  const site = sources[mode];
  const { name } = site;
  const tabId = tab.id;

  let lastUrl = tab.url;
  let stream, audioContext, source, timer;
  let ready = false;
  let stopped = false;
  let message = 'Kiku couldn’t capture this tab. Stop other captures and click the Kiku icon in Chrome’s toolbar on this tab. Then try again.';

  function stop() {
    if (stopped) return;
    stopped = true;
    signal?.removeEventListener('abort', stop);
    tabs.onUpdated.removeListener(updated);
    tabs.onRemoved.removeListener(removed);
    tabs.onReplaced.removeListener(replaced);
    clearInterval(timer);
    for (const track of stream?.getTracks() ?? []) {
      track.removeEventListener('ended', ended);
      track.stop();
    }
    source?.disconnect();
    audioContext?.close().catch(() => {});
  }

  function finish(reason) {
    if (stopped) return;
    message = reason;
    stop();
    if (ready) onEnd?.(reason);
  }

  function ended() {
    finish(`Audio from the ${name} tab was interrupted. Start listening again.`);
  }

  function removed(id) {
    if (id === tabId) finish(`The ${name} tab was closed.`);
  }

  function replaced(_addedId, removedId) {
    removed(removedId);
  }

  function updated(id, change, current) {
    // Chrome keeps tab capture alive across navigation, even to another site.
    if (id !== tabId) return;
    // Chrome can withhold the URL if this extension loses activeTab access.
    if (current && mediaId(site, current.url) !== selectedId) {
      finish(`The ${name} page changed or Kiku lost access to it.`);
      return;
    }
    // YouTube reports "loading" both for replaceState and for a reload.
    // Allow only a changed URL that still points to the selected video.
    const sameItem = change.url === undefined || mediaId(site, change.url) === selectedId;
    const videoUpdate = mode === 'video' && change.url && change.url !== lastUrl;
    if (change.url) lastUrl = change.url;
    if (!sameItem || (change.status === 'loading' && !videoUpdate)) {
      finish(`The ${name} page changed, so Kiku stopped listening.`);
    } else if (mode === 'meet' && current && ready && change.title) {
      onMeetingTitle?.(change.title, selectedId);
    }
  }

  tabs.onUpdated.addListener(updated);
  tabs.onRemoved.addListener(removed);
  tabs.onReplaced.addListener(replaced);
  signal?.addEventListener('abort', stop, { once: true });

  try {
    const id = await tabCapture.getMediaStreamId({ targetTabId: tabId });
    if (stopped || !id) throw new Error(message);
    const media = await navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: id } },
      video: false,
    });
    // getUserMedia cannot be aborted. Release a late stream immediately.
    if (stopped) {
      for (const track of media.getTracks()) track.stop();
      throw new Error(message);
    }
    stream = media;
    const [track] = stream.getAudioTracks();
    if (!track || track.readyState === 'ended') throw new Error(message);
    track.addEventListener('ended', ended);

    // tabCapture suppresses the tab's own playback until we route it back.
    message = `Kiku couldn’t play audio from the ${name} tab. Start listening again.`;
    audioContext = new AudioContext();
    source = audioContext.createMediaStreamSource(stream);
    source.connect(audioContext.destination);
    if (audioContext.state === 'suspended') await audioContext.resume();
    if (stopped || audioContext.state !== 'running') throw new Error(message);
    // The initial tab snapshot may have gone stale before the listeners
    // were attached or while Chrome was granting audio. Keep WebRTC offline
    // until the active tab, page and access have all been checked again.
    const current = await inspectCaptureTab(mode);
    if (stopped) throw new Error(message);
    if (current.tab?.id !== tabId || current.selectedId !== selectedId) {
      message = `The selected ${name} tab changed or is unavailable. Start listening again.`;
      throw new Error(message);
    }
    timer = monitorLevel(source, onLevel);
    ready = true;
    const meetTab = mode === 'meet' ? { tabId, room: selectedId } : undefined;
    if (meetTab && current.tab.title) onMeetingTitle?.(current.tab.title, selectedId);
    return { stream, audioContext, stop, meetTab };
  } catch (error) {
    stop();
    signal?.throwIfAborted();
    throw new Error(message, { cause: error });
  }
}
