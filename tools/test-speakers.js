'use strict';

/**
 * Telling the other people on a call apart: the pure logic, with synthetic
 * voiceprints, so it runs anywhere and fast.
 *
 *   node tools/test-speakers.js
 *
 * Accuracy on real voices is measured separately by tools/test-speakers-accuracy.js.
 */

const assert = require('node:assert/strict');
const {
  createVoiceTracker, clusterAll, carryIds, fillShortLines, displayLabel, finalVoices,
} = require('../src/main/speakers');

let failed = 0;
function test(name, fn) {
  try { fn(); console.log('ok  ', name); }
  catch (err) { failed++; console.log('FAIL', name, '\n     ', err.message); }
}

// Three well-separated "voices" in 8 dimensions, plus a little noise.
const BASE = {
  a: [1, 0.2, 0, 0, 0.1, 0, 0, 0],
  b: [0, 1, 0.2, 0, 0, 0.1, 0, 0],
  c: [0, 0, 0, 1, 0.2, 0, 0.1, 0],
};
let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
const voice = (k) => Float32Array.from(BASE[k], (x) => x + rnd() * 0.15);

test('tracker gives each new voice the next number and recognises returning voices', () => {
  const t = createVoiceTracker({ threshold: 0.6 });
  const ids = ['a', 'b', 'a', 'c', 'b', 'c', 'a'].map((k) => t.assign(voice(k)));
  assert.deepEqual(ids, [1, 2, 1, 3, 2, 3, 1]);
  assert.equal(t.count(), 3);
});

test('clusterAll groups by voice and numbers groups in order of first appearance', () => {
  const order = ['b', 'a', 'b', 'c', 'a', 'c'];
  const labels = clusterAll(order.map(voice), 0.6);
  assert.deepEqual(labels, [0, 1, 0, 2, 1, 2]);
});

test('carryIds keeps the live numbers (and so any names) when the final pass agrees', () => {
  // live said 1,2,1,3 ; final pass groups as 0,1,0,2
  assert.deepEqual(carryIds([1, 2, 1, 3], [0, 1, 0, 2]), [1, 2, 1, 3]);
});

test('carryIds fixes a live mistake without renumbering everyone', () => {
  // Live split one voice into 1 and 3; the final pass knows they are one.
  assert.deepEqual(carryIds([1, 2, 3, 1, 3], [0, 1, 0, 0, 0]), [1, 2, 1, 1, 1]);
});

test('carryIds gives a voice the live pass missed a fresh number', () => {
  // Live lumped two voices together as 1; the final pass separates them.
  assert.deepEqual(carryIds([1, 1, 1, 1], [0, 1, 0, 1]), [1, 2, 1, 2]);
});

test('fillShortLines gives a too-short line the voice of the nearest Them line', () => {
  const lines = [
    { speaker: 'Them', startMs: 0, endMs: 3000, voice: 1 },
    { speaker: 'Them', startMs: 3200, endMs: 3500, voice: null },   // "Okay."
    { speaker: 'Me', startMs: 4000, endMs: 5000 },
    { speaker: 'Them', startMs: 9000, endMs: 12000, voice: 2 },
    { speaker: 'Them', startMs: 12100, endMs: 12400, voice: null },
  ];
  assert.deepEqual(fillShortLines(lines).map((l) => l.voice ?? '-'), [1, 1, '-', 2, 2]);
});

test('displayLabel says "Them" while only one other voice has been heard', () => {
  assert.equal(displayLabel({ speaker: 'Them', voice: 1 }, { voices: 1, names: {} }), 'Them');
  assert.equal(displayLabel({ speaker: 'Them', voice: 2 }, { voices: 2, names: {} }), 'Speaker 2');
  assert.equal(displayLabel({ speaker: 'Them', voice: 2 }, { voices: 2, names: { 2: 'Sarah' } }), 'Sarah');
  assert.equal(displayLabel({ speaker: 'Me' }, { voices: 3, names: {} }), 'Me');
  // A name given while only one voice was heard still shows.
  assert.equal(displayLabel({ speaker: 'Them', voice: 1 }, { voices: 1, names: { 1: 'Ana' } }), 'Ana');
});

test('a short (weak) voiceprint joins the closest voice instead of inventing a person', () => {
  const t = createVoiceTracker({ threshold: 0.9 });
  assert.equal(t.assign(voice('a')), 1);
  // Too unlike voice 1 to pass the strict bar, but clearly closest to it.
  const blurred = Float32Array.from(voice('a'), (x, i) => x + (i === 5 ? 0.6 : 0));
  assert.equal(t.assign(blurred, { weak: true }), 1);
  assert.equal(t.count(), 1);
  // A weak print unlike everyone joins the closest voice too: one short line
  // is not enough to introduce a new person.
  assert.equal(t.assign(voice('c'), { weak: true }), 1);
  assert.equal(t.count(), 1);
  // The very first voice can still be weak.
  assert.equal(createVoiceTracker().assign(voice('c'), { weak: true }), 1);
});

// Lines with times, for the evidence rule: strong lines are 2 s or longer.
const line = (k, voiceId, ms = 3000) => ({ print: voice(k), voice: voiceId, startMs: 0, endMs: ms });

test('finalVoices folds a voice heard in only one short sentence into the closest real voice', () => {
  // The Dec 6 call: three people, six "speakers", the extra ones only ever said a line or two.
  const items = [line('a', 1), line('b', 2), line('a', 1), line('b', 2),
    { ...line('c', 3), print: Float32Array.from(voice('c'), (x, i) => x + BASE.b[i] * 0.6) }];
  assert.deepEqual(finalVoices(items, 0.9), [1, 2, 1, 2, 2]);
});

test('finalVoices keeps a voice with two sentences, or one long one', () => {
  const two = [line('a', 1), line('a', 1), line('c', 3), line('c', 3)];
  assert.deepEqual(finalVoices(two, 0.9), [1, 1, 3, 3]);
  const long = [line('a', 1), line('a', 1), line('c', 3, 9000)];
  assert.deepEqual(finalVoices(long, 0.9), [1, 1, 3]);
});

test('finalVoices leaves voices alone when nobody has enough evidence yet', () => {
  assert.deepEqual(finalVoices([line('a', 1), line('c', 2)], 0.9), [1, 2]);
});

test('finalVoices never makes a new person from a weak print', () => {
  const items = [line('a', 1), line('a', 1), line('b', 2), line('b', 2),
    { print: voice('c'), voice: 3, weak: true }];
  const out = finalVoices(items, 0.9);
  assert.ok(out[4] === 1 || out[4] === 2, `weak line got ${out[4]}`);
});

test('finalVoices regroups strong prints and attaches weak ones to the nearest group', () => {
  const items = [
    { print: voice('a'), voice: 1 },
    { print: voice('b'), voice: 2 },
    { print: voice('a'), voice: 1 },
    { print: Float32Array.from(voice('b'), (x, i) => x + (i === 7 ? 0.5 : 0)), voice: 3, weak: true },
    { print: voice('b'), voice: 2 },
  ];
  assert.deepEqual(finalVoices(items, 0.9), [1, 2, 1, 2, 2]);
});

test('tracker.nearest picks the closest known voice and never adds one', () => {
  const t = createVoiceTracker();
  assert.equal(t.nearest(voice('a')), null, 'nothing known yet');
  t.assign(voice('a'));
  t.assign(voice('b'));
  assert.equal(t.nearest(Float32Array.from(voice('b'), (x, i) => x + (i === 7 ? 0.9 : 0))), 2);
  assert.equal(t.count(), 2);
});

test('finalVoices always gives a tiny print the closest group, however faint the match', () => {
  const items = [
    { print: voice('a'), voice: 1 },
    { print: voice('b'), voice: 2 },
    { print: Float32Array.from(voice('b'), (x, i) => x + (i === 7 ? 3 : 0)), voice: 2, tiny: true },
    { print: voice('a'), voice: 1 },
    { print: voice('b'), voice: 2 },
  ];
  assert.deepEqual(finalVoices(items), [1, 2, 2, 1, 2]);
});

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
