'use strict';

/**
 * Compare speech-to-text engines on the same audio, the way Yapanese uses them.
 *
 *   node tools/bench-asr.js prepare <LibriSpeech dir> <outDir> [--n 90]
 *   node tools/bench-asr.js run <outDir> --parakeet <modelDir> [--parakeet <modelDir> ...]
 *   node tools/bench-asr.js run <outDir> --engines app:en [--gate]
 *
 * prepare: picks n read-speech clips (2-15 s, many speakers) with their known
 *   text, and writes three versions of each: clean, "call" (Opus 24 kbps, like a
 *   video call) and "noisy" (pink noise underneath, like a fan or cafe). Also
 *   writes silence and noise-only clips, where any output is invented text.
 *   Needs ffmpeg on PATH.
 * run: Whisper through the app's own code path (src/main/whisper.js: whisper-cli,
 *   current model, balanced preset, voice detection on: a fresh process per
 *   clip, exactly like a dictation) against each Parakeet model, loaded once and
 *   kept in memory, as it would be in the app. --engines app:en runs the app's
 *   real engine layer instead (Parakeet, built from setup.paths() as the app
 *   does); --gate then prints PASS/FAIL for each English-mode gate (WER <= 2.0%
 *   clean, <= 2.5% call and noisy, 0 invented words) and exits 1 if any fails.
 *   Reports word error rate per
 *   condition, time per clip, and words invented over silence/noise.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const [cmd, ...rest] = process.argv.slice(2);

function words(t) {
  return String(t).toLowerCase().replace(/-/g, ' ').replace(/[^a-z0-9'\s]/g, ' ')
    .split(/\s+/).filter(Boolean);
}

/** Word-level edit distance. */
function errors(ref, hyp) {
  const r = words(ref);
  const h = words(hyp);
  let prev = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    const cur = [i];
    for (let j = 1; j <= h.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return { errors: prev[h.length], words: r.length };
}

function prepare(root, out, n) {
  const split = fs.readdirSync(root).find((d) => d.startsWith('dev-clean') || d.startsWith('test-clean'));
  const base = path.join(root, split);
  const pool = [];
  for (const spk of fs.readdirSync(base).sort()) {
    for (const ch of fs.readdirSync(path.join(base, spk)).sort()) {
      const dir = path.join(base, spk, ch);
      const trans = fs.readdirSync(dir).find((f) => f.endsWith('.trans.txt'));
      const lines = fs.readFileSync(path.join(dir, trans), 'utf8').split(/\r?\n/).filter(Boolean);
      // A few from every chapter, so many voices are covered.
      for (const line of lines.slice(0, 3)) {
        const id = line.slice(0, line.indexOf(' '));
        pool.push({ id, text: line.slice(id.length + 1), flac: path.join(dir, `${id}.flac`) });
      }
    }
  }
  fs.mkdirSync(out, { recursive: true });
  const items = [];
  for (const p of pool) {
    if (items.length >= n) break;
    const clean = path.join(out, `${p.id}.clean.wav`);
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', p.flac, '-ar', '16000', '-ac', '1', clean]);
    const secs = fs.statSync(clean).size / 32000;
    if (secs < 2 || secs > 15) { fs.rmSync(clean); continue; }
    const ogg = path.join(out, `${p.id}.ogg`);
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', clean, '-c:a', 'libopus', '-b:a', '24k', ogg]);
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', ogg, '-ar', '16000', '-ac', '1', path.join(out, `${p.id}.call.wav`)]);
    fs.rmSync(ogg);
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', clean, '-f', 'lavfi', '-i', 'anoisesrc=color=pink:amplitude=0.03:sample_rate=16000',
      '-filter_complex', '[0][1]amix=inputs=2:duration=first:normalize=0', '-ac', '1', path.join(out, `${p.id}.noisy.wav`)]);
    items.push({ id: p.id, text: p.text, seconds: secs });
  }
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '8', '-c:a', 'pcm_s16le', path.join(out, 'silence.wav')]);
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'anoisesrc=color=pink:amplitude=0.05:sample_rate=16000', '-t', '8', '-ac', '1', path.join(out, 'noise.wav')]);
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'anoisesrc=color=brown:amplitude=0.15:sample_rate=16000', '-t', '8', '-ac', '1', path.join(out, 'rumble.wav')]);
  fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(items, null, 2));
  const total = items.reduce((s, i) => s + i.seconds, 0);
  console.log(`prepared ${items.length} clips (${(total / 60).toFixed(1)} min of speech) x 3 conditions + 3 no-speech clips in ${out}`);
}

function readWav(file) {
  const b = fs.readFileSync(file);
  const dataAt = b.indexOf('data') + 8;
  const n = (b.length - dataAt) >> 1;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = b.readInt16LE(dataAt + i * 2) / 32768;
  return out;
}

async function run(dir, opts) {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const conditions = opts.only ? [opts.only] : ['clean', 'call', 'noisy'];
  const empties = ['silence', 'noise', 'rumble'];
  const engines = [];

  if (!opts.noWhisper) {
    const whisper = require('../src/main/whisper');
    const settings = { speed: 'balanced', language: 'en', vad: true, model: '' };
    engines.push({
      name: `Whisper (${path.basename(whisper.resolveModel(settings))})`,
      async transcribe(file, seconds) {
        const res = await whisper.transcribe({ wavPath: file, durationSeconds: seconds, settings });
        if (!res.ok) throw new Error(res.error);
        return res.text;
      },
    });
  }
  for (const kind of opts.apps) {
    const { createAppEngine } = require('./lib/app-engine');
    const app = createAppEngine(kind);
    app.isApp = true;
    engines.push(app);
  }
  for (const modelDir of opts.parakeet) {
    const sherpa = require('sherpa-onnx-node');
    const loadStart = Date.now();
    const rec = new sherpa.OfflineRecognizer({
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: {
        transducer: {
          encoder: path.join(modelDir, 'encoder.int8.onnx'),
          decoder: path.join(modelDir, 'decoder.int8.onnx'),
          joiner: path.join(modelDir, 'joiner.int8.onnx'),
        },
        tokens: path.join(modelDir, 'tokens.txt'),
        modelType: 'nemo_transducer',
        numThreads: opts.threads,
        provider: 'cpu',
        debug: 0,
      },
    });
    const loadMs = Date.now() - loadStart;
    engines.push({
      name: `${path.basename(modelDir).replace('sherpa-onnx-nemo-', '')} (CPU, ${opts.threads} threads, load ${(loadMs / 1000).toFixed(1)}s once)`,
      async transcribe(file) {
        const stream = rec.createStream();
        stream.acceptWaveform({ samples: readWav(file), sampleRate: 16000 });
        rec.decode(stream);
        const r = rec.getResult(stream);
        if (!engines.sample) engines.sample = r;
        return r.text;
      },
    });
  }

  const results = [];
  try {
    for (const e of engines) {
      const row = { name: e.name };
      for (const c of conditions) {
        let err = 0; let n = 0; let ms = 0; let audio = 0;
        const misses = [];
        for (const m of manifest) {
          const file = path.join(dir, `${m.id}.${c}.wav`);
          const t0 = Date.now();
          const text = await e.transcribe(file, m.seconds);
          ms += Date.now() - t0;
          audio += m.seconds;
          const s = errors(m.text, text);
          err += s.errors; n += s.words;
          if (s.errors) misses.push({ n: s.errors, ref: m.text.toLowerCase(), hyp: words(text).join(' ') });
        }
        row[c] = { wer: err / n, msPerClip: ms / manifest.length, speed: audio / (ms / 1000) };
        if (opts.examples) {
          console.log(`
  ${e.name} — worst ${c} clips:`);
          for (const x of misses.sort((a, b) => b.n - a.n).slice(0, opts.examples)) console.log(`  ${x.n} | ref: ${x.ref}
      | got: ${x.hyp}`);
        }
      }
      let invented = 0;
      const inventedText = [];
      for (const z of empties) {
        const text = await e.transcribe(path.join(dir, `${z}.wav`), 8);
        const w = words(text);
        invented += w.length;
        if (w.length) inventedText.push(`${z}: "${text.trim().slice(0, 60)}"`);
      }
      row.invented = invented;
      row.isApp = !!e.isApp;
      row.inventedText = inventedText;
      results.push(row);
      console.log(`done: ${e.name}`);
    }
  } finally {
    // Always release the engines (a llama-server must not outlive a failed run).
    for (const e of engines) if (e.stop) await e.stop();
  }

  console.log(`\n${manifest.length} clips per condition, ${(manifest.reduce((s, m) => s + m.seconds, 0) / manifest.length).toFixed(1)} s average\n`);
  console.log('engine'.padEnd(64), 'clean'.padStart(7), 'call'.padStart(7), 'noisy'.padStart(7), ' ms/clip', ' x-real', ' invented');
  for (const r of results) {
    const pct = (x) => `${(x.wer * 100).toFixed(2)}%`.padStart(7);
    const done = conditions.map((c) => r[c]);
    const ms = Math.round(done.reduce((a, x) => a + x.msPerClip, 0) / done.length);
    const speed = (done.reduce((a, x) => a + x.speed, 0) / done.length).toFixed(0);
    const cell = (x) => (x ? pct(x) : '      -');
    console.log(r.name.slice(0, 64).padEnd(64), cell(r.clean), cell(r.call), cell(r.noisy), String(ms).padStart(8), `${speed}x`.padStart(7), String(r.invented).padStart(9));
    for (const t of r.inventedText) console.log('   invented on', t);
  }
  let gatesFailed = false;
  if (opts.gate) {
    const { englishGates, printGates } = require('./lib/gates');
    const appRows = results.filter((r) => r.isApp);
    if (!appRows.length) { console.error('--gate needs --engines app:en'); gatesFailed = true; }
    for (const r of appRows) if (!printGates(r.name, englishGates(r))) gatesFailed = true;
  }
  if (gatesFailed) process.exitCode = 1;
  if (engines.sample) {
    const s = engines.sample;
    console.log(`\nParakeet output carries: ${Object.keys(s).join(', ')} (word timing ${Array.isArray(s.timestamps) && s.timestamps.length ? 'yes' : 'no'})`);
  }
}

if (cmd === 'prepare') {
  const n = rest.includes('--n') ? Number(rest[rest.indexOf('--n') + 1]) : 90;
  prepare(rest[0], rest[1], n);
} else if (cmd === 'run') {
  const parakeet = [];
  const apps = rest.includes('--engines') ? rest[rest.indexOf('--engines') + 1].split(',') : [];
  rest.forEach((a, i) => { if (a === '--parakeet') parakeet.push(rest[i + 1]); });
  const threads = rest.includes('--threads') ? Number(rest[rest.indexOf('--threads') + 1]) : 4;
  const only = rest.includes('--only') ? rest[rest.indexOf('--only') + 1] : null;
  const examples = rest.includes('--examples') ? Number(rest[rest.indexOf('--examples') + 1]) : 0;
  run(rest[0], { parakeet, apps, gate: rest.includes('--gate'), threads, only, examples, noWhisper: rest.includes('--no-whisper') || apps.length > 0 }).catch((e) => { console.error(e); process.exit(1); });
} else {
  console.error('usage: see the comment at the top of tools/bench-asr.js');
  process.exit(2);
}
