'use strict';

/**
 * Pure parts of meeting mode: parsing whisper's timestamped output, merging
 * the two speakers by time, and formatting the transcript file.
 *
 *   node tools/test-meeting.js
 */

const assert = require('node:assert/strict');
const {
  parseTimestamped, shiftLines, mergeLines, formatTranscript, formatClock, meetingFileName, createSession, dropEchoes,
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
  assert.deepEqual(seen, [{ startMs: 11000, endMs: 12000, text: 'Hello.', speaker: 'Them' }]);
  assert.deepEqual(session.lines(), seen);
  assert.match(res.text, /\[0:00:11\] Them: Hello\./);
  fs.rmSync(tmp, { recursive: true, force: true });
});

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
})();
