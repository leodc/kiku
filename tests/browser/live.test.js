import assert from 'node:assert/strict';
import test from 'node:test';
import { openAudioTab, playTone } from './helper.js';

const notes = 'My ticket ABC-123 is in review.';
const question = 'ミナさん、チケットの進捗はどうですか？';
const answer = {
  translation: 'Mina, how is the ticket going?',
  reading: 'Mina-san, chiketto no shinchoku wa dō desu ka?',
  addressed: true,
  reason: 'They called you by name.',
  reply: { es: 'Está en revisión.', romaji: 'Rebyū chū desu.', ja: 'レビュー中です。' },
};

// Only the service is simulated. The browser negotiates and transmits audio
// and data over a real WebRTC connection to a second peer in the same panel.
async function startMeeting(until, { notes, answer, source }) {
  const probe = window.liveProbe = { commits: 0, source };
  const remote = probe.remote = new RTCPeerConnection({ iceServers: [] });
  remote.ondatachannel = ({ channel }) => {
    probe.channel = channel;
    channel.onmessage = ({ data }) => {
      if (JSON.parse(data).type === 'input_audio_buffer.commit') probe.commits++;
    };
  };
  // Keep the fixture silent without muting the captured tab.
  window.AudioContext = class extends AudioContext {
    constructor() {
      super({ sinkId: { type: 'none' } });
      probe.playback = this;
    }
  };
  window.fetch = async (url, { method, body, headers }) => {
    if (method !== 'POST') throw new Error('Unexpected request');
    switch (url) {
      case 'https://api.openai.com/v1/realtime/client_secrets': {
        const { session } = JSON.parse(body);
        probe.session = session;
        return Response.json({ value: 'temporary-test-token', session });
      }
      case 'https://api.openai.com/v1/realtime/calls': {
        probe.authorization = headers.Authorization;
        await remote.setRemoteDescription({ type: 'offer', sdp: body });
        await remote.setLocalDescription(await remote.createAnswer());
        await until(() => remote.iceGatheringState === 'complete', 'ICE candidates');
        return new Response(remote.localDescription.sdp, { headers: { 'Content-Type': 'application/sdp' } });
      }
      case 'https://api.openai.com/v1/responses': {
        probe.body = JSON.parse(body);
        const result = probe.body.text.format.name === 'manual_translation' ?
          { translation: 'ありがとうございます。', reading: 'Arigatō gozaimasu.' } : answer;
        const content = [{ type: 'output_text', text: JSON.stringify(result) }];
        const response = { status: 'completed', output: [{ type: 'message', content }] };
        if (!probe.body.stream || probe.finish) return Response.json(response);
        // Hold back the completed event until the panel displays the first words.
        const stream = new ReadableStream({
          start(controller) {
            const emit = event => controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n'));
            emit({ type: 'response.output_text.delta', delta: '{"translation":"Mina, how' });
            probe.finish = () => {
              emit({ type: 'response.completed', response });
              controller.close();
            };
          },
        });
        return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
      }
      default: throw new Error('Unexpected URL');
    }
  };

  const get = id => document.getElementById(id);
  await until(() => get('start').onclick && !get('start').disabled, 'setup');
  get('settings').click();
  get('key').value = 'sk-test-fake-key-for-offline-checks';
  get('profile-name').value = 'Mina, ミナ';
  get('save-history').click();
  get('save-settings').click();
  await until(() => !get('settings-dialog').open, 'save settings');
  get('source').value = source;
  get('source').dispatchEvent(new Event('change', { bubbles: true }));
  get('en').click();
  get('notes').value = notes;
  get('notes').dispatchEvent(new Event('input', { bubbles: true }));
  await until(() => !get('start').disabled, 'the selected tab to be ready');
  get('start').click();
  await until(() => get('status').dataset.state === 'live' && probe.channel?.readyState === 'open',
    'the live WebRTC session', 10000);
  return {
    type: probe.session.type,
    delay: probe.session.audio.input.transcription.delay,
    keywords: probe.session.audio.input.transcription.keywords ?? [],
    context: get('context').checkVisibility(),
    authorization: probe.authorization,
    tracks: remote.getReceivers().map(receiver => receiver.track.kind),
  };
}

async function transcribe(until, question) {
  const probe = window.liveProbe;
  // The audio detector must find the end of the tone without a transcript hint.
  await until(() => probe.commits > 0, 'a turn commit after the tone');
  await until(async () => {
    const stats = await probe.remote.getStats();
    return Array.from(stats.values()).some(entry =>
      entry.type === 'inbound-rtp' && entry.kind === 'audio' && entry.bytesReceived > 0);
  }, 'the remote peer to receive audio packets');
  const send = event => probe.channel.send(JSON.stringify({ item_id: 'turn-1', ...event }));
  send({ type: 'input_audio_buffer.committed' });
  send({ type: 'conversation.item.input_audio_transcription.delta', delta: 'ミナさん、' });
  await until(() => document.querySelector('#partial').textContent === 'ミナさん、', 'a partial transcript');
  const partialVisible = document.querySelector('#partial').checkVisibility();
  const progressVisible = document.querySelector('#listening').checkVisibility();
  send({ type: 'conversation.item.input_audio_transcription.completed', transcript: question });
  await until(() => document.querySelector('#turns .translation.streaming')?.innerText === 'Mina, how',
    'an early translated caption');
  const { listMeetings } = await import('./lib/history.js');
  const pendingMeetings = (await listMeetings()).length;
  const pendingReply = document.querySelector('#suggestion').checkVisibility();
  probe.finish();
  await until(() => !document.querySelector('#turns .translation.streaming'), 'the completed caption');
  return {
    pendingMeetings, pendingReply,
    action: document.querySelector('#turns button').checkVisibility(),
    schema: probe.body.text.format.name,
    input: JSON.parse(probe.body.input),
    instructions: probe.body.instructions,
    readingRequested: 'reading' in probe.body.text.format.schema.properties,
    partialVisible, progressVisible,
    transcript: document.querySelector('#turns').innerText,
    store: probe.body.store,
    text: document.querySelector('#turns .original').innerText,
    reading: document.querySelector('#turns .reading').innerText,
    translation: document.querySelector('#turns .translation').innerText,
    language: document.querySelector('#turns .translation').lang,
    flagged: document.querySelector('#turns .tag').checkVisibility(),
    labels: Array.from(document.querySelectorAll('#reply h3'), h => h.textContent),
    reply: Array.from(document.querySelectorAll('#reply .line p'), p => p.innerText),
  };
}

async function translateWhileListening(until, question) {
  const probe = window.liveProbe;
  const get = id => document.getElementById(id);
  get('translate-live').click();
  get('translate-input').value = 'Thank you.';
  get('translate-input').dispatchEvent(new Event('input'));
  get('translate-submit').click();
  await until(() => get('translate-output').childElementCount === 2, 'the typed translation');
  const manual = JSON.parse(probe.body.input);
  const send = event => probe.channel.send(JSON.stringify({ item_id: 'turn-2', ...event }));
  send({ type: 'input_audio_buffer.committed' });
  send({ type: 'conversation.item.input_audio_transcription.completed', transcript: question });
  await until(() => get('turns').lastChild.querySelector('.reading').textContent, 'a new reading');
  const output = get('translate-output').innerText;
  get('translator').close();
  return {
    manual, output, state: get('status').dataset.state, channel: probe.channel.readyState,
    history: JSON.parse(probe.body.input).history,
    readingRequested: 'reading' in probe.body.text.format.schema.properties,
    reading: get('turns').lastChild.querySelector('.reading').innerText,
    reply: get('reply').innerText,
  };
}

async function stopMeeting(until) {
  const probe = window.liveProbe;
  document.querySelector('#stop').click();
  await until(() => !document.querySelector('#back').hidden, 'the end of the meeting');
  // Depending on Chrome version, stopped captures may still be listed.
  await until(async () => (await chrome.tabCapture.getCapturedTabs())
    .every(capture => capture.status === 'stopped'), 'capture to stop');
  await until(() => probe.channel.readyState === 'closed', 'data channel to close');
  probe.remote.close();
  document.querySelector('#back').click();
  await until(() => !document.querySelector('#setup').hidden, 'setup to return');
  return {
    playback: probe.playback.state,
    key: document.querySelector('#key').value,
    session: await chrome.storage.session.get(null),
  };
}

for (const [source, url] of [
  ['meet', 'https://meet.google.com/abc-defg-hij'],
  ['video', 'https://www.youtube.com/watch?v=KikuTest001'],
]) {
  test(`${source} streams captions over WebRTC and enforces mode-specific privacy`, { timeout: 35000 }, async t => {
    const { page, panel } = await openAudioTab(t, url);
    const meeting = source === 'meet';
    const start = await panel(startMeeting, { notes, answer, source });
    assert.deepEqual(start, {
      type: 'transcription', authorization: 'Bearer temporary-test-token', tracks: ['audio'],
      delay: 'low', context: meeting, keywords: meeting ? ['Mina', 'ミナ', 'ABC-123'] : [],
    });

    if (meeting) {
      const details = await panel(() => {
        document.getElementById('context').click();
        const dialog = document.getElementById('details');
        const result = {
          open: dialog.open,
          heading: dialog.querySelector('h2').innerText,
          aliases: dialog.querySelector('#who').innerText,
          context: dialog.querySelector('#what').innerText,
        };
        dialog.querySelector('.close').click();
        return result;
      });
      assert.deepEqual(details, {
        open: true, heading: 'Meeting context',
        aliases: 'Mina, ミナ', context: notes,
      });
    }

    await playTone(page, 0.05);
    const turn = await panel(transcribe, question);
    assert.equal(turn.pendingMeetings, 0);
    assert.equal(turn.pendingReply, false);
    assert.equal(turn.schema, meeting ? 'meeting_turn' : 'video_caption');
    assert.deepEqual(turn.input, meeting ? { names: ['Mina', 'ミナ'], context: notes, history: [], text: question }
      : { history: [], text: question });
    assert.match(turn.instructions, /into English/);
    assert.equal(turn.store, false);
    assert.equal(turn.text, question);
    assert.equal(turn.partialVisible, false);
    assert.equal(turn.progressVisible, true);
    assert.equal(turn.readingRequested, false);
    assert.equal(turn.reading, '');
    assert.ok(!turn.transcript.includes(question));
    assert.ok(!turn.transcript.includes(answer.reading));
    assert.equal(turn.translation, answer.translation);
    assert.equal(turn.language, 'en');
    assert.equal(turn.flagged, meeting);
    assert.equal(turn.action, meeting);
    assert.deepEqual(turn.labels, meeting ? ['Spanish', 'Rōmaji', 'Japanese'] : []);
    assert.deepEqual(turn.reply, meeting ? Object.values(answer.reply) : []);

    const format = await panel(async until => {
      const get = id => document.getElementById(id);
      get('settings').click();
      const keyLocked = get('key').disabled && get('remember-key').disabled;
      if (window.liveProbe.source === 'meet') get('romaji-only').click();
      get('show-japanese').click();
      get('show-romaji').click();
      get('save-settings').click();
      await until(() => !get('settings-dialog').open, 'apply new format');
      const reply = get('reply').innerText;
      if (window.liveProbe.source === 'meet') get('dismiss').click();
      const dismissed = get('suggestion').hidden;
      if (window.liveProbe.source === 'meet') get('turns').querySelector('button').click();
      const copies = [...get('reply').querySelectorAll('.copy')].filter(button => button.checkVisibility());
      return {
        keyLocked, state: get('status').dataset.state, transcript: get('turns').innerText,
        reply, dismissed, reopened: get('reply').innerText, copyButtons: copies.length,
      };
    });
    assert.equal(format.keyLocked, true);
    assert.equal(format.state, 'live');
    assert.ok(!format.transcript.includes(answer.reading));
    assert.ok(format.transcript.includes(question));
    assert.equal(format.reply.includes(answer.reply.romaji), meeting);
    assert.ok(!format.reply.includes(answer.reply.ja));
    assert.ok(format.dismissed);
    assert.equal(format.reopened, format.reply);
    assert.equal(format.copyButtons, meeting ? 2 : 0);

    const manual = await panel(translateWhileListening, question);
    assert.deepEqual(manual.manual, { text: 'Thank you.' });
    assert.match(manual.output, /ありがとうございます/);
    assert.match(manual.output, /Arigatō/);
    assert.equal(manual.state, 'live');
    assert.equal(manual.channel, 'open');
    assert.deepEqual(manual.history, [question]);
    assert.equal(manual.readingRequested, true);
    assert.equal(manual.reading, answer.reading);
    assert.equal(manual.reply.includes(answer.reply.romaji), meeting);
    assert.ok(!manual.reply.includes(answer.reply.ja));

    const saved = await panel(async () => {
      const { listMeetings } = await import('./lib/history.js');
      return listMeetings();
    });
    if (source === 'meet') {
      assert.equal(saved.length, 1);
      assert.equal(saved[0].turns.length, 2);
      assert.deepEqual(saved[0].turns[0].reply, answer.reply);
      assert.equal(saved[0].turns[1].reading, answer.reading);
      assert.ok(!JSON.stringify(saved).includes(notes));
      assert.ok(!JSON.stringify(saved).includes('Thank you.'));
    } else {
      assert.deepEqual(saved, []);
    }
    const stop = await panel(stopMeeting);
    assert.equal(stop.playback, 'closed');
    assert.equal(stop.key, '');
    const { openaiKey, ...drafts } = stop.session;
    assert.equal(openaiKey, 'sk-test-fake-key-for-offline-checks');
    assert.deepEqual(Object.values(drafts), source === 'video' ? [] : [
      { context: notes, target: 'en' },
    ]);
  });
}
