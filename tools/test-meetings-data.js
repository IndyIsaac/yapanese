'use strict';

// What main reads for the Meetings view: loudness envelopes from kept WAVs,
// the day's meetings and dictations, and a guard on which audio files a
// renderer may ask for. Runs on temp folders with real small WAVs.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const D = require('../src/main/meetings-data');
const { wavBuffer } = require('../src/main/meeting');

const RATE = 16000;
function wav(parts) {
  const samples = [];
  for (const [kind, sec] of parts) {
    const n = Math.round(sec * RATE);
    for (let i = 0; i < n; i++) samples.push(kind === 's' ? Math.round(12000 * Math.sin(i * 0.2)) : 0);
  }
  const pcm = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) => pcm.writeInt16LE(v, i * 2));
  return wavBuffer(pcm, RATE);
}

// Loudness at 10 values a second.
const p = D.peaksOf(wav([['s', 1], ['q', 0.5]]));
assert.strictEqual(p.sampleRate, RATE);
assert.strictEqual(p.durationMs, 1500);
assert.strictEqual(p.peaks.length, 15);
assert.ok(p.peaks.slice(0, 10).every((v) => v > 0.2), JSON.stringify(p.peaks));
assert.ok(p.peaks.slice(10).every((v) => v < 0.01), JSON.stringify(p.peaks));
assert.strictEqual(D.peaksOf(Buffer.from('nope')), null);

// A day on disk.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yap-meet-'));
const meetingsDir = path.join(root, 'Yapanese Meetings');
const recordingsDir = path.join(root, 'Yapanese Recordings');
fs.mkdirSync(meetingsDir, { recursive: true });
fs.mkdirSync(recordingsDir, { recursive: true });
const A = '2026-12-14 1030 Meeting.txt';
fs.writeFileSync(path.join(meetingsDir, A), 'Meeting 14 Dec 10:30\n\n[0:00:01] Me: send the deck\r\n[0:00:03] Speaker 2: ok\n');
const audioDir = path.join(meetingsDir, '2026-12-14 1030 Meeting audio');
fs.mkdirSync(audioDir);
fs.writeFileSync(path.join(audioDir, '0001-segment-Me-0.wav'), wav([['s', 1]]));
fs.writeFileSync(path.join(audioDir, '0002-segment-Them-2000.wav'), wav([['s', 0.5]]));
fs.writeFileSync(path.join(audioDir, '0004-segment-Them-4000.wav'), Buffer.from('corrupt'));
fs.writeFileSync(path.join(audioDir, 'manifest.json'), JSON.stringify({ sampleRate: RATE, segments: [
  { kind: 'segment', speaker: 'Me', offsetMs: 0, file: '0001-segment-Me-0.wav' },
  { kind: 'segment', speaker: 'Them', offsetMs: 2000, file: '0002-segment-Them-2000.wav' },
  { kind: 'segment', speaker: 'Me', offsetMs: 3000, file: '0003-gone.wav' },
  { kind: 'segment', speaker: 'Them', offsetMs: 4000, file: '0004-segment-Them-4000.wav' },
] }));
const B = '2026-12-14 1500 Meeting.txt';
fs.writeFileSync(path.join(meetingsDir, B), '[0:00:02] Me: hello\n');
fs.writeFileSync(path.join(meetingsDir, '2026-12-13 0900 Meeting.txt'), '[0:00:01] Me: yesterday\n');
fs.writeFileSync(path.join(recordingsDir, '2026-12-14 160005 Dictation.wav'), wav([['s', 0.3]]));

const local = (d, h, m, s = 0) => new Date(2026, 11, d, h, m, s);
const history = [
  { id: 'm', kind: 'meeting', filePath: path.join('C:\\elsewhere', A), startedAt: local(14, 10, 30).toISOString(), durationMs: 60000, languageMode: 'th-en', text: '...' },
  { id: 'd1', startedAt: local(14, 16, 0, 5).toISOString(), durationMs: 3000, text: 'note to self' },
  { id: 'd0', startedAt: local(13, 9, 30).toISOString(), durationMs: 2000, text: 'earlier' },
];

// Envelopes per side, placed at each segment's offset; missing and corrupt files leave zeros.
const env = D.sideEnvelopes(audioDir, JSON.parse(fs.readFileSync(path.join(audioDir, 'manifest.json'), 'utf8')));
assert.strictEqual(env.rate, 10);
assert.ok(env.sides.Me.slice(0, 10).every((v) => v > 0.2));
assert.ok(env.sides.Them.slice(0, 20).every((v) => v === 0));
assert.ok(env.sides.Them.slice(20, 25).every((v) => v > 0.2));
assert.ok(env.sides.Me.slice(30).every((v) => v === 0));

assert.strictEqual(path.basename(D.recordingFor(history[1], recordingsDir)), '2026-12-14 160005 Dictation.wav');
assert.strictEqual(D.recordingFor(history[2], recordingsDir), null);

(async () => {
// Async: an hour of kept audio is hundreds of MB, and main must stay free meanwhile.
const pending = D.loadDay({ date: '2026-12-14', meetingsDir, recordingsDir, history });
assert.ok(pending && typeof pending.then === 'function', 'loadDay returns a promise');
const day = await pending;
assert.strictEqual(day.date, '2026-12-14');
assert.deepStrictEqual(day.meetings.map((m) => m.file), [A, B]);
const [ma, mb] = day.meetings;
assert.strictEqual(ma.startedAt, local(14, 10, 30).getTime());
assert.strictEqual(ma.durationMs, 60000);
assert.strictEqual(ma.mode, 'th-en');
assert.deepStrictEqual(ma.lines.map((l) => [l.clock, l.speaker, l.text]), [['0:00:01', 'Me', 'send the deck'], ['0:00:03', 'Speaker 2', 'ok']]);
assert.ok(ma.audio && ma.audio.sides.Me.length > 0);
assert.strictEqual(ma.title, 'Meeting 14 Dec 10:30');
// No history entry: still shown, start from the file name, no duration or mode.
assert.strictEqual(mb.startedAt, local(14, 15, 0).getTime());
assert.strictEqual(mb.durationMs, null);
assert.strictEqual(mb.mode, null);
assert.strictEqual(mb.audio, null);
assert.deepStrictEqual(day.dictations.map((d) => d.id), ['d1']);
assert.ok(day.dictations[0].peaks.length === 3);
assert.strictEqual(day.dictations[0].startedAt, local(14, 16, 0, 5).getTime());

assert.deepStrictEqual(D.listDays({ meetingsDir, history }), ['2026-12-14', '2026-12-13']);

// Only audio the meeting's own manifest lists, inside its own folder.
assert.strictEqual(D.segmentPath(meetingsDir, A, '0001-segment-Me-0.wav'), path.join(audioDir, '0001-segment-Me-0.wav'));
assert.strictEqual(D.segmentPath(meetingsDir, A, '..\\..\\evil.wav'), null);
assert.strictEqual(D.segmentPath(meetingsDir, A, 'unlisted.wav'), null);
assert.strictEqual(D.segmentPath(meetingsDir, '2026-12-13 0900 Meeting.txt', '0001-segment-Me-0.wav'), null);
assert.strictEqual(D.segmentPath(meetingsDir, '..\\' + A, '0001-segment-Me-0.wav'), null);
assert.deepStrictEqual(D.segments(meetingsDir, A).map((s) => [s.side, s.offsetMs, s.segFile]), [
  ['Me', 0, '0001-segment-Me-0.wav'], ['Them', 2000, '0002-segment-Them-2000.wav'],
  ['Me', 3000, '0003-gone.wav'], ['Them', 4000, '0004-segment-Them-4000.wav'],
]);
assert.deepStrictEqual(D.segments(meetingsDir, B), []);

// Opening a transcript: only a meeting file that exists in the meetings folder.
assert.strictEqual(D.meetingPath(meetingsDir, A), path.join(meetingsDir, A));
assert.strictEqual(D.meetingPath(meetingsDir, '..\\' + A), null);
assert.strictEqual(D.meetingPath(meetingsDir, '2026-12-01 0900 Meeting.txt'), null);
assert.strictEqual(D.meetingPath(meetingsDir, 'notes.exe'), null);

// Loudness is read once per manifest: a second load does not read the WAVs again
// (here, one removed after the first load still has its bars)...
const keptWav = path.join(audioDir, '0002-segment-Them-2000.wav');
const keptBytes = fs.readFileSync(keptWav);
fs.rmSync(keptWav);
const again = (await D.loadDay({ date: '2026-12-14', meetingsDir, recordingsDir, history })).meetings[0];
assert.ok(again.audio.sides.Them.slice(20, 25).every((v) => v > 0.2), 'cached envelope');
// ...until the manifest changes (a meeting still being written grows it).
const man = path.join(audioDir, 'manifest.json');
const json = JSON.parse(fs.readFileSync(man, 'utf8'));
json.segments.push({ kind: 'segment', speaker: 'Me', offsetMs: 9000, file: '0009-gone.wav' });
fs.writeFileSync(man, JSON.stringify(json));
const changed = (await D.loadDay({ date: '2026-12-14', meetingsDir, recordingsDir, history })).meetings[0];
assert.ok(changed.audio.sides.Them.slice(20, 25).every((v) => v === 0), 're-read after the manifest changed');
fs.writeFileSync(keptWav, keptBytes);

// A manifest that parses but has the wrong shape costs only its own audio,
// never the rest of the day.
for (const bad of [{ segments: {} }, { segments: [null, 5, 'x'] }, null, 7]) {
  fs.writeFileSync(man, JSON.stringify(bad));
  const d = await D.loadDay({ date: '2026-12-14', meetingsDir, recordingsDir, history });
  assert.deepStrictEqual(d.meetings.map((m) => m.file), [A, B], JSON.stringify(bad));
  assert.strictEqual(d.meetings[0].audio, null, JSON.stringify(bad));
  assert.strictEqual(d.meetings[0].lines.length, 2);
  assert.strictEqual(d.dictations.length, 1);
  assert.deepStrictEqual(D.segments(meetingsDir, A), []);
}

fs.rmSync(root, { recursive: true, force: true });
console.log('all passed');
})().catch((err) => { console.error(err); process.exit(1); });
