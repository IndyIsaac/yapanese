'use strict';

// The Meetings view's pure parts: when each line runs, which lanes exist and
// in what colour, the time range the day covers, and who talked how much.
const assert = require('node:assert');
const M = require('../src/renderer/meetings-logic');

const at = (h, m, s = 0, d = 14) => new Date(2026, 11, d, h, m, s).getTime();
const A = {
  file: '2026-12-14 1030 Meeting.txt', title: 'A', startedAt: at(10, 30), durationMs: 600000, mode: 'th-en',
  lines: [
    { clock: '0:00:04', speaker: 'Me', text: 'send the deck' },
    { clock: '0:00:10', speaker: 'Speaker 2', text: 'ok sounds good to me then' },
    { clock: '0:01:00', speaker: 'Me', text: 'one two three four five six seven eight nine ten eleven twelve' },
  ],
  audio: null,
};
const B = {
  file: '2026-12-14 1035 Meeting.txt', title: 'B', startedAt: at(10, 35), durationMs: 20000, mode: null,
  lines: [
    { clock: '0:00:01', speaker: 'Speaker 3', text: 'hi' },
    { clock: '0:00:03', speaker: 'Me', text: 'hello' },
    { clock: '0:00:05', speaker: 'Alice', text: 'hey' },
    { clock: '0:00:15', speaker: 'Me', text: 'one two three four five six seven eight nine ten eleven twelve' },
  ],
  audio: null,
};

assert.strictEqual(M.clockMs('0:01:10'), 70000);
assert.strictEqual(M.clockMs('1:00:00'), 3600000);

// A line ends at the next line, its word estimate (0.45 s a word + 0.6 s), or the meeting's end.
const c = M.clips(A);
assert.deepStrictEqual(c.map((x) => [x.startMs - A.startedAt, x.endMs - A.startedAt]), [[4000, 5950], [10000, 13300], [60000, 66000]]);
assert.deepStrictEqual(c.map((x) => x.lineIndex), [0, 1, 2]);
assert.strictEqual(c[1].speaker, 'Speaker 2');
assert.strictEqual(c[0].meeting, A.file);
assert.strictEqual(M.clips(B)[3].endMs - B.startedAt, 20000);

// Without a history entry, a meeting ends where its last line does.
assert.strictEqual(M.meetingEnd(A), A.startedAt + 600000);
assert.strictEqual(M.meetingEnd({ ...A, durationMs: null }), A.startedAt + 66000);

// Me first, then voices in order of first appearance; colours cycle, never red.
const day = { date: '2026-12-14', meetings: [A, B], dictations: [{ id: 'd', startedAt: at(16, 0), durationMs: 5000, peaks: null }] };
assert.deepStrictEqual(M.lanes(day), [
  { voice: 'Me', color: 'var(--ink)' },
  { voice: 'Speaker 2', color: 'var(--voice-2)' },
  { voice: 'Speaker 3', color: 'var(--voice-3)' },
  { voice: 'Alice', color: 'var(--voice-4)' },
]);
const many = { date: '2026-12-14', dictations: [], meetings: [{ ...A, lines: ['V1', 'V2', 'V3', 'V4', 'V5', 'V6'].map((v, i) => ({ clock: `0:00:0${i}`, speaker: v, text: 'x' })) }] };
assert.deepStrictEqual(M.lanes(many).map((l) => l.color), ['var(--ink)', 'var(--voice-2)', 'var(--voice-3)', 'var(--voice-4)', 'var(--voice-5)', 'var(--voice-6)', 'var(--voice-2)']);
// A day with only dictations is the Me lane alone.
assert.deepStrictEqual(M.lanes({ date: '2026-12-14', meetings: [], dictations: day.dictations }), [{ voice: 'Me', color: 'var(--ink)' }]);

// The range: 08:00 (or earlier, to the hour) to the end of activity (to the
// hour), never before 18:00; today ends at now once now is past 18:00.
assert.deepStrictEqual(M.range(day, at(14, 20)), { fromMs: at(8, 0), toMs: at(18, 0) });
assert.deepStrictEqual(M.range(day, at(19, 45)), { fromMs: at(8, 0), toMs: at(19, 45) });
const early = { date: '2026-12-14', meetings: [], dictations: [{ id: 'e', startedAt: at(7, 30), durationMs: 4000, peaks: null }] };
assert.deepStrictEqual(M.range(early, at(12, 0, 0, 20)), { fromMs: at(7, 0), toMs: at(18, 0) });
const late = { date: '2026-12-14', meetings: [], dictations: [{ id: 'l', startedAt: at(21, 9), durationMs: 60000, peaks: null }] };
assert.deepStrictEqual(M.range(late, at(12, 0, 0, 20)), { fromMs: at(8, 0), toMs: at(22, 0) });
assert.deepStrictEqual(M.range({ date: '2026-12-14', meetings: [], dictations: [] }, at(12, 0, 0, 20)), { fromMs: at(8, 0), toMs: at(18, 0) });

assert.strictEqual(M.x(at(13, 0), { fromMs: at(8, 0), toMs: at(18, 0) }, 1000), 500);

// Talk share by clip time, largest first, summing to 1.
const share = M.talkShare(A);
assert.deepStrictEqual(share.map((s) => [s.voice, s.ms]), [['Me', 7950], ['Speaker 2', 3300]]);
assert.ok(Math.abs(share.reduce((n, s) => n + s.share, 0) - 1) < 1e-9);

// Overlapping meetings: the latest one to start wins where both run.
assert.strictEqual(M.meetingAt(day, at(10, 35, 10)), B.file);
assert.strictEqual(M.meetingAt(day, at(10, 32)), A.file);
assert.strictEqual(M.meetingAt(day, at(12, 0)), null);

console.log('all passed');
