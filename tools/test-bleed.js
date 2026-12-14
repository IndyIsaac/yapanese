'use strict';

/**
 * Speaker bleed: without headphones the microphone hears the call coming out
 * of the laptop's speakers, and those words come back as "Me". These tests
 * build the two streams from synthetic speech-like signals — the call on the
 * loopback, an attenuated, slightly delayed copy of it on the mic — and check
 * that bleed is dropped while the person's own voice survives, including when
 * they talk over the call.
 *
 *   node tools/test-bleed.js
 */

const assert = require('node:assert/strict');
const { createLevels, dropBleed, splitBleed } = require('../src/main/bleed');

let failed = 0;
function test(name, fn) {
  try { fn(); console.log('ok  ', name); }
  catch (err) { failed++; console.log('FAIL', name, '\n     ', err.message); }
}

const SR = 16000;

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32 - 0.5; };
}

/** Noise shaped by a syllable-rate envelope: loud and quiet in turn, like speech. */
function speech(seconds, seed, rms) {
  const r = rng(seed);
  const out = new Float32Array(Math.round(seconds * SR));
  const rate = 3 + (seed % 3);
  for (let i = 0; i < out.length; i++) {
    const t = i / SR;
    const env = Math.max(0, Math.sin(2 * Math.PI * rate * t + seed)) ** 2;
    out[i] = r() * env;
  }
  let p = 0;
  for (const v of out) p += v * v;
  const g = rms / Math.sqrt(p / out.length);
  for (let i = 0; i < out.length; i++) out[i] *= g;
  return out;
}

function mixInto(target, source, atSeconds, gain = 1) {
  const o = Math.round(atSeconds * SR);
  for (let i = 0; i < source.length && o + i < target.length; i++) target[o + i] += source[i] * gain;
}

function noise(seconds, seed, rms) {
  const r = rng(seed);
  const out = new Float32Array(Math.round(seconds * SR));
  for (let i = 0; i < out.length; i++) out[i] = r() * rms * Math.sqrt(12);
  return out;
}

function pcm(samples) {
  const b = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), i * 2);
  return b;
}

/** Hand the streams over in 4-second segments, the way the capture window does. */
function levelsOf(samples, skip = () => false) {
  const levels = createLevels();
  for (let s = 0; s < samples.length; s += 4 * SR) {
    if (skip(s / SR)) continue;
    levels.add({ offsetMs: (s / SR) * 1000, pcm: pcm(samples.subarray(s, s + 4 * SR)), sampleRate: SR });
  }
  return levels;
}

const SECONDS = 44;
const BLEED_GAIN = 0.015;        // the mic hears the speakers about 36 dB down
const DELAY = Math.round(0.04 * SR);

/** The call plays for the first 30 seconds. */
function callAudio(seconds = 30) {
  const loop = new Float32Array(SECONDS * SR);
  mixInto(loop, speech(seconds, 7, 0.08), 0);
  return loop;
}

/** What the laptop mic picks up: room noise, plus the speakers unless on headphones. */
function micAudio(loop, { headphones = false } = {}) {
  const mic = noise(SECONDS, 99, 0.0004);
  if (!headphones) for (let i = DELAY; i < mic.length; i++) mic[i] += loop[i - DELAY] * BLEED_GAIN;
  return mic;
}

const me = (startMs, endMs, text = 'something') => ({ startMs, endMs, text, speaker: 'Me' });
const them = (startMs, endMs, text = 'the call') => ({ startMs, endMs, text, speaker: 'Them' });
const kept = (lines) => lines.map((l) => `${l.speaker}@${l.startMs}`);

test('a Me line that is only the call heard through the speakers is dropped', () => {
  const loop = callAudio();
  const mic = micAudio(loop);
  const lines = [them(5000, 8000), me(5040, 8040, 'garbled copy of the call')];
  assert.deepEqual(kept(dropBleed(lines, levelsOf(mic), levelsOf(loop))), ['Them@5000']);
});

test('splitBleed returns the dropped lines too, so they can be listed', () => {
  const loop = callAudio();
  const mic = micAudio(loop);
  const lines = [them(5000, 8000), me(5040, 8040, 'garbled copy of the call')];
  const { kept: k, dropped } = splitBleed(lines, levelsOf(mic), levelsOf(loop));
  assert.deepEqual(kept(k), ['Them@5000']);
  assert.deepEqual(dropped.map((l) => l.text), ['garbled copy of the call']);
});

test('every bleed line across the call is dropped, short ones too', () => {
  const loop = callAudio();
  const mic = micAudio(loop);
  const lines = [me(1000, 3500), me(9000, 9600, 'Okay.'), me(14000, 17000), me(21000, 22000), me(26000, 29500)];
  assert.deepEqual(kept(dropBleed(lines, levelsOf(mic), levelsOf(loop))), []);
});

test('my own voice while the call is quiet is kept', () => {
  const loop = callAudio();
  const mic = micAudio(loop);
  mixInto(mic, speech(3, 21, 0.02), 33);   // quieter than the call, but nobody else is talking
  const lines = [me(33000, 36000, 'my reply')];
  assert.deepEqual(kept(dropBleed(lines, levelsOf(mic), levelsOf(loop))), ['Me@33000']);
});

test('my own voice over the call (double-talk) is kept', () => {
  const loop = callAudio();
  const mic = micAudio(loop);
  // About 15 dB above the bleed underneath it.
  mixInto(mic, speech(3, 22, 0.08 * BLEED_GAIN * 5.6), 12);
  const lines = [me(12000, 15000, 'talking over them'), me(20000, 23000, 'bleed')];
  assert.deepEqual(kept(dropBleed(lines, levelsOf(mic), levelsOf(loop))), ['Me@12000']);
});

test('a reply that starts as the call ends is kept', () => {
  const loop = callAudio();
  const mic = micAudio(loop);
  mixInto(mic, speech(3, 23, 0.01), 29.5);
  const lines = [me(29500, 32500, 'starting before they finish')];
  assert.deepEqual(kept(dropBleed(lines, levelsOf(mic), levelsOf(loop))), ['Me@29500']);
});

test('with headphones, speech over the call is kept', () => {
  const loop = callAudio();
  const mic = micAudio(loop, { headphones: true });
  mixInto(mic, speech(3, 24, 0.004), 12);   // a quiet voice: no bleed to stand out from
  const lines = [me(12000, 15000), me(33000, 34000)];
  assert.deepEqual(kept(dropBleed(lines, levelsOf(mic), levelsOf(loop))), ['Me@12000', 'Me@33000']);
});

test('too little of the call heard to judge the coupling: nothing is dropped', () => {
  const loop = callAudio(4);
  const mic = micAudio(loop);
  const lines = [me(1000, 3500, 'bleed, but too early to tell')];
  assert.deepEqual(kept(dropBleed(lines, levelsOf(mic), levelsOf(loop))), ['Me@1000']);
});

test('a Me line over call audio that has not arrived yet is kept for now', () => {
  const loop = callAudio();
  const mic = micAudio(loop);
  const lines = [me(25000, 27000)];
  const lateLoop = levelsOf(loop, (at) => at >= 24);
  assert.deepEqual(kept(dropBleed(lines, levelsOf(mic), lateLoop)), ['Me@25000']);
  assert.deepEqual(kept(dropBleed(lines, levelsOf(mic), levelsOf(loop))), [], 'and dropped once it has');
});

test('a Me line with no mic audio behind it is kept', () => {
  const loop = callAudio();
  const mic = micAudio(loop);
  const lines = [me(17000, 19000)];
  assert.deepEqual(kept(dropBleed(lines, levelsOf(mic, (at) => at >= 16 && at < 20), levelsOf(loop))), ['Me@17000']);
});

test('without any call audio every line is kept', () => {
  const mic = noise(SECONDS, 5, 0.0004);
  mixInto(mic, speech(5, 25, 0.02), 3);
  const lines = [me(3000, 8000)];
  assert.deepEqual(kept(dropBleed(lines, levelsOf(mic), createLevels())), ['Me@3000']);
});

// ------------------------------------------------------- longer meetings
// Two minutes of call. The capture window hands over every stretch of both
// streams — audio worth transcribing, or only its levels when it is too quiet
// (peak under 0.01) — so the levels cover quiet mic time too.

const LONG = 120;
const PEAK_GATE = 0.01;

function longCall() {
  const loop = new Float32Array(LONG * SR);
  mixInto(loop, speech(LONG, 7, 0.08), 0);
  return loop;
}

/** Mic: room noise plus the call at gainAt(seconds) (0 = headphones). */
function longMic(loop, gainAt) {
  const mic = noise(LONG, 99, 0.0004);
  for (let i = DELAY; i < mic.length; i++) mic[i] += loop[i - DELAY] * gainAt((i - DELAY) / SR);
  return mic;
}

/** The renderer's split: which 4 s segments are sent for transcription. */
function sentSegments(samples) {
  const sent = [];
  for (let s = 0; s < samples.length; s += 4 * SR) {
    let peak = 0;
    for (const v of samples.subarray(s, s + 4 * SR)) peak = Math.max(peak, Math.abs(v));
    if (peak >= PEAK_GATE) sent.push(s / SR);
  }
  return sent;
}

const INTERJECTIONS = [10, 30, 50, 70, 90, 110];
function interject(mic, rms, at = INTERJECTIONS) {
  return at.map((t, k) => { mixInto(mic, speech(3, 20 + k, rms), t + 0.5); return me((t + 0.5) * 1000, (t + 3.5) * 1000, 'mine'); });
}

for (const [name, gain, sentExpected] of [
  ['headphones', 0, 'only my interjections'],
  ['speakers too quiet for the bleed to pass the peak gate', 0.003, 'only my interjections'],
  ['bleed at -36 dB', 0.015, 'everything'],
  ['bleed at -28 dB', 0.04, 'everything'],
]) {
  test(`my voice over the call is kept: ${name} (${sentExpected} sent)`, () => {
    const loop = longCall();
    const mic = longMic(loop, () => gain);
    const mine = interject(mic, 0.02);   // -34 dBFS, an ordinary voice
    if (gain <= 0.003) {
      // The gate really does hold back the quiet stretches here: the coupling
      // has to come from levels, not from audio that was transcribed.
      assert.ok(sentSegments(mic).length <= INTERJECTIONS.length * 2, 'quiet mic stretches are not transcribed');
    }
    const bled = gain >= 0.015 ? [me(20500, 23500), me(60500, 63500), me(100500, 103500)] : [];
    const out = dropBleed([...mine, ...bled], levelsOf(mic), levelsOf(loop));
    assert.deepEqual(kept(out), kept(mine));
  });
}

test('talking over the call a third of the time does not turn my voice into "the coupling"', () => {
  const loop = longCall();
  const mic = longMic(loop, () => 0.015);
  const at = [];
  for (let t = 3; t < LONG - 9; t += 9) at.push(t);   // 3 s of every 9, for the whole call
  const mine = interject(mic, 0.02, at);
  const bled = [me(7500, 10500), me(34500, 37500), me(61500, 64500), me(88500, 91500), me(106500, 109500)];
  const out = dropBleed([...mine, ...bled], levelsOf(mic), levelsOf(loop));
  assert.deepEqual(kept(out), kept(mine));
});

// Through the speakers a back-channelling voice needs ~16 dB over the bleed
// (the coupling is capped by the 200 ms pieces plus their allowance); 18 dB here.
for (const [name, gain, rms] of [['with headphones', 0, 0.02], ['through the speakers, 18 dB over the bleed', 0.015, 0.08 * 0.015 * 8]]) {
  test(`back-channelling ("yeah", "right": 1 s every 4 s) over a long monologue is kept, ${name}`, () => {
    const loop = longCall();
    const mic = longMic(loop, () => gain);
    const mine = [];
    for (let t = 1, k = 0; t < LONG - 3; t += 4, k++) {
      mixInto(mic, speech(1, 40 + k, rms), t + 0.5);
      mine.push(me((t + 0.5) * 1000, (t + 1.5) * 1000, 'yeah'));
    }
    const out = dropBleed(mine, levelsOf(mic), levelsOf(loop));
    assert.ok(out.length >= Math.ceil(mine.length * 0.85), `kept ${out.length} of ${mine.length}`);
  });
}

test('speaker volume turned up mid-meeting: bleed after the change is still dropped', () => {
  const loop = longCall();
  const mic = longMic(loop, (t) => (t < 60 ? 0.008 : 0.06));   // +17 dB at one minute
  const bled = [me(20500, 23500), me(40500, 43500), me(80500, 83500), me(100500, 103500), me(110500, 113500)];
  assert.deepEqual(kept(dropBleed(bled, levelsOf(mic), levelsOf(loop))), []);
});

test('speaker volume turned down mid-meeting: my quieter voice after the change is kept', () => {
  const loop = longCall();
  const mic = longMic(loop, (t) => (t < 60 ? 0.06 : 0.006));   // -20 dB at one minute
  const mine = interject(mic, 0.006, [80, 95, 110]);   // well above the new bleed, below the old
  const bled = [me(20500, 23500), me(40500, 43500), me(100500, 103500)];
  assert.deepEqual(kept(dropBleed([...mine, ...bled], levelsOf(mic), levelsOf(loop))), kept(mine));
});

test('headphones plugged in halfway: bleed before is dropped, my voice after is kept', () => {
  const loop = longCall();
  const mic = longMic(loop, (t) => (t < 60 ? 0.04 : 0));
  const mine = interject(mic, 0.004, [75, 90, 105]);   // quiet, but nothing else on the mic
  const bled = [me(20500, 23500), me(40500, 43500)];
  assert.deepEqual(kept(dropBleed([...mine, ...bled], levelsOf(mic), levelsOf(loop))), kept(mine));
});

test('with too little call nearby, a line is judged by the coupling of the whole meeting', () => {
  const loop = new Float32Array(LONG * SR);
  mixInto(loop, speech(6, 7, 0.08), 0);      // a few seconds of call at the start...
  mixInto(loop, speech(60, 8, 0.08), 60);    // ...then nothing until the second minute
  const mic = longMic(loop, () => 0.015);
  const bled = [me(1000, 5000, 'bleed with only 6 s of call nearby'), me(80500, 83500)];
  assert.deepEqual(kept(dropBleed(bled, levelsOf(mic), levelsOf(loop))), []);
});

test('a line without word timings is judged on its loudest stretch', () => {
  const loop = callAudio();
  const mic = micAudio(loop);
  // Qwen gives one line for a whole 10 s segment: 2 s of my voice (15 dB
  // above the bleed, as in the double-talk test) and 8 s of bleed around it.
  // Averaged over the 10 s it would be only ~8 dB above.
  mixInto(mic, speech(2, 26, 0.08 * BLEED_GAIN * 5.6), 14);
  const mine = { ...me(10000, 20000, 'one line for the whole segment'), untimed: true };
  const bledOnly = { ...me(20000, 30000, 'bleed for a whole segment'), untimed: true };
  assert.deepEqual(kept(dropBleed([mine, bledOnly], levelsOf(mic), levelsOf(loop))), ['Me@10000']);
});

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
