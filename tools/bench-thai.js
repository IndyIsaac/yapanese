'use strict';

/**
 * Thai, English and Thai-English mixed speech: which engine writes it down best?
 * The rule being scored: English words come out in English letters, Thai words
 * in Thai script.
 *
 *   node tools/bench-thai.js prepare <workDir> --fleurs <dir with dev.tsv + dev/> --cs <dir with concat.N.wav + metadata.jsonl> --en <bench-asr dir>
 *   node tools/bench-thai.js run <workDir> --engines whisper|<model.bin>|<lang>,qwen3|<llama dir>|<model.gguf>|<mmproj.gguf>,parakeet|<dir>
 *   node tools/bench-thai.js run <workDir> --engines app:th-en [--sets th,en,mix,cs,tinglish] [--gate]
 *
 * Test sets (prepare):
 *   th   real Thai speakers (Google FLEURS), read sentences
 *   en   real English speakers (LibriSpeech, from tools/bench-asr.js)
 *   mix  one Thai sentence then one English sentence in the same clip, real
 *        voices: switching language between sentences, as in a meeting
 *   tinglish  (optional) your own voice, made with tools/make-tinglish-fixture.js,
 *        read from tools/fixtures/tinglish (or --tinglish <dir>) when it exists
 *   cs   switching mid-sentence ("แม้ว่าระบบ AI has strong connotation...",
 *        CS-FLEURS, synthetic voices): Tinglish
 *
 * app:en / app:th-en run the app's real engine layer (src/main/engines, built from
 * setup.paths()). --gate prints PASS/FAIL for the Thai-mode gates (Thai CER <= 8%
 * on th, English WER <= 2.5% on en; mix, cs and tinglish are reported, not gated)
 * and exits 1 if any fails.
 *
 * Score: errors over tokens, where each Thai character and each English word is
 * a token (Thai has no spaces, so character error is the standard). For mixed
 * sets it also reports how many English words came out in English letters.
 * Needs ffmpeg on PATH.
 */

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { createAppEngine, isAppEngine } = require('./lib/app-engine');
const { execFileSync, spawn } = require('node:child_process');

const args = process.argv.slice(2);
const cmd = args[0];
const work = args[1];
const opt = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : null);

// ------------------------------------------------------------------ scoring

const THAI = /[฀-๿]/;
function tokens(text) {
  const t = String(text).toLowerCase()
    .replace(/[ฯๆ]/g, ' ')          // ฯ and ๆ: abbreviation / repeat marks, written inconsistently
    .replace(/[^฀-๿a-z0-9'\s]/g, ' ');
  const out = [];
  for (const chunk of t.split(/\s+/).filter(Boolean)) {
    let latin = '';
    for (const ch of chunk) {
      if (THAI.test(ch)) {
        if (latin) { out.push(latin); latin = ''; }
        out.push(ch);
      } else latin += ch;
    }
    if (latin) out.push(latin);
  }
  return out;
}
const englishWords = (text) => tokens(text).filter((x) => !THAI.test(x) && /[a-z]/.test(x));

function distance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

// ------------------------------------------------------------------ prepare

function ffmpeg(...a) { execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...a]); }
const secondsOf = (wav) => (fs.statSync(wav).size - 44) / 32000;

function prepare() {
  const fleurs = opt('--fleurs');
  const cs = opt('--cs');
  const en = opt('--en');
  fs.mkdirSync(work, { recursive: true });
  const sets = { th: [], en: [], mix: [], cs: [] };

  // FLEURS tsv: id, file name, raw transcription, normalised transcription, ...
  const rows = fs.readFileSync(path.join(fleurs, 'dev.tsv'), 'utf8').split(/\r?\n/).filter(Boolean)
    .map((l) => l.split('\t')).map((c) => ({ file: c[1], text: c[2] }));
  const audioDir = fs.existsSync(path.join(fleurs, 'dev')) ? path.join(fleurs, 'dev') : fleurs;
  const seen = new Set();
  for (const r of rows) {
    if (sets.th.length >= 60) break;
    if (seen.has(r.text)) continue;   // FLEURS reads each sentence with several voices
    const src = path.join(audioDir, r.file);
    if (!fs.existsSync(src)) continue;
    const out = path.join(work, `th-${sets.th.length}.wav`);
    ffmpeg('-i', src, '-ar', '16000', '-ac', '1', out);
    const s = secondsOf(out);
    if (s < 2 || s > 15) { fs.rmSync(out); continue; }
    seen.add(r.text);
    sets.th.push({ file: path.basename(out), text: r.text, seconds: s });
  }

  const enManifest = JSON.parse(fs.readFileSync(path.join(en, 'manifest.json'), 'utf8'));
  for (const m of enManifest.slice(0, 60)) {
    const out = path.join(work, `en-${sets.en.length}.wav`);
    fs.copyFileSync(path.join(en, `${m.id}.clean.wav`), out);
    sets.en.push({ file: path.basename(out), text: m.text.toLowerCase(), seconds: m.seconds });
  }

  // Thai sentence, a breath, English sentence: two real voices in one clip.
  for (let i = 0; i < 30; i++) {
    const t = sets.th[i];
    const e = sets.en[30 + i];
    const out = path.join(work, `mix-${i}.wav`);
    ffmpeg('-i', path.join(work, t.file), '-f', 'lavfi', '-t', '0.5', '-i', 'anullsrc=r=16000:cl=mono',
      '-i', path.join(work, e.file), '-filter_complex', '[0][1][2]concat=n=3:v=0:a=1', '-ar', '16000', '-ac', '1', out);
    sets.mix.push({ file: path.basename(out), text: `${t.text} ${e.text}`, seconds: secondsOf(out) });
  }

  const meta = new Map(fs.readFileSync(path.join(cs, 'metadata.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean)
    .map((l) => JSON.parse(l)).filter((m) => m.language === 'tha-eng').map((m) => [path.basename(m.file_name), m.text]));
  for (const f of fs.readdirSync(cs).filter((x) => x.endsWith('.wav')).sort()) {
    if (!meta.has(f)) continue;
    const out = path.join(work, `cs-${sets.cs.length}.wav`);
    ffmpeg('-i', path.join(cs, f), '-ar', '16000', '-ac', '1', out);
    sets.cs.push({ file: path.basename(out), text: meta.get(f), seconds: secondsOf(out) });
  }

  fs.writeFileSync(path.join(work, 'manifest.json'), JSON.stringify(sets, null, 2));
  for (const [k, v] of Object.entries(sets)) {
    console.log(`${k}: ${v.length} clips, ${(v.reduce((s, x) => s + x.seconds, 0) / 60).toFixed(1)} min`);
  }
}

// ------------------------------------------------------------------ engines

function whisperEngine(model, lang) {
  const { locate } = require('../src/main/tools');
  const whisper = require('../src/main/whisper');
  const vad = path.join(whisper.modelsDir(), whisper.VAD_MODEL);
  return {
    name: `whisper ${path.basename(model).replace(/^ggml-|\.bin$/g, '')} [${lang}]`,
    async transcribe(file, seconds) {
      const exe = await locate('whisper-cli');
      // The app's balanced preset, as src/main/whisper.js builds it, with the
      // language left to the engine under test.
      const a = ['-m', model, '-f', file, '-t', String(whisper.threadCount()), '-bo', '1', '-bs', '1', '-nt', '-np',
        '-l', lang, '-mc', '0', '--vad', '-vm', vad, '-vt', '0.5', '-vspd', '200', '-vsd', '150', '-vp', '60'];
      const ac = whisper.audioContextFor(seconds);
      if (ac > 0) a.push('-ac', String(ac));
      return execFileSync(exe, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], cwd: path.dirname(exe) }).trim();
    },
  };
}

/**
 * Whisper from any whisper.cpp folder, for speed experiments (extra = space-separated flags; "noac" drops -ac).
 *   wcli|<bin dir>|<model.bin>|<lang>|<extra>   one whisper-cli process per clip (as the app does); reports load/encode/decode
 *   wsrv|<bin dir>|<model.bin>|<lang>|<extra>   one whisper-server kept running (model stays loaded)
 */
function whisperBinEngine(kind, dir, model, lang, extra) {
  const whisper = require('../src/main/whisper');
  const vad = path.join(whisper.modelsDir(), whisper.VAD_MODEL);
  const ex = String(extra || '').split(/\s+/).filter(Boolean);
  const noac = ex.includes('noac');
  const flags = ex.filter((x) => x !== 'noac');
  const base = ['-m', model, '-t', String(whisper.threadCount()), '-bo', '1', '-bs', '1', '-nt',
    '-l', lang, '-mc', '0', '--vad', '-vm', vad, '-vt', '0.5', '-vspd', '200', '-vsd', '150', '-vp', '60'];
  const tag = `${kind} ${path.basename(model).replace(/^ggml-|\.bin$/g, '')} [${lang}] ${ex.join(' ')}`.trim();
  const stats = { n: 0, load: 0, encode: 0, decode: 0, total: 0 };
  let server = null; let port = 0;
  const e = {
    name: tag,
    stats,
    async start() {
      if (kind !== 'wsrv') return;
      port = 18080 + Math.floor(Math.random() * 500);
      server = spawn(path.join(dir, 'whisper-server.exe'), [...base, ...flags, '--port', String(port)], { cwd: dir, stdio: 'ignore' });
      for (let i = 0; i < 120; i++) {
        const up = await new Promise((r) => http.get(`http://127.0.0.1:${port}/`, (res) => { res.resume(); r(true); }).on('error', () => r(false)));
        if (up) return;
        await new Promise((r) => setTimeout(r, 500));
      }
      throw new Error('whisper-server did not start');
    },
    async transcribe(file, seconds) {
      if (kind === 'wsrv') {
        const fd = new FormData();
        fd.append('file', new Blob([fs.readFileSync(file)]), 'a.wav');
        fd.append('response_format', 'text');
        fd.append('temperature', '0.0');
        const r = await fetch(`http://127.0.0.1:${port}/inference`, { method: 'POST', body: fd });
        return (await r.text()).trim();
      }
      const a = [...base, '-f', file, '-np'];
      const ac = noac ? 0 : whisper.audioContextFor(seconds);
      if (ac > 0) a.push('-ac', String(ac));
      a.push(...flags);
      const r = require('node:child_process').spawnSync(path.join(dir, 'whisper-cli.exe'), a, { encoding: 'utf8', cwd: dir });
      const t = (k) => Number((new RegExp(`${k} time =\\s+([\\d.]+) ms`).exec(r.stderr || '') || [0, 0])[1]);
      stats.n++; stats.load += t('load'); stats.encode += t('encode'); stats.decode += t('batchd') + t('decode'); stats.total += t('total');
      return (r.stdout || '').trim();
    },
    async stop() {
      if (server) { server.kill(); server = null; }
      if (stats.n) console.log(`  phases per clip (ms): load ${(stats.load / stats.n).toFixed(0)}, encode ${(stats.encode / stats.n).toFixed(0)}, decode ${(stats.decode / stats.n).toFixed(0)}, whisper total ${(stats.total / stats.n).toFixed(0)}`);
    },
  };
  return e;
}

function post(port, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path: '/v1/chat/completions', method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, (res) => {
      let s = '';
      res.on('data', (c) => { s += c; });
      res.on('end', () => { try { resolve(JSON.parse(s)); } catch (e) { reject(new Error(s.slice(0, 300))); } });
    });
    req.on('error', reject);
    req.end(data);
  });
}

async function qwenEngine(dir, model, mmproj) {
  // A high port: lower ones near 8800 are used by other local tools on this machine.
  const port = Number(opt('--port') || 19800);
  const log = fs.openSync(path.join(work, 'llama-server.log'), 'w');
  const server = spawn(path.join(dir, 'llama-server.exe'),
    ['-m', model, '--mmproj', mmproj, '-ngl', '99', '--port', String(port), '-c', '8192', '--no-webui'],
    { cwd: dir, stdio: ['ignore', log, log] });
  const started = Date.now();
  for (;;) {
    await new Promise((r) => setTimeout(r, 1000));
    const ok = await new Promise((r) => http.get(`http://127.0.0.1:${port}/health`, (res) => r(res.statusCode === 200)).on('error', () => r(false)));
    if (ok) break;
    if (Date.now() - started > 120000) { server.kill(); throw new Error(`llama-server did not start, see ${path.join(work, 'llama-server.log')}`); }
  }
  return {
    name: `qwen3-asr ${path.basename(model).replace(/\.gguf$/, '')} (llama.cpp CUDA, load ${((Date.now() - started) / 1000).toFixed(0)}s once)`,
    stop: () => server.kill(),
    async transcribe(file) {
      const res = await post(port, {
        messages: [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data: fs.readFileSync(file).toString('base64'), format: 'wav' } }] }],
        temperature: 0, max_tokens: 512,
      });
      const out = res.choices?.[0]?.message?.content ?? '';
      if (!out && res.error) throw new Error(JSON.stringify(res.error).slice(0, 200));
      // "language Thai<asr_text>..." -> the text
      return out.includes('<asr_text>') ? out.slice(out.indexOf('<asr_text>') + 10).trim() : out.trim();
    },
  };
}

function parakeetEngine(dir) {
  const sherpa = require('sherpa-onnx-node');
  const rec = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: { encoder: path.join(dir, 'encoder.int8.onnx'), decoder: path.join(dir, 'decoder.int8.onnx'), joiner: path.join(dir, 'joiner.int8.onnx') },
      tokens: path.join(dir, 'tokens.txt'), modelType: 'nemo_transducer', numThreads: 4, provider: 'cpu', debug: 0,
    },
  });
  return {
    name: `${path.basename(dir).replace('sherpa-onnx-nemo-', '')} (CPU)`,
    async transcribe(file) {
      const b = fs.readFileSync(file);
      const n = (b.length - 44) >> 1;
      const samples = new Float32Array(n);
      for (let i = 0; i < n; i++) samples[i] = b.readInt16LE(44 + i * 2) / 32768;
      const s = rec.createStream();
      s.acceptWaveform({ samples, sampleRate: 16000 });
      rec.decode(s);
      return rec.getResult(s).text;
    },
  };
}

// ------------------------------------------------------------------ run

/** Sets from <workDir>/manifest.json, plus the Tinglish set when it has been built.
 *  Each clip gets an absolute `path`. */
function loadSets() {
  const sets = JSON.parse(fs.readFileSync(path.join(work, 'manifest.json'), 'utf8'));
  for (const list of Object.values(sets)) for (const c of list) c.path = path.join(work, c.file);
  const tdir = opt('--tinglish') || path.join(__dirname, 'fixtures', 'tinglish');
  if (!sets.tinglish && fs.existsSync(path.join(tdir, 'manifest.json'))) {
    sets.tinglish = JSON.parse(fs.readFileSync(path.join(tdir, 'manifest.json'), 'utf8')).map((c) => ({ ...c, path: path.join(tdir, c.file) }));
  }
  return sets;
}

async function run() {
  const sets = loadSets();
  const only = opt('--sets') ? opt('--sets').split(',') : Object.keys(sets);
  for (const k of only) if (!sets[k]) { console.error(`no "${k}" set (have: ${Object.keys(sets).join(', ')})`); process.exit(2); }
  const examples = Number(opt('--examples') || 0);
  const results = [];
  for (const spec of opt('--engines').split(',')) {
    const [kind, ...p] = spec.split('|');
    const e = isAppEngine(spec) ? createAppEngine(spec, { logPath: path.join(work, 'llama-server.log') })
      : (kind === 'wcli' || kind === 'wsrv') ? whisperBinEngine(kind, p[0], p[1], p[2] || 'th', p[3])
      : kind === 'cached' ? { name: `cached ${path.basename(p[0])}`, async transcribe(f) { return JSON.parse(fs.readFileSync(p[0], 'utf8')).hyps[path.basename(f)] || ''; } }
      : kind === 'whisper' ? whisperEngine(p[0], p[1] || 'auto')
      : kind === 'qwen3' ? await qwenEngine(p[0], p[1], p[2])
      : parakeetEngine(p[0]);
    try {
      await e.start?.();
      const row = { name: e.name };
      for (const k of only) {
        let err = 0; let n = 0; let ms = 0; let enRef = 0; let enKept = 0;
        const worst = [];
        for (const c of sets[k]) {
          const t0 = Date.now();
          let hyp = '';
          try { hyp = await e.transcribe(c.path, c.seconds); } catch (x) { hyp = ''; if (isAppEngine(spec)) console.error(`  ${c.file}: ${x.message}`); }
          ms += Date.now() - t0;
          const ref = tokens(c.text);
          const d = distance(ref, tokens(hyp));
          err += d; n += ref.length;
          const refEn = englishWords(c.text);
          const hypEn = new Set(englishWords(hyp));
          enRef += refEn.length;
          enKept += refEn.filter((w) => hypEn.has(w)).length;
          worst.push({ rate: d / ref.length, ref: c.text, hyp });
        }
        row[k] = { rate: err / n, ms: ms / sets[k].length, english: enRef ? enKept / enRef : null };
        if (examples) {
          console.log(`\n${e.name} — ${k}, worst:`);
          for (const w of worst.sort((a, b) => b.rate - a.rate).slice(0, examples)) {
            console.log(`  ${(w.rate * 100).toFixed(0)}% ref: ${w.ref.slice(0, 140)}\n       got: ${String(w.hyp).slice(0, 140)}`);
          }
        }
      }
      row.isApp = isAppEngine(spec);
      results.push(row);
      console.log(`done: ${e.name}`);
    } finally {
      await e.stop?.();   // never leave a llama-server running after a failure
    }
  }

  console.log('\nerror rate per set (Thai: per character, English: per word); "EN kept" = English words written in English\n');
  console.log('engine'.padEnd(58), ...only.map((k) => k.padStart(8)), '  EN kept(mix/cs/tinglish)', ' ms/clip');
  for (const r of results) {
    const cells = only.map((k) => `${(r[k].rate * 100).toFixed(1)}%`.padStart(8));
    const kept = ['mix', 'cs', 'tinglish'].filter((k) => r[k]).map((k) => `${(r[k].english * 100).toFixed(0)}%`).join('/');
    const ms = Math.round(only.reduce((s, k) => s + r[k].ms, 0) / only.length);
    console.log(r.name.slice(0, 58).padEnd(58), ...cells, kept.padStart(17), String(ms).padStart(8));
  }

  if (args.includes('--gate')) {
    const { thaiGates, printGates } = require('./lib/gates');
    const appRows = results.filter((r) => r.isApp);
    let failed = !appRows.length;
    if (failed) console.error('--gate needs --engines app:th-en');
    for (const r of appRows) if (!printGates(r.name, thaiGates(r))) failed = true;
    if (failed) process.exitCode = 1;
  }
}

if (cmd === 'prepare') prepare();
else if (cmd === 'run') run().catch((e) => { console.error(e); process.exit(1); });
else { console.error('see the comment at the top of tools/bench-thai.js'); process.exit(2); }