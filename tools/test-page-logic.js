'use strict';

// Display logic for the main window: Thai runs, rows, days, counts, and when
// to offer Thai. Pure functions, shared with the renderer.
//   node tools/test-page-logic.js

const assert = require('node:assert/strict');
const {
  splitRuns, renderWords, dayKey, groupByDay, dayHeadline, wordStats, shouldOfferThai, isNewDay, statusLight,
} = require('../src/renderer/page-logic');

let failed = 0;
function test(name, fn) {
  try { fn(); console.log('ok  ', name); }
  catch (err) { failed++; console.log('FAIL', name, '\n     ', err.message); }
}

test('splitRuns separates Thai from everything else, spaces stay with the non-Thai side', () => {
  assert.deepEqual(splitRuns('near ทองหล่อ — ok'), [
    { thai: false, text: 'near ' },
    { thai: true, text: 'ทองหล่อ' },
    { thai: false, text: ' — ok' },
  ]);
  assert.deepEqual(splitRuns(''), []);
  assert.deepEqual(splitRuns(undefined), []);
});

test('renderWords marks Thai, word-list fixes and search matches together', () => {
  assert.equal(renderWords('near ทองหล่อ ok', { fixed: ['ทองหล่อ'], query: 'OK' }),
    'near <span class="th fix">ทองหล่อ</span> <mark>ok</mark>');
});

test('renderWords escapes HTML and matches the query literally', () => {
  assert.equal(renderWords('a<b & (c)', { query: '(c' }), 'a&lt;b &amp; <mark>(c</mark>)');
  assert.equal(renderWords('a.b ab', { query: '.' }), 'a<mark>.</mark>b ab');
});

test('renderWords puts the mark outside the Thai span when a Thai query matches', () => {
  assert.equal(renderWords('ลองดูก่อน', { query: 'ดู' }),
    '<span class="th">ลอง</span><mark><span class="th">ดู</span></mark><span class="th">ก่อน</span>');
});

test('renderWords marks a fixed English word without touching the rest', () => {
  assert.equal(renderWords('ask Sarah now', { fixed: ['Sarah'] }), 'ask <span class="fix">Sarah</span> now');
  assert.equal(renderWords('MAIN AI', { fixed: ['AI'] }), 'MAIN <span class="fix">AI</span>',
    'a fixed Latin word is marked only as a whole word, as the word list replaces it');
  assert.equal(renderWords('plain', {}), 'plain');
  assert.equal(renderWords('', {}), '');
});

test('groupByDay groups by local day, newest first, with Today and Yesterday labels', () => {
  const now = new Date(2026, 11, 14, 22, 0);
  const e = (id, d) => ({ id, startedAt: d.toISOString() });
  const days = groupByDay([
    e('old', new Date(2026, 11, 12, 10, 0)),
    e('late', new Date(2026, 11, 13, 23, 59)),
    e('am', new Date(2026, 11, 14, 9, 0)),
    e('pm', new Date(2026, 11, 14, 20, 0)),
  ], now);
  assert.deepEqual(days.map((d) => d.label), ['Today', 'Yesterday', 'Sat 12 Dec']);
  assert.deepEqual(days[0].entries.map((x) => x.id), ['pm', 'am']);
  assert.deepEqual(days[1].entries.map((x) => x.id), ['late']);
  assert.equal(days[0].key, '2026-12-14');
  assert.equal(dayKey(new Date(2026, 11, 13, 23, 59).toISOString()), '2026-12-13');
});

test('dayHeadline gives the weekday and an ordinal date', () => {
  const ords = [1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 31].map((d) => dayHeadline(new Date(2026, 11, d)).date);
  assert.deepEqual(ords, ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '31st']);
  assert.equal(dayHeadline(new Date(2026, 11, 14)).day, 'Monday');
});

test('wordStats counts words and the Thai share of letters', () => {
  assert.deepEqual(wordStats([{ text: 'hello world' }]), { words: 2, thaiShare: 0 });
  assert.equal(wordStats([{ text: 'ab กข' }]).thaiShare, 0.5);
  assert.deepEqual(wordStats([{ state: 'unfinished' }, {}]), { words: 0, thaiShare: 0 });
  assert.ok(wordStats([{ text: "I felt เกรงใจ, don't" }]).words >= 4);
});

test('shouldOfferThai only for an English-only user with English ready and no answer yet', () => {
  const base = { mode: 'en', installed: false, downloading: false, dismissed: false, englishReady: true };
  assert.equal(shouldOfferThai(base), true);
  assert.equal(shouldOfferThai({ ...base, installed: true }), false);
  assert.equal(shouldOfferThai({ ...base, downloading: true }), false);
  assert.equal(shouldOfferThai({ ...base, dismissed: true }), false);
  assert.equal(shouldOfferThai({ ...base, englishReady: false }), false);
  assert.equal(shouldOfferThai({ ...base, mode: 'th-en' }), false);
});

test('isNewDay is true only when the local day moved on since the last draw', () => {
  const now = new Date(2026, 11, 14, 9, 0);
  assert.equal(isNewDay('2026-12-14', now), false);
  assert.equal(isNewDay('2026-12-13', now), true);
  assert.equal(isNewDay(null, now), true);
});

test('the status light is green only when setup, the shortcut and a microphone are all there', () => {
  const live = { ready: true, hook: true, mic: true, state: 'idle' };
  assert.deepEqual(statusLight(live), { light: 'green', word: '', title: 'Ready to dictate' });
  // The microphone list arrives last, so not knowing yet is not a fault.
  assert.equal(statusLight({ ...live, mic: null }).light, 'green');
});

test('the status light stays green while it is working; the waveform says recording, a word says transcribing', () => {
  const live = { ready: true, hook: true, mic: true };
  assert.deepEqual(statusLight({ ...live, state: 'recording' }), { light: 'green', word: '', title: 'Recording' });
  assert.deepEqual(statusLight({ ...live, state: 'transcribing' }), { light: 'green', word: 'Transcribing', title: 'Transcribing' });
  // Recording from the button works with the shortcut dead, and stays green.
  assert.deepEqual(statusLight({ ...live, hook: false, state: 'recording' }), { light: 'green', word: '', title: 'Recording' });
});

test('the status light is red with the reason when dictation would not work', () => {
  const live = { ready: true, hook: true, mic: true, state: 'idle' };
  const red = (over) => {
    const s = statusLight({ ...live, ...over });
    assert.equal(s.light, 'red');
    assert.ok(s.title.length > 20, s.title);
    return s.word;
  };
  assert.equal(red({ ready: false }), 'Setup needed');
  assert.equal(red({ mic: false }), 'No microphone');
  assert.equal(red({ hook: false }), 'Shortcut off');
  // The first thing to fix is the one named.
  assert.equal(red({ ready: false, mic: false, hook: false }), 'Setup needed');
});

test('the status light is unlit until the shortcut is listening', () => {
  assert.deepEqual(statusLight({ ready: true, hook: null, mic: null, state: 'idle' }), { light: 'off', word: '', title: 'Starting…' });
  assert.equal(statusLight({ ready: false, hook: null, state: 'idle' }).light, 'red');
});

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
