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
const { createParakeetEngine, tokensToWords } = require('../src/main/engines/parakeet');
const fs = require('node:fs');
const path = require('node:path');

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

test('tokensToWords merges pieces at word starts', () => {
  assert.deepEqual(tokensToWords(['▁Hel', 'lo', '▁there', '.'], [0, 0.2, 0.5, 0.9]), [
    { startMs: 0, endMs: 500, text: 'Hello' },
    { startMs: 500, endMs: 1100, text: 'there.' },
  ]);
});
test('tokensToWords handles empty and mismatched input', () => {
  assert.deepEqual(tokensToWords([], []), []);
  assert.deepEqual(tokensToWords(undefined, undefined), []);
  assert.deepEqual(tokensToWords(['a'], []), []);
});
test('the Parakeet engine has the engine shape', () => {
  const e = createParakeetEngine('C:/nonexistent');
  assert.equal(e.id, 'parakeet');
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

  // A model dir that does not exist reports a failure and never hangs or throws.
  {
    const bad = createParakeetEngine('C:/nonexistent-parakeet');
    const r = await bad.transcribe({ wavPath: 'C:/nonexistent.wav', durationSeconds: 1 });
    try {
      assert.equal(r.ok, false);
      assert.equal(typeof r.error, 'string');
      assert.equal(typeof r.elapsedMs, 'number');
      console.log('ok   Parakeet with a missing model reports a failure');
    } catch (err) { failed++; console.log('FAIL Parakeet missing model\n     ', err.message); }
    await bad.close();
  }

  // A worker that dies mid-request fails what was pending (no hang), and the next call respawns.
  {
    const os = require('node:os');
    const mark = path.join(os.tmpdir(), `yap-crashy-${process.pid}.marker`);
    try { fs.unlinkSync(mark); } catch {}
    const eng = createParakeetEngine('unused', { workerPath: path.join(__dirname, 'fixtures', 'crashy-engine-worker.js') });
    try {
      const hang = new Promise((r) => setTimeout(() => r({ hung: true }), 5000));
      const [a, b] = await Promise.race([Promise.all([
        eng.transcribe({ wavPath: mark }), eng.transcribe({ wavPath: mark }),
      ]), hang.then((h) => [h, h])]);
      assert.ok(!a.hung, 'pending request hung after worker death');
      assert.equal(a.ok, false);
      assert.match(a.error, /exited/);
      assert.equal(b.ok, false);
      const c = await eng.transcribe({ wavPath: mark });
      assert.equal(c.ok, true, c.error);
      assert.equal(c.text, 'hello there friend');
      const d = await eng.transcribe({ wavPath: mark });
      assert.equal(d.ok, true, 'respawned worker keeps serving');
      console.log('ok   a worker that dies mid-request fails pending calls and the next call respawns');
    } catch (err) { failed++; console.log('FAIL worker death\n     ', err.message); }
    await eng.close();
    try { fs.unlinkSync(mark); } catch {}
  }

  const pDir = process.env.YAPANESE_PARAKEET_DIR;
  const bDir = process.env.YAPANESE_BENCH_DIR;
  if (!pDir || !bDir) {
    console.log('skip Parakeet live test (set YAPANESE_PARAKEET_DIR and YAPANESE_BENCH_DIR)');
  } else {
    const wav = fs.readdirSync(bDir).filter((f) => f.endsWith('.clean.wav')).sort()[0];
    const eng = createParakeetEngine(pDir);
    try {
      const t0 = Date.now();
      const r = await eng.transcribe({ wavPath: path.join(bDir, wav), durationSeconds: 10 });
      const first = Date.now() - t0;
      assert.equal(r.ok, true, r.error);
      assert.ok(r.text.length > 0, 'text');
      assert.ok(r.words.length > 3, 'words');
      assert.ok(r.words.every((w, i) => w.endMs >= w.startMs && (i === 0 || w.startMs >= r.words[i - 1].startMs)), 'word order');
      const bad = await eng.transcribe({ wavPath: path.join(bDir, 'missing.wav'), durationSeconds: 1 });
      assert.equal(bad.ok, false);
      const again = await eng.transcribe({ wavPath: path.join(bDir, wav), durationSeconds: 10 });
      assert.equal(again.ok, true, 'engine still works after a bad request');
      console.log(`ok   Parakeet live: ${r.words.length} words, first call ${first} ms (incl. load), "${r.text.slice(0, 50)}"`);
    } catch (err) { failed++; console.log('FAIL Parakeet live\n     ', err.message); }
    await eng.close();
  }

  if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
  console.log('\nall passed');
})();
