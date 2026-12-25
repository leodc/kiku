import assert from 'node:assert/strict';
import test from 'node:test';
import { openAudioTab, playTone } from './helper.js';

const notes = 'My ticket ABC-123 is in review.';
const question = 'ミナさん、チケットの進捗はどうですか？';
const answer = {
  sourceLanguage: 'ja',
  translation: 'Mina, how is the ticket going?',
  reading: 'Mina-san, chiketto no shinchoku wa dō desu ka?',
  addressed: true,
  reason: 'They called you by name.',
  reply: { en: 'It’s in review.', romaji: 'Rebyū chū desu.', ja: 'レビュー中です。' },
};

// Only the service is simulated. The browser negotiates and transmits audio
// and data over a real WebRTC connection to a second peer in the same panel.
async function startMeeting(until, {
  notes, answer, source, target = 'en', previews, streamPrefix, reading,
}) {
  const probe = window.liveProbe = { commits: 0, source, answer, reading };
  const remote = probe.remote = new RTCPeerConnection({ iceServers: [] });
  remote.ondatachannel = ({ channel }) => {
    probe.channel = channel;
    probe.send = (item_id, type, fields) => channel.send(JSON.stringify({ item_id, type, ...fields }));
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
  window.fetch = async (url, { method, body, headers, signal }) => {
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
        const name = probe.body.text.format.name;
        let result = probe.answer;
        if (name === 'manual_translation') {
          result = { translation: 'ありがとうございます。', reading: 'Arigatō gozaimasu.' };
        } else if (name === 'meeting_preview') {
          probe.preview = JSON.parse(probe.body.input);
          result = { translation: previews[probe.preview.text] };
        } else if (name === 'reply_reading') {
          probe.recovery = JSON.parse(probe.body.input);
          if (probe.holdReading) return new Promise((_, reject) => {
            signal.addEventListener('abort', () => {
              probe.readingAborted = true;
              reject(signal.reason);
            }, { once: true });
          });
          result = { romaji: probe.reading };
        }
        const content = [{ type: 'output_text', text: JSON.stringify(result) }];
        const response = { status: 'completed', output: [{ type: 'message', content }] };
        if (!probe.body.stream || !streamPrefix || probe.finish || name === 'meeting_preview') {
          return Response.json(response);
        }
        // Hold back the completed event until the panel displays the first words.
        const stream = new ReadableStream({
          start(controller) {
            const emit = event => controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n'));
            emit({ type: 'response.output_text.delta', delta: '{"translation":"' + streamPrefix });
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
  get(target).click();
  get('notes').value = notes;
  get('notes').dispatchEvent(new Event('input', { bubbles: true }));
  await until(() => !get('start').disabled, 'the selected tab to be ready');
  get('start').click();
  await until(() => get('status').dataset.state === 'live' && probe.channel?.readyState === 'open',
    'the live WebRTC session', 10000);
  const transcription = probe.session.audio.input.transcription;
  return {
    type: probe.session.type,
    delay: transcription.delay,
    languageHint: 'language' in transcription || 'languages' in transcription,
    keywords: transcription.keywords ?? [],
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
  probe.send('turn-1', 'input_audio_buffer.committed');
  probe.send('turn-1', 'conversation.item.input_audio_transcription.delta', { delta: 'ミナさん、' });
  if (probe.source === 'meet') {
    await until(() => document.querySelector('#turns .translation.streaming')?.innerText === 'Mina,',
      'a translated meeting caption before the final transcript');
  } else {
    await until(() => document.querySelector('#partial').textContent === 'ミナさん、', 'a partial transcript');
  }
  const partialVisible = document.querySelector('#partial').checkVisibility();
  const progressVisible = document.querySelector('#listening').checkVisibility();
  probe.send('turn-1', 'conversation.item.input_audio_transcription.completed', { transcript: question });
  await until(() => document.querySelector('#turns .translation.streaming')?.innerText === 'Mina, how',
    'a streaming translation before the final response');
  const { listMeetings } = await import('./lib/history.js');
  const pendingMeetings = (await listMeetings()).length;
  const pendingReply = document.querySelector('#suggestion').checkVisibility();
  probe.finish();
  await until(() => !document.querySelector('#turns .translation.streaming'), 'the completed caption');
  return {
    pendingMeetings, pendingReply, preview: probe.preview,
    action: document.querySelector('#turns button').checkVisibility(),
    schema: probe.body.text.format.name,
    languageRequested: probe.body.text.format.schema.required.includes('sourceLanguage'),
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
  const translator = get('translator');
  const feed = get('feed');
  const collapsed = translator.hidden && get('translate-open').checkVisibility();
  // Simulate a longer transcript without sending extra turns to the service.
  get('turns').style.paddingTop = '150vh';
  feed.scrollTop = feed.scrollHeight;
  await new Promise(requestAnimationFrame);
  get('translate-open').click();
  get('translate-input').value = 'Thank you.';
  get('translate-input').dispatchEvent(new Event('input'));
  get('translate-submit').click();
  const output = get('translate-output');
  await until(() => output.querySelector('[data-field=romaji] .copy'), 'the typed translation');
  const manual = JSON.parse(probe.body.input);
  await until(() => feed.scrollHeight - feed.clientHeight - feed.scrollTop < 2, 'following the latest caption');
  feed.scrollTop = 60;
  await until(() => !get('latest').hidden, 'reading earlier captions');
  probe.send('turn-2', 'input_audio_buffer.committed');
  probe.send('turn-2', 'conversation.item.input_audio_transcription.completed', { transcript: question });
  await until(() => get('turns').lastChild.querySelector('.reading').textContent, 'a new reading');
  // Moving back to the conversation must leave the reading usable and the live controls accessible.
  feed.focus({ preventScroll: true });
  const bounds = translator.getBoundingClientRect();
  const live = get('suggestion').hidden ? feed : get('suggestion');
  const inline = {
    collapsed, target: get('translate-target').value,
    feedFocused: document.activeElement === feed,
    modal: Boolean(document.querySelector(':modal')),
    belowConversation: feed.clientHeight > 0 && live.getBoundingClientRect().bottom <= bounds.top,
    visible: output.checkVisibility() && bounds.bottom <= innerHeight,
    lines: Array.from(output.querySelectorAll('p'), line => [line.lang, line.textContent]),
  };
  get('translate-close').click();
  await new Promise(requestAnimationFrame);
  return {
    manual, inline, closed: translator.hidden, scroll: feed.scrollTop,
    state: get('status').dataset.state, channel: probe.channel.readyState,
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
    await panel(() => {
      window.scriptCalls = 0;
      chrome.scripting.executeScript = async () => {
        window.scriptCalls++;
        throw new Error('Page access denied');
      };
    });
    const start = await panel(startMeeting, {
      notes, answer, source, previews: { 'ミナさん、': 'Mina,' }, streamPrefix: 'Mina, how',
    });
    assert.deepEqual(start, {
      type: 'transcription', authorization: 'Bearer temporary-test-token', tracks: ['audio'],
      delay: 'low', languageHint: false, context: meeting, keywords: meeting ? ['Mina', 'ミナ', 'ABC-123'] : [],
    });

    assert.equal(await panel(() => window.scriptCalls), meeting ? 1 : 0);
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
    assert.equal(await panel(() => document.querySelectorAll('.speaker-badge').length), 0);
    assert.equal(turn.pendingMeetings, 0);
    assert.equal(turn.pendingReply, false);
    assert.equal(turn.schema, meeting ? 'meeting_turn' : 'video_caption');
    assert.ok(turn.languageRequested);
    assert.deepEqual(turn.input, meeting ? { names: ['Mina', 'ミナ'], context: notes, history: [], text: question }
      : { history: [], text: question });
    assert.match(turn.instructions, /into English/);
    assert.equal(turn.store, false);
    assert.equal(turn.text, question);
    assert.equal(turn.partialVisible, false);
    assert.equal(turn.progressVisible, !meeting);
    assert.deepEqual(turn.preview, meeting ? { text: 'ミナさん、', history: [] } : undefined);
    assert.equal(turn.readingRequested, false);
    assert.equal(turn.reading, '');
    assert.ok(!turn.transcript.includes(question));
    assert.ok(!turn.transcript.includes(answer.reading));
    assert.equal(turn.translation, answer.translation);
    assert.equal(turn.language, 'en');
    assert.equal(turn.flagged, meeting);
    assert.equal(turn.action, meeting);
    assert.deepEqual(turn.labels, meeting ? ['English', 'Rōmaji', 'Japanese'] : []);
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
    assert.deepEqual(manual.inline, {
      collapsed: true, target: 'ja', feedFocused: true, modal: false,
      belowConversation: true, visible: true, lines: [['ja-Latn', 'Arigatō gozaimasu.']],
    });
    assert.ok(manual.closed);
    assert.equal(manual.scroll, 60);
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
    assert.ok(openaiKey.data && openaiKey.iv && openaiKey.v === 1);
    assert.ok(!JSON.stringify(stop.session).includes('sk-test-fake-key-for-offline-checks'));
    assert.ok(!JSON.stringify(stop.session).includes(notes));
    assert.equal(Object.keys(drafts).length, source === 'video' ? 0 : 1);
    if (meeting) assert.ok(Object.values(drafts)[0].data);
  });
}

test('Meet revises one Spanish caption and copies only the recovered Japanese reading', { timeout: 35000 }, async t => {
  const { panel } = await openAudioTab(t, 'https://meet.google.com/abc-defg-hij');
  const prefix = 'ミナさん、';
  const draft = '昨日の昼に';
  const correction = '昼ではなく、昨日の夜に追加しましたか？';
  const first = {
    translation: 'Mina, ¿lo agregaste anoche en vez de al mediodía?',
    addressed: true,
    reason: 'They called you by name.',
    reply: { es: 'Anoche ya lo agregué.', romaji: 'Anoche ya lo agregue.', ja: '昨日の夜、もう追加しました。' },
  };
  const reading = 'Kinō no yoru, mō tsuika shimashita.';
  await panel(startMeeting, {
    source: 'meet', target: 'es', notes: 'I added it last night.', answer: first, reading,
    previews: { [prefix]: 'Mina,', [prefix + draft]: 'Mina, ayer al mediodía' },
  });

  const result = await panel(async (until, { prefix, draft, correction }) => {
    const probe = window.liveProbe;
    const { listMeetings } = await import('./lib/history.js');
    const turns = document.getElementById('turns');
    const reply = document.getElementById('reply');
    const { send } = probe;
    const committed = 'input_audio_buffer.committed';
    const delta = 'conversation.item.input_audio_transcription.delta';
    const completed = 'conversation.item.input_audio_transcription.completed';
    send('a', committed);
    send('a', delta, { delta: prefix });
    await until(() => turns.querySelector('.translation.streaming')?.innerText === 'Mina,', 'first Spanish preview');
    const card = turns.firstElementChild;
    // The first transport cut is mid-sentence. The next item revises the time.
    send('a', completed, { transcript: prefix });
    send('b', committed);
    send('b', delta, { delta: draft });
    await until(() => card.querySelector('.translation.streaming')?.innerText === 'Mina, ayer al mediodía',
      'a cumulative translation in the original card');
    const pending = {
      input: probe.preview, language: card.querySelector('.translation').lang,
      entries: turns.childElementCount, saved: (await listMeetings()).length,
      flagged: card.querySelector('.tag').checkVisibility(), reply: reply.childElementCount,
    };
    send('b', completed, { transcript: correction });
    await until(() => reply.querySelector('[data-field=romaji] .copy'), 'the recovered reading');
    // Intercept the browser write so the test never touches the system clipboard.
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async text => { probe.copied = text; } },
    });
    reply.querySelector('[data-field=romaji] .copy').click();
    const saved = await listMeetings();
    return {
      pending, sameCard: turns.firstElementChild === card, entries: turns.childElementCount,
      text: card.querySelector('.original').textContent, translation: card.querySelector('.translation').innerText,
      flagged: card.querySelector('.tag').innerText, recovery: probe.recovery, copied: probe.copied,
      lines: Array.from(reply.querySelectorAll('.line'), line => [
        line.querySelector('h3').textContent, line.querySelector('p').innerText,
      ]),
      saved: saved[0].turns,
    };
  }, { prefix, draft, correction });
  assert.deepEqual(result.pending, {
    input: { text: prefix + draft, history: [] }, language: 'es',
    entries: 1, saved: 0, flagged: false, reply: 0,
  });
  assert.equal(result.sameCard, true);
  assert.equal(result.entries, 1);
  assert.equal(result.text, prefix + correction);
  assert.equal(result.translation, first.translation);
  assert.equal(result.flagged, 'For you?');
  assert.deepEqual(result.recovery, { ja: first.reply.ja });
  assert.deepEqual(result.lines, [
    ['Spanish', first.reply.es], ['Rōmaji', reading], ['Japanese', first.reply.ja],
  ]);
  assert.equal(result.copied, reading);
  assert.equal(result.saved.length, 1);
  assert.equal(result.saved[0].text, prefix + correction);
  assert.equal(result.saved[0].translation, first.translation);
  assert.deepEqual(result.saved[0].reply, { ...first.reply, romaji: reading });

  const followUp = 'ミナさん、確認しましたか？';
  const next = await panel(async (until, transcript) => {
    const probe = window.liveProbe;
    probe.answer = {
      translation: 'Mina, ¿lo revisaste?', addressed: true, reason: 'They called you by name.',
      reply: { es: 'Lo revisé.', ja: '確認しました。' },
    };
    probe.reading = '';
    probe.send('c', 'input_audio_buffer.committed');
    probe.send('c', 'conversation.item.input_audio_transcription.completed', { transcript });
    const turns = document.getElementById('turns');
    const reply = document.getElementById('reply');
    await until(() => reply.innerText.includes('確認しました。') && reply.innerText.includes('Reading unavailable'),
      'the next reply after a failed recovery');
    const line = reply.querySelector('[data-field=romaji]');
    const copy = line.querySelector('.copy');
    const { listMeetings } = await import('./lib/history.js');
    return {
      count: turns.childElementCount, flagged: turns.lastChild.querySelector('.tag').checkVisibility(),
      recovery: probe.recovery, reading: line.querySelector('p').textContent,
      canCopy: Boolean(copy?.checkVisibility() && !copy.disabled),
      saved: (await listMeetings())[0].turns.map(turn => turn.text),
    };
  }, followUp);
  assert.deepEqual(next, {
    count: 2, flagged: true, recovery: { ja: '確認しました。' },
    reading: 'Reading unavailable', canCopy: false, saved: [prefix + correction, followUp],
  });
  await panel(stopMeeting);
});

test('Suggest preserves a saved caption and Stop cancels only the unfinished pronunciation', { timeout: 35000 }, async t => {
  const { panel } = await openAudioTab(t, 'https://meet.google.com/abc-defg-hij');
  const caption = { translation: 'Any questions?', sourceLanguage: 'ja', addressed: false, reason: '', reply: null };
  const reply = { ja: '今はありません。', en: 'None right now.', romaji: '' };
  await panel(startMeeting, { source: 'meet', notes, answer: caption });
  const manual = await panel(async (until, { caption, reply }) => {
    const probe = window.liveProbe;
    document.getElementById('settings').click();
    document.getElementById('previews').click();
    document.getElementById('save-settings').click();
    await until(() => !document.getElementById('settings-dialog').open, 'disable translation previews');
    probe.send('a', 'input_audio_buffer.committed');
    probe.send('a', 'conversation.item.input_audio_transcription.delta', { delta: '質問' });
    await until(() => document.querySelector('#turns .original')?.textContent === '質問', 'the draft transcript');
    probe.send('a', 'conversation.item.input_audio_transcription.completed', { transcript: '質問はありますか？' });
    await until(() => document.querySelector('#turns .translation')?.textContent === caption.translation,
      'the confirmed caption');
    const card = document.querySelector('#turns article');
    probe.answer = { translation: 'Replacement', sourceLanguage: 'mul', addressed: true, reason: 'Changed', reply };
    probe.holdReading = true;
    card.querySelector('button').click();
    await until(() => probe.recovery, 'reading recovery');
    return {
      previewRequested: Boolean(probe.preview),
      flagged: card.querySelector('.tag').checkVisibility(),
      language: card.querySelector('.source-language').innerText,
      translation: card.querySelector('.translation').innerText,
      suggestion: document.querySelector('#reply [data-field=ja] p')?.innerText,
      recovery: probe.recovery,
    };
  }, { caption, reply });
  assert.deepEqual(manual, {
    previewRequested: false, flagged: false, language: 'JA', translation: caption.translation,
    suggestion: reply.ja, recovery: { ja: reply.ja },
  });
  await panel(stopMeeting);
  const saved = await panel(async () => {
    const { listMeetings } = await import('./lib/history.js');
    return { aborted: window.liveProbe.readingAborted, turns: (await listMeetings())[0].turns };
  });
  assert.equal(saved.aborted, true);
  assert.equal(saved.turns.length, 1);
  assert.equal(saved.turns[0].translation, caption.translation);
  assert.equal(saved.turns[0].addressed, false);
  assert.equal(saved.turns[0].sourceLanguage, 'ja');
  assert.deepEqual(saved.turns[0].reply, reply);
});

test('Meet keeps one anonymous color per participant across tile moves, delayed captions and history', { timeout: 35000 }, async t => {
  const { page, panel } = await openAudioTab(t, 'https://meet.google.com/abc-defg-hij');
  await page.evaluate(() => {
    document.title = 'Meet - Sprint review';
    document.body.innerHTML = `
      <div data-participant-id="device-alpha" data-is-speaking="true">Private name A</div>
      <div data-participant-id="device-beta"><span data-speaking="false">Private name B</span></div>
      <div data-participant-id="device-alpha" data-speaking="true" id="duplicate">Duplicate</div>
      <div data-participant-id="device-me" data-is-self="true" data-speaking="true">Self</div>
      <div data-participant-id="device-hidden" hidden data-speaking="true">Hidden</div>
      <div data-participant-id="device-muted" data-muted="true" data-speaking="true">Muted</div>
      <div data-participant-id="device-share" data-is-presentation="true" data-speaking="true">Screen</div>`;
  });
  const captions = [
    ['こんにちは。', 'Hello.'], ['先週はどうでしたか？', 'How was last week?'],
    ['順調でした。', 'It went well.'], ['はい。', 'Yes.'],
  ];
  await panel(startMeeting, { source: 'meet', notes, previews: { 'こんにちは': 'Hello' } });
  const waitFor = number => panel(async (until, number) => {
    const label = number ? 'Speaker ' + number : 'Google Meet audio';
    await until(() => document.querySelector('#origin').textContent === label, label);
  }, number);
  const finish = i => panel(async (until, [i, transcript, translation]) => {
    const { send } = window.liveProbe;
    window.liveProbe.answer = { sourceLanguage: 'ja', reading: '', addressed: false, reason: '', reply: null, translation };
    if (i) send('item' + i, 'input_audio_buffer.committed');
    send('item' + i, 'conversation.item.input_audio_transcription.completed', { transcript });
    await until(() => document.querySelector('#turns article:last-child .translation')?.innerText === translation,
      'the completed caption');
  }, [i, ...captions[i]]);
  await waitFor(1);
  await panel(async until => {
    const { send } = window.liveProbe;
    send('item0', 'input_audio_buffer.committed');
    send('item0', 'conversation.item.input_audio_transcription.delta', { delta: 'こんにちは' });
    await until(() => document.querySelector('#turns .speaker-badge')?.innerText === 'Speaker 1', 'preview speaker');
  });
  await page.evaluate(() => {
    document.querySelector('#duplicate').remove();
    document.querySelector('[data-participant-id="device-alpha"]').remove();
    document.querySelector('span').dataset.speaking = 'true';
  });
  await waitFor(2);
  await finish(0);
  await finish(1);
  await page.evaluate(() => {
    document.querySelector('span').dataset.speaking = 'false';
    document.body.insertAdjacentHTML('beforeend', '<div data-requested-participant-id="device-alpha"><b aria-label="Speaking">A</b></div>');
  });
  await waitFor(1);
  await finish(2);
  await page.evaluate(() => { document.querySelector('span').dataset.speaking = 'true'; });
  await waitFor(null);
  await finish(3);
  const result = await panel(async until => {
    const { listMeetings } = await import('./lib/history.js');
    await until(async () => (await listMeetings())[0]?.turns.length === 4, 'encrypted archive');
    const cards = selector => Array.from(document.querySelectorAll(selector + ' article'), card => {
      const badge = card.querySelector('.speaker-badge');
      return badge ? [badge.innerText, getComputedStyle(badge).backgroundColor] : null;
    });
    const live = cards('#turns');
    const title = document.querySelector('#feed-title').innerText;
    const { body, session, preview } = window.liveProbe;
    const archive = (await listMeetings())[0];
    document.querySelector('#stop').click();
    document.querySelector('#back').click();
    document.querySelector('#history-open').click();
    await until(() => document.querySelector('.history-item'), 'history list');
    document.querySelector('.history-item').click();
    return { live, title, sent: JSON.stringify([body.input, session, preview]), archive,
      saved: cards('#history-turns'), cleared: !document.querySelector('#feed-title').title };
  });
  assert.equal(result.title, 'Sprint review');
  assert.equal(result.archive.title, result.title);
  assert.equal(result.cleared, true);
  assert.doesNotMatch(result.sent, /Sprint review|speaker|Private name|device-|abc-defg-hij/i);
  assert.doesNotMatch(JSON.stringify(result.archive), /Private name|device-|abc-defg-hij/);
  assert.deepEqual(result.live.map(b => b?.[0]), ['Speaker 1', 'Speaker 2', 'Speaker 1', undefined]);
  assert.equal(result.live[0][1], result.live[2][1]);
  assert.notEqual(result.live[0][1], result.live[1][1]);
  assert.deepEqual(result.live, result.saved);
});

test('Meet follows language changes in one session while keeping Spanish captions and Japanese replies', { timeout: 35000 }, async t => {
  const { panel } = await openAudioTab(t, 'https://meet.google.com/abc-defg-hij');
  const reply = { es: 'Está en revisión.', ja: 'レビュー中です。', romaji: 'Rebyū chū desu.' };
  const question = 'Mina, how is the ticket going?';
  const turns = [
    { text: '始めましょう。', sourceLanguage: 'ja', translation: 'Empecemos.', reading: 'Hajimemashō.' },
    { text: question, sourceLanguage: 'en', translation: 'Mina, ¿cómo va el ticket?', reading: question, reply },
    { text: 'ありがとうございます。', sourceLanguage: 'ja', translation: 'Gracias.', reading: 'Arigatō gozaimasu.' },
    { text: '次の手順は in the notes.', sourceLanguage: 'mul', translation: 'Los siguientes pasos están en las notas.' },
    { text: 'Hasta mañana.', sourceLanguage: 'es', translation: 'Hasta mañana.', reading: 'Hasta manana.' },
  ];
  await panel(startMeeting, { source: 'meet', target: 'es', notes, previews: { 'Mina, how': 'Mina, ¿cómo' } });
  const result = await panel(async (until, turns) => {
    const probe = window.liveProbe;
    const { channel, session, send } = probe;
    const get = id => document.getElementById(id);
    get('settings').click();
    get('show-japanese').click();
    get('show-romaji').click();
    get('save-settings').click();
    await until(() => !get('settings-dialog').open, 'caption preferences');
    const feed = get('turns');
    for (const [index, { text, reply, ...caption }] of turns.entries()) {
      probe.answer = { reading: '', ...caption, addressed: Boolean(reply), reply: reply ?? null,
        reason: reply ? 'They called you by name.' : '' };
      const id = 'speech-' + index;
      send(id, 'input_audio_buffer.committed');
      if (index === 1) {
        send(id, 'conversation.item.input_audio_transcription.delta', { delta: 'Mina, how' });
        await until(() => feed.querySelector('.streaming')?.innerText === 'Mina, ¿cómo', 'the English preview');
      }
      send(id, 'conversation.item.input_audio_transcription.completed', { transcript: text });
      await until(() => feed.childElementCount === index + 1 &&
        feed.lastChild.querySelector('.translation').innerText === caption.translation, 'the Spanish caption for ' + id);
    }
    return {
      connected: probe.session === session && probe.channel === channel && channel.readyState === 'open',
      pair: get('pair').textContent, preview: probe.preview,
      cards: Array.from(feed.children, card => [
        card.querySelector('.source-language').innerText, card.querySelector('.translation').lang,
        card.querySelector('.original').checkVisibility(), card.querySelector('.reading').textContent,
        card.querySelector('.tag').checkVisibility(),
      ]),
      reply: Array.from(get('reply').querySelectorAll('p'), line => line.innerText),
    };
  }, turns);
  assert.ok(result.connected);
  assert.equal(result.pair, 'Auto → ES');
  assert.deepEqual(result.preview, { text: 'Mina, how', history: [turns[0].text] });
  assert.deepEqual(result.cards, [
    ['JA', 'es', true, turns[0].reading, false],
    ['EN', 'es', true, '', true],
    ['JA', 'es', true, turns[2].reading, false],
    ['MIX', 'es', true, '', false],
    ['ES', 'es', false, '', false],
  ]);
  assert.deepEqual(result.reply, [reply.es, reply.romaji, reply.ja]);
  await panel(stopMeeting);
});
