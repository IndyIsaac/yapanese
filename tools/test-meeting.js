'use strict';

/**
 * Pure parts of meeting mode: parsing whisper's timestamped output, merging
 * the two speakers by time, and formatting the transcript file.
 *
 *   node tools/test-meeting.js
 */

const assert = require('node:assert/strict');
const {
  parseTimestamped, shiftLines, mergeLines, formatTranscript, formatClock, meetingFileName, createSession, dropEchoes, groupSentences, dropRepeats,
} = require('../src/main/meeting');

let failed = 0;
function test(name, fn) {
  try { fn(); console.log('ok  ', name); }
  catch (err) { failed++; console.log('FAIL', name, '\n     ', err.message); }
}

test('parses whisper-cli timestamped lines', () => {
  const out = [
    '[00:00:00.000 --> 00:00:02.480]   Hello there.',
    '[00:00:02.480 --> 00:00:05.120]   How are you doing?',
    '',
  ].join('\r\n');
  assert.deepEqual(parseTimestamped(out), [
    { startMs: 0, endMs: 2480, text: 'Hello there.' },
    { startMs: 2480, endMs: 5120, text: 'How are you doing?' },
  ]);
});

test('parses hours and drops non-speech annotations and blank text', () => {
  const out = [
    '[01:02:03.500 --> 01:02:04.000]   [BLANK_AUDIO]',
    '[01:02:04.000 --> 01:02:06.000]   (music)',
    '[01:02:06.000 --> 01:02:07.000]   ',
    '[01:02:07.000 --> 01:02:08.000]   Right.',
    'some stray log line',
  ].join('\n');
  assert.deepEqual(parseTimestamped(out), [
    { startMs: 3727000, endMs: 3728000, text: 'Right.' },
  ]);
});

test('groupSentences rebuilds sentences from word timestamps, splitting at every full stop', () => {
  const words = [
    { startMs: 0, endMs: 400, text: 'Okay.' },
    { startMs: 900, endMs: 1100, text: 'Let' },
    { startMs: 1100, endMs: 1300, text: 'us' },
    { startMs: 1300, endMs: 1700, text: 'start?' },
    { startMs: 1800, endMs: 2100, text: 'Sure' },
    // a long gap ends a sentence even without punctuation
    { startMs: 4000, endMs: 4300, text: 'right' },
    { startMs: 4300, endMs: 4600, text: 'now' },
  ];
  assert.deepEqual(groupSentences(words), [
    { startMs: 0, endMs: 400, text: 'Okay.' },
    { startMs: 900, endMs: 1700, text: 'Let us start?' },
    { startMs: 1800, endMs: 2100, text: 'Sure' },
    { startMs: 4000, endMs: 4600, text: 'right now' },
  ]);
});

test('dropRepeats collapses whisper\'s repeat loops ("Okay. Okay. Okay.") to one', () => {
  const s = (t, at) => ({ startMs: at, endMs: at + 300, text: t });
  assert.deepEqual(
    dropRepeats([s('Okay.', 0), s('Okay.', 300), s('okay', 600), s('Thanks everyone.', 900), s('Okay.', 2000)]).map((x) => x.text),
    ['Okay.', 'Thanks everyone.', 'Okay.'],
  );
});

test('shiftLines offsets times and tags the speaker', () => {
  assert.deepEqual(
    shiftLines([{ startMs: 100, endMs: 900, text: 'Hi' }], 60000, 'Them'),
    [{ startMs: 60100, endMs: 60900, text: 'Hi', speaker: 'Them' }],
  );
});

test('mergeLines orders both speakers by start time', () => {
  const merged = mergeLines([
    { startMs: 5000, endMs: 6000, text: 'b', speaker: 'Them' },
    { startMs: 1000, endMs: 2000, text: 'a', speaker: 'Me' },
    { startMs: 9000, endMs: 9500, text: 'c', speaker: 'Me' },
  ]);
  assert.deepEqual(merged.map((l) => l.text), ['a', 'b', 'c']);
});

test('formatClock renders h:mm:ss', () => {
  assert.equal(formatClock(0), '0:00:00');
  assert.equal(formatClock(65000), '0:01:05');
  assert.equal(formatClock(3727000), '1:02:07');
});

test('formatTranscript groups consecutive lines from the same speaker', () => {
  const text = formatTranscript({
    title: 'Meeting 2026-11-15 14:30',
    lines: [
      { startMs: 1000, endMs: 2000, text: 'Hello.', speaker: 'Me' },
      { startMs: 2100, endMs: 3000, text: 'Can you hear me?', speaker: 'Me' },
      { startMs: 4000, endMs: 5000, text: 'Yes, loud and clear.', speaker: 'Them' },
    ],
  });
  assert.equal(text, [
    'Meeting 2026-11-15 14:30',
    '',
    '[0:00:01] Me: Hello. Can you hear me?',
    '[0:00:04] Them: Yes, loud and clear.',
    '',
  ].join('\n'));
});

test('formatTranscript lists removed lines in a marked section, and omits it when there are none', () => {
  const lines = [{ startMs: 1000, endMs: 2000, text: 'Hello.', speaker: 'Them' }];
  const none = formatTranscript({ title: 'T', lines, removed: [] });
  assert.equal(none, formatTranscript({ title: 'T', lines }));
  assert.ok(!/Removed/.test(none));
  const text = formatTranscript({ title: 'T', lines, removed: [{ startMs: 65000, endMs: 66000, text: 'was this me?', speaker: 'Me' }] });
  assert.equal(text, ['T', '', '[0:00:01] Them: Hello.', '', 'Removed as speaker echo (check if any of these were you):', '[0:01:05] Me: was this me?', ''].join('\n'));
});

test('meetingFileName is filesystem-safe and sortable', () => {
  const d = new Date(2026, 10, 15, 9, 5);
  assert.equal(meetingFileName(d), '2026-11-15 0905 Meeting.txt');
});

test('dropEchoes removes Me lines that repeat nearby Them speech (speaker bleed)', () => {
  const lines = [
    { startMs: 1000, endMs: 4000, text: 'The quarterly budget review is on Thursday.', speaker: 'Them' },
    { startMs: 1300, endMs: 4200, text: 'The quarterly budget review is Thursday', speaker: 'Me' },
    { startMs: 5000, endMs: 6000, text: 'Please bring the numbers.', speaker: 'Them' },
    { startMs: 5200, endMs: 6100, text: 'Please bring the numbers.', speaker: 'Me' },
    { startMs: 7000, endMs: 9000, text: 'Sure, I will send them tonight.', speaker: 'Me' },
  ];
  assert.deepEqual(dropEchoes(lines).map((l) => `${l.speaker}:${l.text}`), [
    'Them:The quarterly budget review is on Thursday.',
    'Them:Please bring the numbers.',
    'Me:Sure, I will send them tonight.',
  ]);
});

test('dropEchoes keeps a short real reply and ignores matches far apart in time', () => {
  const lines = [
    { startMs: 1000, endMs: 2000, text: 'Can you hear me?', speaker: 'Them' },
    { startMs: 2500, endMs: 3000, text: 'Yes.', speaker: 'Me' },
    { startMs: 60000, endMs: 62000, text: 'Can you hear me?', speaker: 'Me' },
  ];
  assert.equal(dropEchoes(lines).length, 3);
});

test('dropEchoes drops a misheard echo playing at the same moment, keeps a later partial reply', () => {
  const lines = [
    { startMs: 22000, endMs: 24500, text: 'Yes, finance signed it off.', speaker: 'Them' },
    { startMs: 22100, endMs: 24400, text: 'yes finance side of off', speaker: 'Me' },
    // Two seconds later, sharing some words: a real reply.
    { startMs: 27000, endMs: 29000, text: 'Great, so finance is done then', speaker: 'Me' },
  ];
  assert.deepEqual(dropEchoes(lines).map((l) => `${l.speaker}@${l.startMs}`), ['Them@22000', 'Me@27000']);
});

test('dropEchoes drops a one-word echo heard inside a Them sentence at the same moment', () => {
  const lines = [
    { startMs: 3000, endMs: 6000, text: 'Okay, thanks everyone for joining.', speaker: 'Them' },
    { startMs: 3100, endMs: 3600, text: 'OK.', speaker: 'Me' },   // whisper spells it either way
    // Same word, but said well after the Them line ended: a real reply.
    { startMs: 8000, endMs: 8400, text: 'Okay.', speaker: 'Me' },
  ];
  assert.deepEqual(dropEchoes(lines).map((l) => `${l.speaker}@${l.startMs}`), ['Them@3000', 'Me@8000']);
});

async function testAsync(name, fn) {
  try { await fn(); console.log('ok  ', name); }
  catch (err) { failed++; console.log('FAIL', name, '\n     ', err.message); }
}

(async () => {
await testAsync('session reports each segment\'s new lines, shifted and tagged', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yap-meeting-'));
  const seen = [];
  const session = createSession({
    outDir: tmp, tempDir: path.join(tmp, 'seg'),
    now: () => new Date(2026, 10, 19, 10, 0),
    transcribeSegment: async () => ({ ok: true, text: '[00:00:01.000 --> 00:00:02.000]   Hello.' }),
    onLines: (lines) => seen.splice(0, seen.length, ...lines),
  });
  await session.addSegment({ speaker: 'Them', offsetMs: 10000, pcm: Buffer.alloc(3200), sampleRate: 16000 });
  const res = await session.finish();
  assert.deepEqual(seen, [{ startMs: 11000, endMs: 12000, text: 'Hello.', speaker: 'Them', voice: null, label: 'Them' }]);
  assert.deepEqual(session.lines(), seen);
  assert.match(res.text, /\[0:00:11\] Them: Hello\./);
  fs.rmSync(tmp, { recursive: true, force: true });
});

await testAsync('fixText (the word fixes) runs on whole lines, so a two-word phrase built from engine words is fixed', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yap-fix-'));
  const session = createSession({
    outDir: tmp, tempDir: path.join(tmp, 'seg'),
    transcribeSegment: async () => ({ ok: true, text: 'call Sa Rah.', words: [
      { startMs: 0, endMs: 300, text: 'call' }, { startMs: 300, endMs: 500, text: 'Sa' }, { startMs: 500, endMs: 900, text: 'Rah.' }] }),
    fixText: (t) => t.replace('Sa Rah', 'Sarah'),
  });
  await session.addSegment({ speaker: 'Them', offsetMs: 0, pcm: Buffer.alloc(3200), sampleRate: 16000 });
  await session.finish();
  assert.deepEqual(session.lines().map((l) => l.text), ['call Sarah.']);
  fs.rmSync(tmp, { recursive: true, force: true });
});

await testAsync('keepAudio saves every segment and quiet stretch beside the transcript, with a manifest to replay it', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yap-keep-'));
  const make = (keepAudio) => createSession({
    outDir: path.join(tmp, keepAudio ? 'on' : 'off'), tempDir: path.join(tmp, 'seg'),
    now: () => new Date(2026, 10, 19, 10, 0),
    transcribeSegment: async () => ({ ok: true, text: '[00:00:01.000 --> 00:00:02.000]   Hello.' }),
    keepAudio,
  });
  const on = make(true);
  await on.addSegment({ speaker: 'Them', offsetMs: 10000, pcm: Buffer.alloc(3200, 1), sampleRate: 16000 });
  on.addLevels({ speaker: 'Me', offsetMs: 12000, pcm: Buffer.alloc(1600, 2), sampleRate: 16000 });
  await on.addSegment({ speaker: 'Me', offsetMs: 13000, pcm: Buffer.alloc(3200, 3), sampleRate: 16000 });
  const res = await on.finish();
  assert.equal(res.audioDir, res.filePath.replace(/\.txt$/, ' audio'));
  const manifest = JSON.parse(fs.readFileSync(path.join(res.audioDir, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.segments.map((s) => [s.kind, s.speaker, s.offsetMs]),
    [['segment', 'Them', 10000], ['levels', 'Me', 12000], ['segment', 'Me', 13000]]);
  assert.equal(manifest.sampleRate, 16000);
  for (const s of manifest.segments) assert.ok(fs.statSync(path.join(res.audioDir, s.file)).size > 44, s.file);

  const off = make(false);
  await off.addSegment({ speaker: 'Them', offsetMs: 0, pcm: Buffer.alloc(3200), sampleRate: 16000 });
  const resOff = await off.finish();
  assert.equal(resOff.audioDir, null);
  assert.deepEqual(fs.readdirSync(path.join(tmp, 'off')).filter((n) => !n.endsWith('.txt')), []);
  fs.rmSync(tmp, { recursive: true, force: true });
});

await testAsync('session labels different voices, carries short lines, and renames', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yap-voices-'));
  let view = [];
  // A segment's "voice" is the constant value its samples hold.
  const segment = (value, seconds) => {
    const b = Buffer.alloc(16000 * 2 * seconds);
    for (let i = 0; i < b.length; i += 2) b.writeInt16LE(value, i);
    return b;
  };
  const whisperFor = {
    3: '[00:00:00.000 --> 00:00:02.000]   Hello from the first person.\n[00:00:02.000 --> 00:00:02.300]   Okay.',
    4: '[00:00:00.000 --> 00:00:02.500]   And this is somebody else.',
  };
  const session = createSession({
    outDir: tmp, tempDir: path.join(tmp, 'seg'),
    now: () => new Date(2026, 10, 19, 11, 0),
    transcribeSegment: async ({ durationSeconds }) => ({ ok: true, text: whisperFor[Math.round(durationSeconds)] }),
    embedVoice: (samples) => (samples[0] > 0.2 ? Float32Array.of(0, 1, 0) : Float32Array.of(1, 0, 0)),
    onLines: (lines) => { view = lines; },
  });
  await session.addSegment({ speaker: 'Them', offsetMs: 0, pcm: segment(3000, 3), sampleRate: 16000 });
  assert.deepEqual(view.map((l) => l.label), ['Them', 'Them'], 'one voice so far reads as Them');
  await session.addSegment({ speaker: 'Them', offsetMs: 5000, pcm: segment(12000, 4), sampleRate: 16000 });
  assert.deepEqual(view.map((l) => l.label), ['Speaker 1', 'Speaker 1', 'Speaker 2']);
  assert.ok(view.every((l) => !('print' in l)), 'voiceprints stay out of what the panel gets');

  session.rename(2, 'Sarah');
  const res = await session.finish();
  assert.match(res.text, /Speaker 1: Hello from the first person\. Okay\./);
  assert.match(res.text, /Sarah: And this is somebody else\./);
  assert.match(fs.readFileSync(res.filePath, 'utf8'), /Sarah:/);
  fs.rmSync(tmp, { recursive: true, force: true });
});

await testAsync('session turns engine words into sentence lines', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yap-words-'));
  const session = createSession({
    outDir: tmp, tempDir: path.join(tmp, 'seg'),
    now: () => new Date(2026, 10, 19, 10, 0),
    transcribeSegment: async () => ({ ok: true, text: 'Hello there. How are you?', words: [
      { startMs: 0, endMs: 400, text: 'Hello' }, { startMs: 400, endMs: 800, text: 'there.' },
      { startMs: 3000, endMs: 3300, text: 'How' }, { startMs: 3300, endMs: 3500, text: 'are' }, { startMs: 3500, endMs: 3900, text: 'you?' },
    ] }),
  });
  await session.addSegment({ speaker: 'Them', offsetMs: 1000, pcm: Buffer.alloc(16000 * 2 * 5), sampleRate: 16000 });
  const lines = session.lines();
  assert.ok(lines.length >= 1);
  assert.equal(lines.map((l) => l.text).join(' '), 'Hello there. How are you?');
  assert.equal(lines[0].startMs, 1000, 'shifted by the segment offset');
  fs.rmSync(tmp, { recursive: true, force: true });
});

await testAsync('plain text without timings becomes one voiceprinted line spanning the segment', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yap-plain-'));
  const embedded = [];
  const thai = '\u0e2a\u0e27\u0e31\u0e2a\u0e14\u0e35 hello';
  const session = createSession({
    outDir: tmp, tempDir: path.join(tmp, 'seg'),
    now: () => new Date(2026, 10, 19, 10, 0),
    transcribeSegment: async () => ({ ok: true, text: thai }),
    embedVoice: (samples) => { embedded.push(samples.length); return Float32Array.of(1, 0, 0); },
  });
  await session.addSegment({ speaker: 'Them', offsetMs: 2000, pcm: Buffer.alloc(16000 * 2 * 6), sampleRate: 16000 });
  const lines = session.lines();
  assert.equal(lines.length, 1);
  assert.equal(lines[0].text, thai);
  assert.equal(lines[0].startMs, 2000);
  assert.equal(lines[0].endMs, 8000);
  assert.deepEqual(embedded, [16000 * 6], 'one voiceprint over the whole segment');
  fs.rmSync(tmp, { recursive: true, force: true });
});

await testAsync('session drops Me lines that are the call heard through the speakers, keeps my own voice', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yap-bleed-'));
  // Speech-like: noise shaped by a syllable-rate envelope. The mic hears the
  // call 36 dB down and 40 ms late, over a little room noise.
  let seed = 1;
  const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32 - 0.5; };
  const SR = 16000;
  const call = new Float32Array(16 * SR);
  for (let i = 0; i < call.length; i++) call[i] = rand() * 0.28 * Math.max(0, Math.sin(2 * Math.PI * 4 * i / SR)) ** 2;
  const mic = new Float32Array(16 * SR);
  for (let i = 0; i < mic.length; i++) mic[i] = rand() * 0.0014 + (i >= 640 ? call[i - 640] * 0.015 : 0);
  // My own voice over the call from 12 s, well above the bleed.
  for (let i = 12 * SR; i < 15 * SR; i++) mic[i] += rand() * 0.03 * Math.max(0, Math.sin(2 * Math.PI * 3 * i / SR + 1)) ** 2;
  const pcm = (a) => { const b = Buffer.alloc(a.length * 2); a.forEach((v, i) => b.writeInt16LE(Math.round(v * 32767), i * 2)); return b; };
  const session = createSession({
    outDir: tmp, tempDir: path.join(tmp, 'seg'),
    now: () => new Date(2026, 10, 25, 9, 0),
    transcribeSegment: async ({ wavPath }) => {
      const who = /-Me\.wav$/.test(wavPath) ? 'mine' : 'theirs';
      return { ok: true, words: [{ startMs: 200, endMs: 1800, text: `${who} first.` }, { startMs: 2200, endMs: 3800, text: `${who} second.` }] };
    },
  });
  for (let s = 0; s < 16; s += 4) {
    session.addSegment({ speaker: 'Them', offsetMs: s * 1000, pcm: pcm(call.subarray(s * SR, (s + 4) * SR)), sampleRate: SR });
    session.addSegment({ speaker: 'Me', offsetMs: s * 1000, pcm: pcm(mic.subarray(s * SR, (s + 4) * SR)), sampleRate: SR });
  }
  const res = await session.finish();
  const mine = session.lines().filter((l) => l.speaker === 'Me').map((l) => l.startMs);
  assert.deepEqual(mine, [12200, 14200], 'only the lines where I spoke are left');
  assert.equal(session.lines().filter((l) => l.speaker === 'Them').length, 8);
  // The Me lines in the body (before the removed section) are only mine.
  const [body, removed] = res.text.split('Removed as speaker echo (check if any of these were you):');
  assert.deepEqual([...body.matchAll(/\[(\S+)\] Me: /g)].map((m) => m[1]), ['0:00:12', '0:00:14']);
  // Dropped lines are not silently lost: they are listed at the end, in time order.
  assert.ok(removed, 'the removed section is present');
  assert.deepEqual([...removed.matchAll(/\[(\S+)\] Me: (.+)/g)].map((m) => `${m[1]} ${m[2]}`),
    ['0:00:00 mine first.', '0:00:02 mine second.', '0:00:04 mine first.', '0:00:06 mine second.', '0:00:08 mine first.', '0:00:10 mine second.']);
  assert.equal(fs.readFileSync(session.filePath, 'utf8'), res.text, 'and in the saved file');
  fs.rmSync(tmp, { recursive: true, force: true });
});

await testAsync('with headphones, my voice over the call is kept: quiet mic stretches still deliver their levels', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yap-headphones-'));
  let seed = 3;
  const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32 - 0.5; };
  const SR = 16000;
  const SECONDS = 40;
  const call = new Float32Array(SECONDS * SR);
  for (let i = 0; i < call.length; i++) call[i] = rand() * 0.28 * Math.max(0, Math.sin(2 * Math.PI * 4 * i / SR)) ** 2;
  // Headphones: the mic hears only the room, and me from time to time.
  const mic = new Float32Array(SECONDS * SR);
  for (let i = 0; i < mic.length; i++) mic[i] = rand() * 0.0014;
  for (const t of [4, 12, 20, 28]) for (let i = t * SR; i < (t + 3) * SR; i++) mic[i] += rand() * 0.07 * Math.max(0, Math.sin(2 * Math.PI * 3 * i / SR + 1)) ** 2;
  const pcm = (a) => { const b = Buffer.alloc(a.length * 2); a.forEach((v, i) => b.writeInt16LE(Math.round(v * 32767), i * 2)); return b; };
  const session = createSession({
    outDir: tmp, tempDir: path.join(tmp, 'seg'),
    now: () => new Date(2026, 10, 25, 10, 0),
    transcribeSegment: async ({ wavPath }) => {
      const who = /-Me\.wav$/.test(wavPath) ? 'mine' : 'theirs';
      return { ok: true, words: [{ startMs: 200, endMs: 1800, text: `${who} first.` }, { startMs: 2200, endMs: 3800, text: `${who} second.` }] };
    },
  });
  // What the capture window does: a segment too quiet to transcribe (peak
  // under 0.01) still sends its levels.
  let quiet = 0;
  for (let s = 0; s < SECONDS; s += 4) {
    for (const [speaker, a] of [['Them', call], ['Me', mic]]) {
      const part = a.subarray(s * SR, (s + 4) * SR);
      const peak = part.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
      const seg = { speaker, offsetMs: s * 1000, pcm: pcm(part), sampleRate: SR };
      if (peak < 0.01) { quiet++; session.addLevels(seg); } else session.addSegment(seg);
    }
  }
  assert.ok(quiet >= 5, 'most of the mic was too quiet to send');
  await session.finish();
  const mine = session.lines().filter((l) => l.speaker === 'Me').map((l) => l.startMs);
  assert.deepEqual(mine, [4200, 6200, 12200, 14200, 20200, 22200, 28200, 30200]);
  fs.rmSync(tmp, { recursive: true, force: true });
});

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
})();
