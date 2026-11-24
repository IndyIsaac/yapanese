'use strict';

// End-to-end meeting mode: start Yapanese with a timed meeting, speak a known
// sentence through the speakers with Windows text-to-speech (that is "Them",
// captured by loopback), and check the transcript file.
//
//   node tools/test-meeting-e2e.js

const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SECONDS = 40;
const SENTENCE = 'The quarterly budget review is scheduled for Thursday afternoon. Please bring the marketing numbers.';
const dir = path.join(os.homedir(), 'Documents', 'Yapanese Meetings');
const before = new Set(fs.existsSync(dir) ? fs.readdirSync(dir) : []);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const electron = require('electron');
  const app = spawn(electron, ['.', '--hidden'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, YAPANESE_MEETING_TEST_SECONDS: String(SECONDS) },
    stdio: 'ignore',
  });
  await wait(8000);
  for (let i = 0; i < 2; i++) {
    execFileSync('powershell.exe', ['-NoProfile', '-Command',
      `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.Volume = 100; $s.Speak('${SENTENCE}')`]);
    await wait(2000);
  }
  // Meeting stops at SECONDS; give the last segments time to transcribe.
  let file = null;
  for (let t = 0; t < 120 && !file; t++) {
    await wait(1000);
    const fresh = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((f) => !before.has(f));
    if (fresh.length && t > SECONDS) {
      const p = path.join(dir, fresh[0]);
      if (fs.readFileSync(p, 'utf8').includes('Them:')) file = p;
    }
  }
  app.kill();
  if (!file) { console.log('FAIL: no transcript with a "Them:" line'); process.exit(1); }
  const text = fs.readFileSync(file, 'utf8');
  console.log(text);
  // Speaker bleed: the mic hears the speakers. Those lines must not come back as "Me".
  // Lines dropped as echo are listed after a marked heading at the end: not part of the transcript proper.
  const body = text.split('Removed as speaker echo')[0];
  const echoed = /\] Me: .*(budget|marketing)/i.test(body);
  if (echoed) console.log('FAIL: the call audio was echoed back as Me');
  const ok = /budget/i.test(text) && /thursday/i.test(text) && !echoed;
  console.log(ok ? 'PASS' : 'FAIL: expected words missing');
  process.exit(ok ? 0 : 1);
})();
