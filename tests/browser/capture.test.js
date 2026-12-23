import assert from 'node:assert/strict';
import test from 'node:test';
import { openMeeting, playTone } from './helper.js';

test('captures synthetic tab audio after a toolbar click and stops on navigation', { timeout: 20000 }, async (t) => {
  const { meet, panel } = await openMeeting(t);
  const result = await panel(async () => {
    const { captureTab } = await import('./lib/capture.js');
    const probe = window.captureProbe = { peak: 0 };
    probe.capture = await captureTab({
      onLevel(level) { probe.peak = Math.max(probe.peak, level); },
      onEnd(reason) { probe.reason = reason; },
    });
    const { stream, audioContext } = probe.capture;
    const playback = audioContext.state;
    await audioContext.setSinkId({ type: 'none' });
    await audioContext.resume();
    return { tracks: stream.getTracks().map(track => track.kind), playback };
  });
  assert.deepEqual(result, { tracks: ['audio'], playback: 'running' });
  await playTone(meet, 0.0001);
  const level = await panel(async until => {
    await until(() => window.captureProbe.peak > 0, 'signal from the tab');
    return window.captureProbe.peak;
  });
  assert.ok(level > 0, 'The extension did not receive any audio samples');
  await meet.goto('https://example.com/');
  const final = await panel(async until => {
    const probe = window.captureProbe;
    await until(() => probe.reason, 'capture to end');
    return {
      track: probe.capture.stream.getTracks()[0].readyState,
      playback: probe.capture.audioContext.state,
      reason: probe.reason,
    };
  });
  assert.equal(final.track, 'ended');
  assert.equal(final.playback, 'closed');
  assert.match(final.reason, /Meet/);
});
