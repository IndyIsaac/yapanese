'use strict';

// Word fixes: the user's own "heard -> write" list, applied to every transcript.
//   node tools/test-wordfixes.js

const assert = require('node:assert/strict');
const { parseWordFixes, applyWordFixes, applyWordFixesTracked } = require('../src/main/wordfixes');

let failed = 0;
function test(name, fn) {
  try { fn(); console.log('ok  ', name); }
  catch (err) { failed++; console.log('FAIL', name, '\n     ', err.message); }
}

test('parses one "heard = write" pair per line, ignoring blanks, comments and junk', () => {
  const list = parseWordFixes('สังโสม = แสงโสม\n\n# a comment\nsarahh=Sarah\nno equals sign\n = nothing heard\nperf =   perf fee  ');
  assert.deepEqual(list, [
    { from: 'สังโสม', to: 'แสงโสม' },
    { from: 'sarahh', to: 'Sarah' },
    { from: 'perf', to: 'perf fee' },
  ]);
  assert.deepEqual(parseWordFixes(undefined), []);
  assert.deepEqual(parseWordFixes(''), []);
});

test('Thai is replaced wherever it appears (Thai has no spaces between words)', () => {
  const fixes = parseWordFixes('สังโสม = แสงโสม');
  assert.equal(applyWordFixes('I was drinking สังโสมอะ but and สังโสม right', fixes),
    'I was drinking แสงโสมอะ but and แสงโสม right');
});

test('English is replaced as a whole word, heard in any case, written as the list says', () => {
  const fixes = parseWordFixes('sarahh = Sarah\ngitlab = GitLab\nai = AI');
  assert.equal(applyWordFixes('Ask Sarahh about the Gitlab runner.', fixes),
    'Ask Sarah about the GitLab runner.');
  // Not inside other words.
  assert.equal(applyWordFixes('the rain in Spain said ai', fixes), 'the rain in Spain said AI');
});

test('a "heard" phrase with regex characters is taken literally', () => {
  assert.equal(applyWordFixes('cost is $1.25 (approx)', parseWordFixes('$1.25 (approx) = $1.25')), 'cost is $1.25');
});

test('no fixes, no change; non-strings pass through', () => {
  assert.equal(applyWordFixes('hello', []), 'hello');
  assert.equal(applyWordFixes('', parseWordFixes('a = b')), '');
  assert.equal(applyWordFixes(null, parseWordFixes('a = b')), null);
});

test('the tracked form also says which fixes were used, once each, in list order', () => {
  const fixes = parseWordFixes('สังโสม = แสงโสม\nai = AI\nzz = ZZ');
  assert.deepEqual(applyWordFixesTracked('I had สังโสม and ai, more สังโสม', fixes),
    { text: 'I had แสงโสม and AI, more แสงโสม', fixed: ['แสงโสม', 'AI'] });
  assert.deepEqual(applyWordFixesTracked('', []), { text: '', fixed: [] });
});

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
