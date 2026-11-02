import { test } from 'vitest';
import assert from 'node:assert';
import { Vad, type CutEvent } from '../src/shared/vad';

type Level = number | ((t: number) => number);
// Drive the VAD with a level timeline: [[rms, durationMs], ...]. Returns emitted events with timestamps.
function run(vad: Vad, timeline: [Level, number][], frameMs = 50) {
  const events: (CutEvent & { t: number })[] = [];
  let t = 0;
  for (const [rms, dur] of timeline) {
    for (let x = 0; x < dur; x += frameMs) {
      t += frameMs;
      const ev = vad.feed(typeof rms === 'function' ? rms(t) : rms, t);
      if (ev) events.push({ ...ev, t });
    }
  }
  return events;
}

const speech = (t: number) => 0.05 + 0.03 * Math.sin(t / 37); // fluctuating voice level

test('normal sentence then pause -> one kept utterance ~800ms after speech stops', () => {
  const ev = run(new Vad(), [[0.002, 1000], [speech, 3000], [0.002, 1500]]);
  assert.strictEqual(ev.length, 1);
  assert.deepStrictEqual([ev[0].keep, ev[0].reason], [true, 'pause']);
  assert.ok(ev[0].t > 4000 + 750 && ev[0].t < 4000 + 950, String(ev[0].t));
});

test('quiet speaker on a quiet line is still detected (adaptive threshold)', () => {
  const quiet = (t: number) => 0.012 + 0.004 * Math.sin(t / 29); // would be missed by a fixed 0.012 threshold half the time
  const ev = run(new Vad(), [[0.0008, 3000], [quiet, 2500], [0.0008, 1200]]);
  assert.strictEqual(ev.filter((e) => e.keep).length, 1);
});

test('short pause inside a sentence does not split it', () => {
  const ev = run(new Vad(), [[0.002, 500], [speech, 1500], [0.002, 500], [speech, 1500], [0.002, 1200]]);
  assert.strictEqual(ev.filter((e) => e.keep).length, 1);
});

test('isolated clicks / key taps are not speech', () => {
  const taps: [Level, number][] = [];
  for (let i = 0; i < 40; i++) taps.push([0.2, 50], [0.002, 300]);
  const ev = run(new Vad(), [[0.002, 500], ...taps]);
  assert.strictEqual(ev.filter((e) => e.keep).length, 0);
});

test('constant fan/hum gets absorbed into the noise floor', () => {
  const vad = new Vad();
  const ev = run(vad, [[0.002, 1000], [0.03, 60000]]);
  const kept = ev.filter((e) => e.keep);
  assert.ok(kept.length <= 2, 'only the first seconds of hum may slip through, got ' + kept.length);
  assert.ok(!vad.voiced, 'hum should no longer count as speech');
  // ...and real speech over the hum is still detected afterwards
  const ev2 = run(vad, [[(t: number) => Math.hypot(0.03, 0.09 + 0.04 * Math.sin(t / 180)), 2500], [0.03, 1200]]); // voice ~2-4x louder than the fan
  assert.ok(ev2.some((e) => e.keep));
});

test('long monologue is split at a short gap after softMax, not mid-word', () => {
  const tl: [Level, number][] = [[0.002, 200]];
  for (let i = 0; i < 12; i++) tl.push([speech, 2400], [0.002, 200]); // ~31 s, 200 ms breaths
  const ev = run(new Vad(), tl).filter((e) => e.keep);
  assert.ok(ev.length >= 1);
  assert.strictEqual(ev[0].reason, 'soft-max');
});

test('silence only -> recorder restarts, nothing kept', () => {
  const ev = run(new Vad(), [[0.001, 20000]]);
  assert.ok(ev.length >= 2 && ev.every((e) => !e.keep));
});

test('time since last speech survives the utterance cut (end-of-turn logic depends on it)', () => {
  const vad = new Vad();
  const ev = run(vad, [[0.002, 500], [speech, 1500], [0.002, 1000]]);
  assert.strictEqual(ev.length, 1);
  assert.ok(Number.isFinite(vad.lastVoice));
  assert.ok(!vad.isSpeaking(3000 + 50) && vad.isSpeaking(2000 + 700));
});
