'use strict';

/**
 * How often are the people on a call told apart correctly? Runs the real
 * voiceprint model over a fixture folder (WAV per line + manifest.json with
 * { file, speaker }), the way meeting mode does: live matching line by line,
 * then the final pass. Fails below the bar.
 *
 *   node tools/test-speakers-accuracy.js <fixtureDir> <titanet.onnx> [--codec] [--min 0.9]
 *
 * Fixtures: tools/make-meeting-fixture.ps1 (Windows voices) and
 * tools/make-libri-fixture.js (real people, from LibriSpeech).
 * --codec squeezes each line through Opus at 24 kbps first, like a video call.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const sherpa = require('sherpa-onnx-node');
const {
  createVoiceTracker, finalVoices, createEmbedder, MIN_VOICEPRINT_MS, WEAK_VOICEPRINT_MS,
} = require('../src/main/speakers');

const args = process.argv.slice(2);
const [dir, model] = args;
const codec = args.includes('--codec');
const min = Number(args[args.indexOf('--min') + 1]) || 0.9;
if (!dir || !model) {
  console.error('usage: node tools/test-speakers-accuracy.js <fixtureDir> <model.onnx> [--codec] [--min 0.9]');
  process.exit(2);
}

const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8').replace(/^﻿/, ''));

function load(file) {
  if (!codec) return sherpa.readWave(file, false).samples;
  const out = `${file}.codec.wav`;
  if (!fs.existsSync(out)) {
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', file, '-c:a', 'libopus', '-b:a', '24k', `${file}.ogg`]);
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', `${file}.ogg`, '-ar', '16000', '-ac', '1', out]);
  }
  return sherpa.readWave(out, false).samples;
}

/** Share of lines whose label maps to the right person (best one-to-one mapping). */
function accuracy(truth, labels) {
  const counts = new Map();
  truth.forEach((t, i) => { const k = `${labels[i]}\u0000${t}`; counts.set(k, (counts.get(k) || 0) + 1); });
  const pairs = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const usedL = new Set();
  const usedT = new Set();
  let right = 0;
  for (const [k, n] of pairs) {
    const [l, t] = k.split('\u0000');
    if (usedL.has(l) || usedT.has(t)) continue;
    usedL.add(l); usedT.add(t); right += n;
  }
  return right / truth.length;
}

const embedder = createEmbedder(model);
if (!embedder) { console.error('model could not be loaded'); process.exit(2); }

const tracker = createVoiceTracker();
const truth = [];
const live = [];
const prints = [];
const weak = [];
let short = 0;
const started = Date.now();
for (const m of manifest) {
  const samples = load(path.join(dir, m.file));
  truth.push(m.speaker);
  const ms = samples.length / 16;
  if (ms < MIN_VOICEPRINT_MS) { short++; live.push(null); prints.push(null); weak.push(false); continue; }
  const e = embedder.embed(samples);
  prints.push(e);
  weak.push(ms < WEAK_VOICEPRINT_MS);
  live.push(tracker.assign(e, { weak: ms < WEAK_VOICEPRINT_MS }));
}
const perLine = (Date.now() - started) / manifest.length;

// Short lines take the previous line's voice, as fillShortLines does in a meeting.
const fill = (ids) => ids.map((id, i) => id ?? ids.slice(0, i).reverse().find((x) => x != null) ?? ids.find((x) => x != null));
const liveIds = fill(live);

// The same end-of-meeting pass the app runs.
const final = finalVoices(prints.map((p, i) => ({ print: p, voice: live[i], weak: weak[i] })));
const finalIds = fill(final);

const people = new Set(truth).size;
const liveAcc = accuracy(truth, liveIds);
const finalAcc = accuracy(truth, finalIds);
console.log(`${path.basename(dir)}${codec ? ' (video-call codec)' : ''}: ${manifest.length} lines, ${people} people, ${short} too short to fingerprint, ${perLine.toFixed(0)} ms/line`);
console.log(`  live:  ${(liveAcc * 100).toFixed(0)}% right, ${new Set(liveIds).size} voices found`);
console.log(`  final: ${(finalAcc * 100).toFixed(0)}% right, ${new Set(finalIds).size} voices found`);
const ok = finalAcc >= min && new Set(finalIds).size === people;
console.log(ok ? 'PASS' : `FAIL: need ${(min * 100).toFixed(0)}% and ${people} voices`);
process.exit(ok ? 0 : 1);
