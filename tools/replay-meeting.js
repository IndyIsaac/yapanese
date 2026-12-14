'use strict';

// Run a meeting again from its kept audio (Settings ▸ Transcripts ▸ Keep
// meeting audio) through the current code: the app's engine for a language
// mode, the voiceprint model, the speaker-bleed filter and the meeting session.
// Writes a fresh transcript to --out (a temp folder by default) and prints it.
//
//   node tools/replay-meeting.js "<Documents>/Yapanese Meetings/<name> audio" [--mode en|th|th-en] [--out <dir>]

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const args = process.argv.slice(2);
const flag = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const audioDir = args[0];
const mode = flag('--mode', 'en');
if (!audioDir || audioDir.startsWith('--') || !fs.existsSync(path.join(audioDir, 'manifest.json'))) {
  console.error('usage: node tools/replay-meeting.js <meeting audio folder> [--mode en|th|th-en] [--out <dir>]');
  process.exit(2);
}
if (!['en', 'th', 'th-en'].includes(mode)) { console.error('--mode must be en, th or th-en'); process.exit(2); }

const setup = require('../src/main/setup');
const speakers = require('../src/main/speakers');
const meeting = require('../src/main/meeting');
const { createEngineManager } = require('../src/main/engines/manager');

function readPcm(file) {
  const buf = fs.readFileSync(file);
  let p = 12;
  while (p + 8 <= buf.length) {
    const id = buf.toString('ascii', p, p + 4);
    const size = buf.readUInt32LE(p + 4);
    if (id === 'data') return buf.subarray(p + 8, p + 8 + size);
    p += 8 + size + (size % 2);
  }
  throw new Error(`${file}: no data chunk`);
}

async function main() {
  const manifest = JSON.parse(fs.readFileSync(path.join(audioDir, 'manifest.json'), 'utf8'));
  const outDir = flag('--out', fs.mkdtempSync(path.join(os.tmpdir(), 'yap-replay-')));
  const manager = createEngineManager({
    getSettings: () => ({ languageMode: mode, speed: 'balanced', language: 'en', vad: true, model: '' }),
    setup, logPath: path.join(outDir, 'engine.log'), log: () => {},
  });
  const engines = new Map();
  const embedder = speakers.createEmbedder(path.join(path.dirname(setup.paths().parakeetDir), 'nemo_en_titanet_small.onnx'));
  if (!embedder) console.error('voiceprint model missing: every remote line will be "Them"');

  const session = meeting.createSession({
    outDir, tempDir: path.join(outDir, 'seg'),
    log: (...a) => console.error(...a),
    transcribeSegment: async ({ wavPath, durationSeconds }) => {
      const res = await manager.currentEngine().transcribe({ wavPath, durationSeconds, words: true });
      engines.set(res.engine, (engines.get(res.engine) || 0) + 1);
      return res;
    },
    embedVoice: embedder ? (s) => embedder.embed(s) : null,
  });
  const started = Date.now();
  for (const s of manifest.segments) {
    const pcm = readPcm(path.join(audioDir, s.file));
    const piece = { speaker: s.speaker, offsetMs: s.offsetMs, pcm, sampleRate: manifest.sampleRate };
    if (s.kind === 'levels') session.addLevels(piece);
    else session.addSegment(piece);
  }
  const res = await session.finish();
  await manager.close();
  console.log(res.text);
  console.error(`\nreplayed ${manifest.segments.length} pieces in ${((Date.now() - started) / 1000).toFixed(0)} s;`,
    `engines: ${[...engines].map(([e, n]) => `${e} x${n}`).join(', ') || 'none'}; failures: ${res.failures}`);
  console.error(`transcript: ${res.filePath}`);
}

main().catch((err) => { console.error(err.stack || err.message); process.exit(1); });
