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
const { createLevels, dropBleed } = require('../src/main/bleed');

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

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
