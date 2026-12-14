'use strict';

/**
 * Builds a "meeting" of real people from LibriSpeech (mini dev-clean-2, from
 * openslr.org/31) for tools/test-speakers-accuracy.js: N speakers, a few lines
 * each, shuffled into one conversation, trimmed to 1-8 s like sentences on a call.
 *
 *   node tools/make-libri-fixture.js <LibriSpeech dir> <outDir> [--people 4] [--lines 6] [--seed 1]
 *
 * Needs ffmpeg on PATH (flac -> 16 kHz mono WAV).
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const args = process.argv.slice(2);
const [root, out] = args;
const opt = (name, d) => (args.includes(name) ? Number(args[args.indexOf(name) + 1]) : d);
const people = opt('--people', 4);
const perPerson = opt('--lines', 6);
let seed = opt('--seed', 1);
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

// SPEAKERS.TXT (full sets only) gives genders; without it everyone is "U".
const txt = path.join(root, 'SPEAKERS.TXT');
const speakersTxt = fs.existsSync(txt) ? fs.readFileSync(txt, 'utf8') : '';
const gender = {};
for (const line of speakersTxt.split(/\r?\n/)) {
  const m = /^\s*(\d+)\s*\|\s*([MF])\s*\|/.exec(line);
  if (m) gender[m[1]] = m[2];
}

const split = fs.readdirSync(root).find((d) => d.startsWith('dev-clean'));
const base = path.join(root, split);
const ids = fs.readdirSync(base).sort();
for (const id of ids) gender[id] = gender[id] || 'U';
// Alternate genders so the set holds same-gender pairs as well as mixed ones.
const men = ids.filter((id) => gender[id] !== 'F');
const women = ids.filter((id) => gender[id] === 'F');
const chosen = [];
while (chosen.length < people && (men.length || women.length)) {
  const pool = (chosen.length % 2 === 0 ? men : women).length ? (chosen.length % 2 === 0 ? men : women) : (men.length ? men : women);
  chosen.push(pool.splice(Math.floor(rnd() * pool.length), 1)[0]);
}

fs.mkdirSync(out, { recursive: true });
const items = [];
for (const id of chosen) {
  const flacs = [];
  for (const ch of fs.readdirSync(path.join(base, id))) {
    for (const f of fs.readdirSync(path.join(base, id, ch))) if (f.endsWith('.flac')) flacs.push(path.join(base, id, ch, f));
  }
  flacs.sort();
  for (let i = 0; i < perPerson && flacs.length; i++) {
    const f = flacs.splice(Math.floor(rnd() * flacs.length), 1)[0];
    // Mostly sentence-length, one in six short like "yeah, okay".
    const seconds = i % 6 === 5 ? 1 + rnd() : 3 + rnd() * 5;
    items.push({ id, src: f, seconds });
  }
}
for (let i = items.length - 1; i > 0; i--) {
  const j = Math.floor(rnd() * (i + 1));
  [items[i], items[j]] = [items[j], items[i]];
}

const manifest = items.map((it, i) => {
  const file = `${String(i + 1).padStart(2, '0')}-${it.id}.wav`;
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', it.src, '-t', it.seconds.toFixed(2), '-ar', '16000', '-ac', '1', path.join(out, file)]);
  return { file, speaker: `${it.id}-${gender[it.id]}` };
});
fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log(`wrote ${manifest.length} lines from ${chosen.length} people (${chosen.map((id) => `${id}${gender[id]}`).join(', ')}) to ${out}`);
