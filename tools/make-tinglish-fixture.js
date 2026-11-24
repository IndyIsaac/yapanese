'use strict';

/**
 * How to make the Tinglish fixture (Thai + English mixed in one voice)
 *
 *   1. Record yourself talking the way you really do, Thai with English words
 *      mixed in, a few minutes, with a breath between thoughts. The Windows
 *      Voice Recorder app is fine; it saves an .m4a.
 *   2. Draft:  node tools/make-tinglish-fixture.js draft "<recording.m4a>" <workDir>
 *      This cuts the recording at pauses into clips of about 3-12 s and has the
 *      app's Qwen engine write a first guess. Heavy (GPU): run when the machine is free.
 *      Output: <workDir>/clips/001.wav ... and <workDir>/transcript.tsv
 *   3. Correct <workDir>/transcript.tsv in Notepad: fix the last column only
 *      (Thai in Thai script, English words in English letters). Delete a row,
 *      and its clip is ignored, to drop a bad clip. Keep the tabs.
 *   4. Build:  node tools/make-tinglish-fixture.js build <workDir> [--out tools/fixtures/tinglish]
 *      Checks every clip exists and has text, then writes the set bench-thai reads
 *      (<out>/manifest.json + <out>/clips/).
 *   5. Bench:  node tools/bench-thai.js run <benchWorkDir> --sets tinglish --engines app:th-en
 *      (reports CER and how many English words stayed English).
 *
 * The recording and clips are personal audio: do not commit them.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const MIN_CLIP_SEC = 3;
const MAX_CLIP_SEC = 12;     // look for a pause by here...
const HARD_MAX_SEC = 15;     // ...and never go beyond this
const MIN_PAUSE_SEC = 0.5;   // shorter silences are commas, not cut points
const FRAME_SEC = 0.02;

// ------------------------------------------------------------ pure parts

/**
 * Split a mono sample array at pauses. Returns contiguous
 * [{ startSec, endSec }] covering the speech. Each clip ends at the middle of
 * the first pause (>= MIN_PAUSE_SEC) that comes once it is MIN_CLIP_SEC long;
 * if no pause arrives by MAX_CLIP_SEC it takes the quietest moment before
 * HARD_MAX_SEC. A short remainder joins the previous clip when that keeps it
 * within HARD_MAX_SEC.
 */
function splitAtPauses(samples, rate, { minPauseSec = MIN_PAUSE_SEC } = {}) {
  const frame = Math.max(1, Math.round(rate * FRAME_SEC));
  const nFrames = Math.floor(samples.length / frame);
  const rms = new Float32Array(nFrames);
  for (let f = 0; f < nFrames; f++) {
    let s = 0;
    for (let i = f * frame; i < (f + 1) * frame; i++) s += samples[i] * samples[i];
    rms[f] = Math.sqrt(s / frame);
  }
  if (!nFrames) return [];
  // Adaptive threshold between the noise floor and the speech level.
  const sorted = Float32Array.from(rms).sort();
  const floor = sorted[Math.floor(nFrames * 0.1)];
  const level = sorted[Math.floor(nFrames * 0.9)];
  if (level < 0.003) return [];   // nothing but silence
  const thr = floor + 0.1 * (level - floor);
  const quiet = (f) => rms[f] <= thr;

  const sec = (f) => f * FRAME_SEC;
  const frames = (s) => Math.round(s / FRAME_SEC);

  // Pauses: runs of quiet frames at least minPauseSec long, as [first, last].
  const pauses = [];
  for (let f = 0; f < nFrames;) {
    if (!quiet(f)) { f++; continue; }
    let e = f;
    while (e + 1 < nFrames && quiet(e + 1)) e++;
    if ((e - f + 1) * FRAME_SEC >= minPauseSec - 1e-9) pauses.push({ a: f, b: e, mid: Math.floor((f + e) / 2) });
    f = e + 1;
  }

  const out = [];
  let s = 0;
  const bounds = [];
  for (;;) {
    const lo = s + frames(MIN_CLIP_SEC);
    const hard = s + frames(HARD_MAX_SEC);
    if (nFrames - s <= frames(MIN_CLIP_SEC)) break;
    const p = pauses.find((x) => x.mid >= lo && x.mid <= Math.min(hard, nFrames - 1) && x.mid <= s + frames(MAX_CLIP_SEC));
    let cut = null;
    if (p) cut = p.mid;
    else if (nFrames - s > frames(HARD_MAX_SEC)) {
      let best = Infinity;
      for (let f = s + frames(MAX_CLIP_SEC - 3); f <= hard; f++) if (rms[f] < best) { best = rms[f]; cut = f; }
    } else break;
    bounds.push(cut);
    s = cut;
  }
  let from = 0;
  for (const b of [...bounds, nFrames]) { out.push({ a: from, b }); from = b; }

  // Trim silence-only clips and merge a too-short tail into its neighbour.
  const clips = out.filter((c) => { for (let f = c.a; f < c.b; f++) if (!quiet(f)) return true; return false; });
  if (clips.length > 1) {
    const last = clips[clips.length - 1];
    const prev = clips[clips.length - 2];
    if (sec(last.b - last.a) < MIN_CLIP_SEC && sec(last.b - prev.a) <= HARD_MAX_SEC && prev.b === last.a) {
      prev.b = last.b;
      clips.pop();
    }
  }
  // A short first clip joins the next one (a lone "okay" is not a test clip).
  while (clips.length > 1 && sec(clips[0].b - clips[0].a) < MIN_CLIP_SEC && sec(clips[1].b - clips[0].a) <= HARD_MAX_SEC && clips[0].b === clips[1].a) {
    clips[1].a = clips[0].a;
    clips.shift();
  }
  return clips.map((c) => ({ startSec: round2(sec(c.a)), endSec: round2(c.b === nFrames ? samples.length / rate : sec(c.b)) }));
}

const round2 = (x) => Math.round(x * 100) / 100;
const oneLine = (t) => String(t).replace(/[\t\r\n]+/g, ' ').trim();

/** transcript.tsv: clip <TAB> startSec <TAB> endSec <TAB> text */
function formatTranscript(rows) {
  return `${rows.map((r) => [r.clip, r.startSec, r.endSec, oneLine(r.text)].join('\t')).join('\n')}\n`;
}

function parseTranscript(text) {
  const rows = [];
  String(text).replace(/^\ufeff/, '').split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    const c = line.split('\t');
    const startSec = Number(c[1]);
    const endSec = Number(c[2]);
    if (c.length < 3 || c[1] === '' || c[2] === '' || !Number.isFinite(startSec) || !Number.isFinite(endSec)) {
      throw new Error(`transcript.tsv line ${i + 1}: expected clip<TAB>startSec<TAB>endSec<TAB>text`);
    }
    rows.push({ clip: c[0].trim(), startSec, endSec, text: c.slice(3).join(' ').trim() });
  });
  return rows;
}

/** Problems with the corrected transcript, as readable strings ([] when fine). */
function validateRows(rows, clipExists) {
  if (!rows.length) return ['transcript.tsv has no rows'];
  const errors = [];
  const seen = new Set();
  for (const r of rows) {
    if (seen.has(r.clip)) errors.push(`duplicate clip ${r.clip}`);
    seen.add(r.clip);
    if (!clipExists(r.clip)) errors.push(`clip ${r.clip}: clips/${r.clip}.wav is missing`);
    if (!r.text.trim()) errors.push(`clip ${r.clip}: text is empty`);
  }
  return errors;
}

/** The set in the layout bench-thai.js reads: [{ file, text, seconds }]. */
function buildManifest(rows) {
  return rows.map((r) => ({ file: `clips/${r.clip}.wav`, text: r.text, seconds: round2(r.endSec - r.startSec) }));
}

// ------------------------------------------------------------ audio + commands

function wavBytes(samples, rate) {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

function readWavSamples(file) {
  const b = fs.readFileSync(file);
  const at = b.indexOf('data') + 8;
  const n = (b.length - at) >> 1;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = b.readInt16LE(at + i * 2) / 32768;
  return out;
}

async function draft(recording, outDir) {
  fs.mkdirSync(path.join(outDir, 'clips'), { recursive: true });
  const full = path.join(outDir, 'recording-16k.wav');
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', recording, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', full]);
  const samples = readWavSamples(full);
  const clips = splitAtPauses(samples, 16000);
  if (!clips.length) throw new Error('no speech found in the recording');
  console.log(`${clips.length} clips from ${(samples.length / 16000 / 60).toFixed(1)} min`);

  const { createAppEngine } = require('./lib/app-engine');
  const engine = createAppEngine('app:th-en', { logPath: path.join(outDir, 'llama-server.log') });
  const rows = [];
  try {
    for (let i = 0; i < clips.length; i++) {
      const c = clips[i];
      const id = String(i + 1).padStart(3, '0');
      const file = path.join(outDir, 'clips', `${id}.wav`);
      fs.writeFileSync(file, wavBytes(samples.subarray(Math.round(c.startSec * 16000), Math.round(c.endSec * 16000)), 16000));
      let text = '';
      try { text = await engine.transcribe(file, c.endSec - c.startSec); } catch (e) { text = ''; console.error(`clip ${id}: ${e.message}`); }
      rows.push({ clip: id, startSec: c.startSec, endSec: c.endSec, text });
      console.log(`${id} ${c.startSec.toFixed(1)}-${c.endSec.toFixed(1)}s ${text.slice(0, 70)}`);
    }
  } finally {
    await engine.stop();
  }
  fs.writeFileSync(path.join(outDir, 'transcript.tsv'), formatTranscript(rows));
  console.log(`\nwrote ${path.join(outDir, 'transcript.tsv')}: correct the last column in Notepad, then run "build".`);
}

function build(workDir, outDir) {
  const rows = parseTranscript(fs.readFileSync(path.join(workDir, 'transcript.tsv'), 'utf8'));
  const problems = validateRows(rows, (id) => fs.existsSync(path.join(workDir, 'clips', `${id}.wav`)));
  if (problems.length) { console.error(`cannot build:\n  ${problems.join('\n  ')}`); process.exit(1); }
  fs.mkdirSync(path.join(outDir, 'clips'), { recursive: true });
  for (const r of rows) fs.copyFileSync(path.join(workDir, 'clips', `${r.clip}.wav`), path.join(outDir, 'clips', `${r.clip}.wav`));
  const manifest = buildManifest(rows);
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  const mins = manifest.reduce((s, m) => s + m.seconds, 0) / 60;
  console.log(`built ${manifest.length} clips (${mins.toFixed(1)} min) in ${outDir}`);
}

if (require.main === module) {
  const [cmd, a, b] = process.argv.slice(2);
  const outFlag = process.argv.indexOf('--out');
  const defaultOut = path.join(__dirname, 'fixtures', 'tinglish');
  if (cmd === 'draft' && a && b) draft(a, b).catch((e) => { console.error(e.message); process.exit(1); });
  else if (cmd === 'build' && a) build(a, outFlag > 0 ? process.argv[outFlag + 1] : defaultOut);
  else { console.error('usage: see the comment at the top of tools/make-tinglish-fixture.js'); process.exit(2); }
}

module.exports = { splitAtPauses, parseTranscript, formatTranscript, validateRows, buildManifest, wavBytes };
