'use strict';

// Pure parts of tools/make-tinglish-fixture.js: pause splitting and the
// transcript.tsv round trip. Plain Node.
const assert = require('node:assert');
const { splitAtPauses, parseTranscript, formatTranscript, validateRows, buildManifest } = require('./make-tinglish-fixture');

const RATE = 16000;
// Speech stand-in: a loud tone. Silence: zeros.
function build(parts) {
  const out = [];
  for (const [kind, sec] of parts) {
    const n = Math.round(sec * RATE);
    for (let i = 0; i < n; i++) out.push(kind === 's' ? 0.3 * Math.sin(i * 0.2) : 0);
  }
  return Float32Array.from(out);
}

// Three 4 s phrases separated by 1 s pauses -> three clips, cut inside the pauses.
let clips = splitAtPauses(build([['s', 4], ['p', 1], ['s', 4], ['p', 1], ['s', 4]]), RATE);
assert.strictEqual(clips.length, 3);
assert.ok(clips[0].endSec > 4 && clips[0].endSec < 5, `cut in first pause, got ${clips[0].endSec}`);
assert.ok(Math.abs(clips[1].startSec - clips[0].endSec) < 0.01, 'clips are contiguous');
assert.ok(clips[2].endSec > 13.9, 'last clip runs to the end');

// A short phrase merges forward: 1.5 s + pause + 5 s is one clip.
clips = splitAtPauses(build([['s', 1.5], ['p', 1], ['s', 5]]), RATE);
assert.strictEqual(clips.length, 1);

// Pauses too short to be a breath (0.2 s) are not cut points.
clips = splitAtPauses(build([['s', 4], ['p', 0.2], ['s', 4]]), RATE);
assert.strictEqual(clips.length, 1);

// Unbroken speech is force-cut, never longer than 15 s.
clips = splitAtPauses(build([['s', 40]]), RATE);
assert.ok(clips.length >= 3);
for (const c of clips) assert.ok(c.endSec - c.startSec <= 15 + 1e-6, `clip too long: ${c.endSec - c.startSec}`);

// Long continuous speech with one pause late: still <= 15 s each.
clips = splitAtPauses(build([['s', 20], ['p', 1], ['s', 5]]), RATE);
for (const c of clips) assert.ok(c.endSec - c.startSec <= 15 + 1e-6);

// Pure silence -> no clips.
assert.strictEqual(splitAtPauses(build([['p', 5]]), RATE).length, 0);

// Transcript round trip.
const rows = [
  { clip: '001', startSec: 0, endSec: 4.5, text: 'สวัสดีครับ meeting วันนี้' },
  { clip: '002', startSec: 4.5, endSec: 9.25, text: 'we ship friday' },
];
const tsv = formatTranscript(rows);
assert.deepStrictEqual(parseTranscript(tsv), rows);
assert.deepStrictEqual(parseTranscript('\ufeff' + tsv.replace(/\n/g, '\r\n')), rows, 'BOM and CRLF from Notepad');
assert.strictEqual(formatTranscript([{ clip: '001', startSec: 0, endSec: 1, text: 'a\tb\nc' }]).split('\n')[0].split('\t')[3], 'a b c', 'tabs/newlines in text cannot break the row');

// Validation.
const exists = (n) => n !== '002';
assert.deepStrictEqual(validateRows(rows, exists).length, 1, 'missing clip file');
assert.ok(/002/.test(validateRows(rows, exists)[0]));
assert.deepStrictEqual(validateRows(rows, () => true), []);
assert.ok(validateRows([{ ...rows[0], text: '   ' }], () => true).length === 1, 'empty text');
assert.ok(validateRows([], () => true).length === 1, 'no rows');
assert.ok(validateRows([rows[0], rows[0]], () => true).some((e) => /duplicate/.test(e)));
assert.throws(() => parseTranscript('001\t0\tabc\ttext'), /line 1/);
assert.throws(() => parseTranscript('001\t0'), /line 1/);
assert.strictEqual(parseTranscript('001\t0\t1')[0].text, '', 'a row with no text column parses; validate rejects it');

// Manifest in bench-thai's set layout: {file,text,seconds}.
assert.deepStrictEqual(buildManifest(rows), [
  { file: 'clips/001.wav', text: 'สวัสดีครับ meeting วันนี้', seconds: 4.5 },
  { file: 'clips/002.wav', text: 'we ship friday', seconds: 4.75 },
]);

console.log('all passed');
