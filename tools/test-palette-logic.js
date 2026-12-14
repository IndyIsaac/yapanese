'use strict';

// The palette's pure parts: reading meeting transcripts, ranking search
// results across dictations and meeting lines, and the action rows.
const assert = require('node:assert');
const P = require('../src/renderer/palette-logic');

const file = '2026-12-14 1030 Meeting.txt';
const txt = 'Standup\r\n\r\n[0:00:04] Me: send the deck ก่อนเที่ยง\r\n[0:01:10] Speaker 2: ok\r\nnot a line\r\n\r\n' +
  'Removed as speaker echo (check if any of these were you):\r\n[0:02:00] Me: echo';
const lines = P.parseMeeting(txt, file);
assert.deepStrictEqual(lines.map((l) => l.speaker), ['Me', 'Speaker 2']);
assert.strictEqual(lines[0].text, 'send the deck ก่อนเที่ยง');
assert.strictEqual(lines[0].clock, '0:00:04');
assert.strictEqual(lines[0].kind, 'meeting');
assert.strictEqual(lines[0].file, file);
assert.deepStrictEqual(P.parseMeeting('', file), []);
assert.strictEqual(P.meetingDate(file), '2026-12-14T10:30');
assert.strictEqual(P.meetingDate('notes.txt'), null);

const corpus = {
  entries: [
    { id: 'a', startedAt: '2026-12-15T09:00:00Z', text: 'Draft reply about the deck' },
    { id: 'b', startedAt: '2026-12-15T11:00:00Z', text: 'the deck is late' },
    { id: 'c', startedAt: '2026-12-15T12:00:00Z', text: '' },
  ],
  meetings: [{ file, lines }],
};
assert.deepStrictEqual(P.search(corpus, 'deck').map((i) => i.id || i.file), ['b', 'a', file]);
assert.deepStrictEqual(P.search(corpus, 'DECK late').map((i) => i.id), ['b']);
// A whole-phrase match ranks above newer results that only share the words.
const phrase = { entries: [
  { id: 'old', startedAt: '2026-12-01T09:00:00Z', text: 'reply about the deck' },
  { id: 'new', startedAt: '2026-12-15T09:00:00Z', text: 'the deck, and a reply about it' },
], meetings: [] };
assert.deepStrictEqual(P.search(phrase, 'about the deck').map((i) => i.id), ['old', 'new']);
assert.deepStrictEqual(P.search(phrase, 'reply deck').map((i) => i.id), ['new', 'old']);
const th = P.search(corpus, 'ก่อนเที่ยง');
assert.strictEqual(th.length, 1);
assert.strictEqual(th[0].kind, 'meeting');
assert.strictEqual(th[0].speaker, 'Me');
assert.strictEqual(th[0].when, '2026-12-14T10:30');
// Empty query: newest dictations, empty ones skipped.
assert.deepStrictEqual(P.search(corpus, '').map((i) => i.id), ['b', 'a']);
assert.deepStrictEqual(P.search(corpus, '   ').map((i) => i.id), ['b', 'a']);
assert.deepStrictEqual(P.search({ entries: [], meetings: [] }, ''), []);
assert.deepStrictEqual(P.search({ entries: [], meetings: [] }, 'x'), []);
const many = { entries: Array.from({ length: 30 }, (_, i) => ({ id: `e${i}`, startedAt: new Date(2026, 0, i + 1).toISOString(), text: 'deck' })), meetings: [] };
assert.strictEqual(P.search(many, 'deck').length, 8);
assert.strictEqual(P.search(many, 'deck', 3).length, 3);

assert.deepStrictEqual(P.actions('', { meetingOn: false }).map((a) => a.label), ['Start a meeting', 'Open Settings']);
assert.deepStrictEqual(P.actions('meet', { meetingOn: true }).map((a) => a.label), ['Stop the meeting']);
assert.deepStrictEqual(P.actions('settings', { meetingOn: false }).map((a) => a.id), ['settings']);
assert.deepStrictEqual(P.actions('deck', { meetingOn: false }), []);

console.log('all passed');

// The palette reads what meeting.js writes: same heading, same line shape.
const meeting = require('../src/main/meeting');
assert.strictEqual(P.REMOVED_HEADING, meeting.REMOVED_HEADING);
const written = meeting.formatTranscript({ title: 'T', lines: [{ speaker: 'Me', startMs: 4000, endMs: 6000, text: 'hello there' }] });
assert.deepStrictEqual(P.parseMeeting(written, file).map((l) => [l.clock, l.speaker, l.text]), [['0:00:04', 'Me', 'hello there']]);
console.log('round trip passed');

// A match far into a long dictation is brought into view: the row starts a
// little before it, at a word boundary, with an ellipsis.
const longText = 'To begin with we talked about the weather and lunch plans for a while, then the budget, and finally the deck for Monday came up near the end.';
const snip = P.snippet(longText, 'deck');
assert.ok(snip.startsWith('…'), snip);
assert.ok(snip.includes('deck for Monday'), snip);
assert.ok(snip.indexOf('deck') <= 50, snip);
assert.ok(longText.endsWith(snip.slice(1)), snip);
assert.ok(!/^…\S*[a-z]\S* /.test(snip) || longText.includes(` ${snip.slice(1)}`), snip);   // starts on a word
assert.strictEqual(P.snippet(longText, ''), longText);
assert.strictEqual(P.snippet('the deck is late', 'deck'), 'the deck is late');
assert.strictEqual(P.snippet(longText, 'nothing here'), longText);
const thaiLong = 'วันนี้คุยเรื่องอาหารกลางวันกับเรื่องงบประมาณกันนานมากเลย แล้วก็มาถึงเรื่อง deck สำหรับวันจันทร์';
const ts = P.snippet(thaiLong, 'deck');
assert.ok(ts.startsWith('…') && ts.includes('deck') && thaiLong.endsWith(ts.slice(1)), ts);
console.log('snippet passed');

// Review fixes.
// A finished meeting is also a history entry holding the whole transcript;
// the palette searches its lines instead, so the entry itself is skipped.
const withMeeting = { entries: [
  { id: 'm', kind: 'meeting', startedAt: '2026-12-15T13:00:00Z', text: 'Standup\n[0:00:01] Me: budget talk\n\nRemoved as speaker echo (check if any of these were you):\n[0:00:09] Me: secret echo' },
  { id: 'd', startedAt: '2026-12-15T12:00:00Z', text: 'budget for the trip' },
], meetings: [] };
assert.deepStrictEqual(P.search(withMeeting, 'budget').map((i) => i.id), ['d']);
assert.deepStrictEqual(P.search(withMeeting, 'secret'), []);
assert.deepStrictEqual(P.search(withMeeting, '').map((i) => i.id), ['d']);
// Actions need a real word start of three letters or more, so a short query
// meant for a dictation never surfaces "Start a meeting".
for (const q of ['e', 'in', 'a', 'ting', 'art', 'the']) assert.deepStrictEqual(P.actions(q, { meetingOn: true }), [], q);
assert.deepStrictEqual(P.actions('mee', { meetingOn: false }).map((a) => a.id), ['meeting']);
assert.deepStrictEqual(P.actions('sta', { meetingOn: false }).map((a) => a.id), ['meeting']);
assert.deepStrictEqual(P.actions('set', { meetingOn: false }).map((a) => a.id), ['settings']);
console.log('review fixes passed');
