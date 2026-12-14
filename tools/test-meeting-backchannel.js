'use strict';

// Short replies in the middle of a call segment ("Yeah." between two of the
// other person's sentences) must stay with the person who said them, not become
// a new "Speaker N". Builds a two-person call from LibriSpeech clips over the
// call codec (yapanese-bench/asr/*.call.wav): A talks, B says one word, A goes
// on, all in one segment. Runs it through the app's own engine (Parakeet in
// English mode), voiceprint model and meeting session, then counts the voices.
//
//   node tools/test-meeting-backchannel.js [asrDir] [--a 1993] [--b 1988] [--b-dir <dir>] [--verbose]
//
// --b-dir: person B from a folder of long-*.wav sentences and reply-*.wav one-word
// replies ("Yeah.", "Okay."), so B's replies are whole, punctuated words.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const args = process.argv.slice(2);
const flag = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const asrDir = args[0] && !args[0].startsWith('--') ? args[0] : path.join(os.homedir(), 'yapanese-bench', 'asr');
const A = flag('--a', '1993');
const bDir = flag('--b-dir', null);
const B = bDir ? 'B' : flag('--b', '1988');
const verbose = args.includes('--verbose');
// --keep-to <dir>: write the transcript and the kept audio there, for tools/replay-meeting.js.
const keepTo = flag('--keep-to', null);

const setup = require('../src/main/setup');
const speakers = require('../src/main/speakers');
const meeting = require('../src/main/meeting');
const { createEngineManager } = require('../src/main/engines/manager');

const RATE = 16000;

function readWav(file) {
  const buf = fs.readFileSync(file);
  let p = 12;
  let fmt = null;
  while (p + 8 <= buf.length) {
    const id = buf.toString('ascii', p, p + 4);
    const size = buf.readUInt32LE(p + 4);
    if (id === 'fmt ') fmt = { channels: buf.readUInt16LE(p + 10), rate: buf.readUInt32LE(p + 12), bits: buf.readUInt16LE(p + 22) };
    if (id === 'data') {
      if (!fmt || fmt.channels !== 1 || fmt.rate !== RATE || fmt.bits !== 16) throw new Error(`${file}: need 16 kHz mono 16-bit, got ${JSON.stringify(fmt)}`);
      return buf.subarray(p + 8, p + 8 + size);
    }
    p += 8 + size + (size % 2);
  }
  throw new Error(`${file}: no data chunk`);
}

const silence = (ms) => Buffer.alloc(Math.round((ms / 1000) * RATE) * 2);
const msOf = (pcm) => (pcm.length / 2 / RATE) * 1000;
const slice = (pcm, fromMs, toMs) => pcm.subarray(Math.max(0, Math.round((fromMs / 1000) * RATE)) * 2, Math.min(pcm.length / 2, Math.round((toMs / 1000) * RATE)) * 2);

async function main() {
  const manifest = JSON.parse(fs.readFileSync(path.join(asrDir, 'manifest.json'), 'utf8'));
  // One recording (LibriSpeech chapter) per person: a reader's other chapters
  // were recorded on other days and can honestly sound like someone else.
  const clips = (who) => {
    const mine = manifest.filter((m) => m.id.split('-')[0] === who);
    const chapter = mine.length ? mine[0].id.split('-')[1] : null;
    return mine.filter((m) => m.id.split('-')[1] === chapter).map((m) => path.join(asrDir, `${m.id}.call.wav`));
  };
  const aClips = clips(A);
  const inDir = (re) => fs.readdirSync(bDir).filter((n) => re.test(n)).sort().map((n) => path.join(bDir, n));
  const bClips = bDir ? inDir(/^long-.*\.wav$/) : clips(B);
  if (aClips.length < 3 || bClips.length < 3) throw new Error(`need 3+ clips each for ${A} and ${B}`);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yap-backchannel-'));
  const manager = createEngineManager({
    getSettings: () => ({ languageMode: 'en', speed: 'balanced', language: 'en', vad: true, model: '' }),
    setup, logPath: path.join(tmp, 'engine.log'), log: () => {},
  });
  const transcribe = async (wavPath, durationSeconds) => {
    const res = await manager.currentEngine().transcribe({ wavPath, durationSeconds, words: true });
    if (!res.ok) throw new Error(`engine failed: ${res.error}`);
    if (res.engine !== 'parakeet') throw new Error(`expected parakeet, got ${res.engine}`);
    return res;
  };

  // One-word replies: the first word of each clip, cut at its own length.
  async function firstWord(file) {
    const pcm = readWav(file);
    const res = await transcribe(file, msOf(pcm) / 1000);
    const w = res.words[0];
    const end = res.words[1] ? Math.min(res.words[1].startMs, w.startMs + 700) : w.startMs + 500;
    return slice(pcm, w.startMs - 40, end);
  }
  const reply = { [A]: [], [B]: [] };
  for (const f of aClips.slice(0, 3)) reply[A].push(await firstWord(f));
  if (bDir) reply[B] = inDir(/^reply-.*\.wav$/).map(readWav);
  else for (const f of bClips.slice(0, 3)) reply[B].push(await firstWord(f));

  const embedder = speakers.createEmbedder(path.join(path.dirname(setup.paths().parakeetDir), 'nemo_en_titanet_small.onnx'));
  if (!embedder) throw new Error('voiceprint model missing');

  const session = meeting.createSession({
    outDir: keepTo || tmp, tempDir: path.join(tmp, 'seg'), keepAudio: !!keepTo,
    transcribeSegment: ({ wavPath, durationSeconds }) => transcribe(wavPath, durationSeconds),
    embedVoice: (s) => embedder.embed(s),
  });

  // Segments: main talker, ~1 s pause, the other says one word, ~1 s pause, main talker again.
  const truth = [];   // { fromMs, toMs, who }
  let offset = 0;
  const used = { [A]: 0, [B]: 0 };
  const plan = [A, B, A, B, A, B, A, B];
  for (let i = 0; i < plan.length; i++) {
    const main = plan[i];
    const other = main === A ? B : A;
    const own = main === A ? aClips : bClips;
    const parts = [
      [readWav(own[used[main]++ % own.length]), main],
      [silence(1000), null],
      [reply[other][i % reply[other].length], other],
      [silence(1000), null],
      [readWav(own[used[main]++ % own.length]), main],
    ];
    let t = offset;
    for (const [pcm, who] of parts) {
      if (who) truth.push({ fromMs: t, toMs: t + msOf(pcm), who });
      t += msOf(pcm);
    }
    const pcm = Buffer.concat(parts.map((p) => p[0]));
    await session.addSegment({ speaker: 'Them', offsetMs: offset, pcm, sampleRate: RATE });
    offset = t + 3000;
  }
  await session.finish();
  const lines = session.lines().filter((l) => l.speaker === 'Them');
  await manager.close();

  // Who really said each line: the source region its first word starts in.
  const whoAt = (ms) => (truth.find((r) => ms >= r.fromMs - 150 && ms < r.toMs) || {}).who || '?';
  const byVoice = new Map();
  for (const l of lines) {
    const who = whoAt(l.startMs);
    const m = byVoice.get(l.voice) || {};
    m[who] = (m[who] || 0) + 1;
    byVoice.set(l.voice, m);
  }
  // Best one-to-one: each real person takes the voice most of their lines got.
  const voiceOf = {};
  for (const who of [A, B]) {
    let best = null; let n = -1;
    for (const [v, m] of byVoice) if ((m[who] || 0) > n && !Object.values(voiceOf).includes(v)) { n = m[who] || 0; best = v; }
    voiceOf[who] = best;
  }
  let right = 0;
  let shortLines = 0;
  let shortRight = 0;
  for (const l of lines) {
    const who = whoAt(l.startMs);
    const ok = l.voice === voiceOf[who];
    const short = l.text.split(/\s+/).length <= 2;
    if (ok) right++;
    if (short) { shortLines++; if (ok) shortRight++; }
    if (verbose || (short && !ok)) {
      console.log(`${ok ? 'ok ' : 'BAD'} ${who.padEnd(5)} ${l.label.padEnd(10)} ${String(l.endMs - l.startMs).padStart(5)}ms  ${l.text}`);
    }
  }
  const voicesHeard = new Set(lines.map((l) => l.voice)).size;
  console.log(`\nvoices: ${voicesHeard} (real people: 2)   lines right: ${right}/${lines.length}   one-word replies right: ${shortRight}/${shortLines}`);
  fs.rmSync(tmp, { recursive: true, force: true });
  if (keepTo) console.log(`audio kept in ${keepTo}`);
  process.exit(voicesHeard === 2 && right / lines.length >= 0.9 ? 0 : 1);
}

main().catch((err) => { console.error(err.stack || err.message); process.exit(2); });
