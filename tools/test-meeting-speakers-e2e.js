'use strict';

// End to end, several people: start Yapanese with a timed meeting, play a
// scripted conversation (tools/make-meeting-fixture.ps1) through the speakers so
// loopback captures it as the call, then check the saved transcript names the
// right number of people and puts each line under the right one.
//
//   node tools/test-meeting-speakers-e2e.js <fixtureDir> [--shot <png>] [--mode en|th|th-en]
//
// --mode sets languageMode in the app's settings.json for the run (the app has
// no env hook for it) and puts the file back exactly as it was afterwards.
//
// Needs the voiceprint model installed (the app fetches it on first launch).

const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const args = process.argv.slice(2);
const fixture = args[0];
const shot = args.includes('--shot') ? args[args.indexOf('--shot') + 1] : null;
const mode = args.includes('--mode') ? args[args.indexOf('--mode') + 1] : null;
if (mode && mode !== 'en' && mode !== 'th' && mode !== 'th-en') { console.error('--mode must be en, th or th-en'); process.exit(2); }
const manifest = JSON.parse(fs.readFileSync(path.join(fixture, 'manifest.json'), 'utf8').replace(/^﻿/, ''));
const dir = path.join(os.homedir(), 'Documents', 'Yapanese Meetings');
const before = new Set(fs.existsSync(dir) ? fs.readdirSync(dir) : []);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ps = (script) => execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8' });

const words = (t) => t.toLowerCase().replace(/[^a-z0-9\s']/g, ' ').split(/\s+/).filter(Boolean);

// languageMode lives in the settings store (userData = %APPDATA%/Yapanese, the
// productName); swap it in and put back only that key, after the app has exited.
const { swapLanguageMode } = require('./lib/settings-swap');
const settingsFile = path.join(process.env.APPDATA || '', 'Yapanese', 'settings.json');
let swap = null;
let app = null;
function stopApp() {
  return new Promise((resolve) => {
    if (!app || app.exitCode !== null || app.signalCode) return resolve();
    const t = setTimeout(resolve, 5000);
    app.once('exit', () => { clearTimeout(t); resolve(); });
    app.kill();
  });
}
async function cleanup() {
  await stopApp();
  if (swap) swap.restore();
}
process.on('exit', () => { if (swap) swap.restore(); });
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
  try { process.on(sig, () => { cleanup().then(() => process.exit(130)); }); } catch { /* not supported here */ }
}

(async () => {
  if (mode) swap = swapLanguageMode(settingsFile, mode);
  console.log(`language mode: ${mode || '(as saved)'}`);
  const playlist = manifest.map((m) => `'${path.join(fixture, m.file).replace(/'/g, "''")}'`).join(',');
  const seconds = Math.ceil(manifest.length * 6) + 15;
  app = spawn(require('electron'), ['.', '--hidden'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, YAPANESE_MEETING_TEST_SECONDS: String(seconds) },
    stdio: 'ignore',
  });
  await wait(8000);
  const started = Date.now();
  const player = spawn('powershell.exe', ['-NoProfile', '-Command',
    `foreach ($f in @(${playlist})) { (New-Object Media.SoundPlayer $f).PlaySync(); Start-Sleep -Milliseconds 500 }`]);
  if (shot) {
    await wait(45000);
    ps(`Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
[System.Drawing.Graphics]::FromImage($bmp).CopyFromScreen(0, 0, 0, 0, $bmp.Size)
$bmp.Clone((New-Object System.Drawing.Rectangle ($b.Width - 520), 0, 520, 420), $bmp.PixelFormat).Save('${shot}')`);
  }
  await new Promise((r) => player.on('exit', r));
  console.log(`played ${manifest.length} lines in ${((Date.now() - started) / 1000).toFixed(0)}s`);

  let file = null;
  for (let t = 0; t < seconds + 90 && !file; t++) {
    await wait(1000);
    const log = fs.readFileSync(path.join(os.tmpdir(), 'yapanese-debug.log'), 'utf8');
    const fresh = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((f) => !before.has(f));
    if (fresh.length && /meeting: finished/.test(log.split('meeting: starting').pop())) file = path.join(dir, fresh[0]);
  }
  await cleanup();
  if (!file) { console.log('FAIL: no finished transcript'); process.exit(1); }
  const text = fs.readFileSync(file, 'utf8');
  console.log(text);

  // Each transcript turn: [h:mm:ss] Label: words
  // The section of lines dropped as echo (listed at the end) is not part of the transcript proper.
  const turns = [...text.split('Removed as speaker echo')[0].matchAll(/^\[[\d:]+\] ([^:]+): (.*)$/gm)].map((m) => ({ label: m[1], words: new Set(words(m[2])) }));
  const meLines = turns.filter((t) => t.label === 'Me');
  // Put each scripted line under the turn that holds most of its words,
  // searching forward only: the script and the transcript run in the same
  // order, so a late "Okay." must not match an early turn that also says okay.
  let from = 0;
  // Fixtures without a script (tools/make-libri-fixture.js) cannot be paired up:
  // only the number of people and the echoes are checked.
  const scripted = manifest.every((m) => m.text);
  const pairs = scripted ? manifest.map((m) => {
    const w = words(m.text);
    let best = -1;
    let score = 0;
    for (let k = from; k < turns.length; k++) {
      if (turns[k].label === 'Me') continue;
      const s = w.filter((x) => turns[k].words.has(x)).length / w.length;
      if (s > score) { score = s; best = k; }
      if (s === 1) break;
    }
    if (score < 0.5) return { truth: m.speaker, label: null };
    from = best;
    return { truth: m.speaker, label: turns[best].label };
  }) : [];
  const found = pairs.filter((p) => p.label);
  const counts = new Map();
  for (const p of found) counts.set(`${p.label}|${p.truth}`, (counts.get(`${p.label}|${p.truth}`) || 0) + 1);
  const usedL = new Set(); const usedT = new Set(); let right = 0;
  for (const [k, n] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
    const [l, t] = k.split('|');
    if (usedL.has(l) || usedT.has(t)) continue;
    usedL.add(l); usedT.add(t); right += n;
  }
  const people = new Set(manifest.map((m) => m.speaker)).size;
  const labels = new Set(turns.filter((t) => t.label !== 'Me').map((t) => t.label));
  const acc = right / manifest.length;
  const said = scripted ? `transcribed ${found.length}/${manifest.length} lines; ${(acc * 100).toFixed(0)}% under the right person` : 'no script in this fixture, right-person not scored';
  console.log(`${said}; ${labels.size} people found (${[...labels].join(', ')}); ${meLines.length} echoed "Me" turns`);
  const ok = (!scripted || acc >= 0.85) && labels.size === people && meLines.length === 0;
  console.log(ok ? 'PASS' : 'FAIL');
  process.exit(ok ? 0 : 1);
})().catch(async (e) => { console.error(e); await cleanup(); process.exit(1); });
