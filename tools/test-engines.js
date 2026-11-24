'use strict';

/**
 * Engine choice and the Whisper adapter's contract.
 *
 *   node tools/test-engines.js
 */

const assert = require('node:assert/strict');

let failed = 0;
function test(name, fn) {
  try { fn(); console.log('ok  ', name); }
  catch (err) { failed++; console.log('FAIL', name, '\n     ', err.message); }
}

const { pickEngine } = require('../src/main/engines');
const { createWhisperEngine } = require('../src/main/engines/whisper');

test('English uses Parakeet when it is installed', () => {
  assert.equal(pickEngine({ languageMode: 'en', installed: { parakeet: true, qwen: false } }), 'parakeet');
});
test('English falls back to Whisper without Parakeet', () => {
  assert.equal(pickEngine({ languageMode: 'en', installed: { parakeet: false, qwen: true } }), 'whisper');
});
test('Thai + English uses Qwen when it is installed', () => {
  assert.equal(pickEngine({ languageMode: 'th-en', installed: { parakeet: false, qwen: true } }), 'qwen');
});
test('Thai + English falls back to Whisper without Qwen', () => {
  assert.equal(pickEngine({ languageMode: 'th-en', installed: { parakeet: true, qwen: false } }), 'whisper');
});
test('an unknown mode is treated as English', () => {
  assert.equal(pickEngine({ languageMode: 'fr', installed: { parakeet: true, qwen: true } }), 'parakeet');
  assert.equal(pickEngine({ languageMode: undefined, installed: { parakeet: false, qwen: true } }), 'whisper');
});
test('missing or absent installed keys count as not installed', () => {
  assert.equal(pickEngine({ languageMode: 'en', installed: {} }), 'whisper');
  assert.equal(pickEngine({ languageMode: 'th-en' }), 'whisper');
  assert.equal(pickEngine(), 'whisper');
});
test('the Whisper engine has the engine shape', () => {
  const e = createWhisperEngine(() => ({}));
  assert.equal(e.id, 'whisper');
  assert.equal(typeof e.transcribe, 'function');
  assert.equal(typeof e.close, 'function');
});

(async () => {
  // Without whisper-cli on the path the engine reports a failure, not a throw.
  const e = createWhisperEngine(() => ({ whisperPath: 'C:/nonexistent/whisper-cli.exe' }));
  const res = await e.transcribe({ wavPath: 'C:/nonexistent.wav', durationSeconds: 1 });
  try {
    assert.equal(res.ok, false);
    assert.equal(typeof res.elapsedMs, 'number');
    console.log('ok   a failed call still reports elapsedMs');
  } catch (err) { failed++; console.log('FAIL failed call shape\n     ', err.message); }
  await e.close();

  if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
  console.log('\nall passed');
})();
