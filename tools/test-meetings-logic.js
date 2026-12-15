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
const day = { date: '2026-12-14', meetings: [A, B], dictations: [{ id: 'd', startedAt: at(16, 0), durationMs: 5000 }] };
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
const early = { date: '2026-12-14', meetings: [], dictations: [{ id: 'e', startedAt: at(7, 30), durationMs: 4000 }] };
assert.deepStrictEqual(M.range(early, at(12, 0, 0, 20)), { fromMs: at(7, 0), toMs: at(18, 0) });
const late = { date: '2026-12-14', meetings: [], dictations: [{ id: 'l', startedAt: at(21, 9), durationMs: 60000 }] };
assert.deepStrictEqual(M.range(late, at(12, 0, 0, 20)), { fromMs: at(8, 0), toMs: at(22, 0) });
assert.deepStrictEqual(M.range({ date: '2026-12-14', meetings: [], dictations: [] }, at(12, 0, 0, 20)), { fromMs: at(8, 0), toMs: at(18, 0) });

assert.strictEqual(M.x(at(13, 0), { fromMs: at(8, 0), toMs: at(18, 0) }, 1000), 500);

// Talk share by clip time, largest first, summing to 1.
const share = M.talkShare(A);
assert.deepStrictEqual(share.map((s) => [s.voice, s.ms]), [['Me', 7950], ['Speaker 2', 3300]]);
assert.ok(Math.abs(share.reduce((n, s) => n + s.share, 0) - 1) < 1e-9);

// ---- the zoomed meeting
// Fit shows it all; zooming in stops where one 3 px bar is one loudness sample.
assert.deepStrictEqual(M.zoomLimits(3600000, 720), { min: 0.2, max: 30 });
assert.deepStrictEqual(M.zoomLimits(10000, 720), { min: 72, max: 72 });      // shorter than the window: fit is the only zoom
assert.ok(Number.isFinite(M.zoomLimits(0, 720).min));
// It opens on two minutes, or the whole meeting when that is shorter.
assert.strictEqual(M.openingZoom(3600000, 720), 6);
assert.strictEqual(M.openingZoom(60000, 720), 12);
assert.strictEqual(M.clampZoom(0.01, 3600000, 720), 0.2);
assert.strictEqual(M.clampZoom(99, 3600000, 720), 30);
assert.strictEqual(M.clampZoom(6, 3600000, 720), 6);

// Zooming keeps whatever is under the pointer where it is.
assert.strictEqual(M.zoomScroll(600, 100, 6, 12), 1300);
assert.strictEqual((600 + 100) / 6, (M.zoomScroll(600, 100, 6, 12) + 100) / 12);
assert.strictEqual(M.zoomScroll(0, 100, 12, 6), 0);      // never before the start

// Ruler steps are round numbers with room for their labels.
assert.strictEqual(M.rulerStep(30), 5);
assert.strictEqual(M.rulerStep(6), 15);
assert.strictEqual(M.rulerStep(0.2), 600);
assert.strictEqual(M.rulerStep(0.0001), 3600);
assert.strictEqual(M.elapsed(0), '0:00');
assert.strictEqual(M.elapsed(95), '1:35');
assert.strictEqual(M.elapsed(3605), '1:00:05');

// Only clips touching the span are drawn.
const ids = (a, b) => M.inSpan(c, A.startedAt + a, A.startedAt + b).map((k) => k.lineIndex);
assert.deepStrictEqual(ids(0, 5000), [0]);
assert.deepStrictEqual(ids(5000, 11000), [0, 1]);
assert.deepStrictEqual(ids(20000, 50000), []);

// A click picks the line running then, else the last one before it.
assert.strictEqual(M.lineAt(A, 0), 0);
assert.strictEqual(M.lineAt(A, 4000), 0);
assert.strictEqual(M.lineAt(A, 30000), 1);
assert.strictEqual(M.lineAt(A, 9999999), 2);
assert.strictEqual(M.lineAt({ ...A, lines: [] }, 5), 0);

// How long the tracks are: the real length, and never shorter than its last line.
assert.strictEqual(M.trackMs(A), 600000);
assert.strictEqual(M.trackMs({ ...A, durationMs: null }), 66000);
assert.strictEqual(M.trackMs({ ...A, durationMs: 30000 }), 60000);
assert.ok(M.trackMs({ ...A, durationMs: null, lines: [] }) > 0);

console.log('all passed');
