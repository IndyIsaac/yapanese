'use strict';

// The island's pure parts: Thai-safe preview of what was pasted, word counts
// that count Thai words rather than spaces, and which size each state needs.
const assert = require('node:assert');
const L = require('../src/renderer/island-logic');

const seg = new Intl.Segmenter('th', { granularity: 'word' });
const onBoundary = (s, i) => i === s.length || [...seg.segment(s)].some((g) => g.index === i);

// Thai is counted by words, not by spaces.
assert.strictEqual(L.countWords('Send the deck ก่อนเที่ยงนะ'), [...seg.segment('Send the deck ก่อนเที่ยงนะ')].filter((g) => g.isWordLike).length);
assert.ok(L.countWords('Send the deck ก่อนเที่ยงนะ') >= 5);
assert.ok(L.countWords('พรุ่งนี้ประชุมสิบโมงนะ') > 1);
assert.strictEqual(L.countWords(''), 0);
assert.strictEqual(L.countWords('  '), 0);

// A Thai-only line is cut on a word boundary, never inside a syllable.
const TH = 'พรุ่งนี้ประชุมสิบโมงนะ อย่าลืมเอาแล็ปท็อปมาด้วยนะครับ';
const th = L.preview(TH, 12);
assert.ok(th.endsWith('…'), th);
const kept = th.slice(0, -1);
assert.ok(kept.length > 0 && kept.length <= 12, th);
assert.ok(TH.startsWith(kept), th);
assert.ok(onBoundary(TH, kept.length), th);

assert.strictEqual(L.preview('Short one.'), 'Short one.');
assert.strictEqual(L.preview('  Hello \n  there  '), 'Hello there');
const long = Array(400).fill('word').join(' ');
assert.ok(L.preview(long).length <= 35);
assert.ok(L.preview(long).endsWith('…'));
// A single word longer than the limit still shows something.
assert.ok(L.preview('x'.repeat(80), 10).length >= 2);

assert.deepStrictEqual(L.doneLine({ text: '  Hello   there ', delivered: 'pasted' }), { verb: 'Pasted', preview: 'Hello there', words: 2 });
assert.strictEqual(L.doneLine({ text: 'x', delivered: 'copied' }).verb, 'Copied');
assert.deepStrictEqual(L.doneLine({ text: '', delivered: 'pasted' }), { verb: 'Pasted', preview: '', words: 0 });

assert.deepStrictEqual(['idle', 'recording', 'transcribing', 'error', 'done'].map(L.formFor), ['rest', 'active', 'active', 'active', 'wide']);
assert.deepStrictEqual(L.MODE_LABEL, { en: 'EN', th: 'TH', 'th-en': 'E+T' });

console.log('all passed');

// Review fix: one unbroken run longer than the space is cut by grapheme, so a
// tone mark never loses its consonant.
const run = 'ก้'.repeat(24);
const cut = L.preview(run, 26).slice(0, -1);
assert.ok(run.startsWith(cut) && cut.length > 0, cut);
assert.ok([...new Intl.Segmenter('th', { granularity: 'grapheme' }).segment(run)].some((g) => g.index === cut.length), `cut inside a grapheme: ${cut.length}`);
console.log('grapheme passed');
