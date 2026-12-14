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

const { pickEngine, nextModeState, qwenLanguage, toggleMode, cycleMode } = require('../src/main/engines');
const { createWhisperEngine } = require('../src/main/engines/whisper');
const { createParakeetEngine, tokensToWords } = require('../src/main/engines/parakeet');
const { createQwenEngine, parseQwenOutput } = require('../src/main/engines/qwen');
const { createOpenThaiEngine, parseOpenThaiOutput, serverArgs } = require('../src/main/engines/openthai');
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

// --- long-audio chunker (pure) ---
const chunk = require('../src/main/engines/chunk');
const tone = (sec, rate, amp = 8000) => Int16Array.from({ length: Math.round(sec * rate) }, (_, i) => Math.round(Math.sin(i / 7) * amp));
test('chunk: wav encode/read round trip', () => {
  const pcm = tone(0.5, 16000);
  const back = chunk.readWav(chunk.encodeWav(pcm, 16000));
  assert.equal(back.rate, 16000);
  assert.deepEqual(Array.from(back.samples), Array.from(pcm));
  assert.equal(chunk.readWav(Buffer.alloc(100)), null);
});
test('chunk: audio up to the limit stays one piece', () => {
  assert.deepEqual(chunk.planChunks(tone(33, 16000), 16000), [[0, 528000]]);
});
test('chunk: long audio is cut near 30 s at the quietest point, with no gaps or overlaps', () => {
  const rate = 16000;
  const pcm = tone(100, rate);
  const hole = (sec) => pcm.fill(0, Math.round(sec * rate), Math.round((sec + 0.3) * rate));
  hole(28.5); hole(58.9); hole(88.0);
  const plan = chunk.planChunks(pcm, rate);
  assert.equal(plan.length, 4);
  assert.equal(plan[0][0], 0);
  assert.equal(plan[plan.length - 1][1], pcm.length);
  plan.forEach((r, i) => { if (i) assert.equal(r[0], plan[i - 1][1]); });
  const cut1 = plan[0][1] / rate;
  assert.ok(cut1 >= 28.5 && cut1 <= 28.8, `first cut ${cut1}`);
  const cut2 = plan[1][1] / rate;
  assert.ok(cut2 >= 58.9 && cut2 <= 59.2, `second cut ${cut2}`);
  for (const [a, b] of plan) assert.ok((b - a) / rate <= 36, 'no piece over 36 s');
});
test('chunk: offsetWords shifts timings', () => {
  assert.deepEqual(chunk.offsetWords([{ startMs: 0, endMs: 100, text: 'a' }], 2500), [{ startMs: 2500, endMs: 2600, text: 'a' }]);
});
test('chunk: qwenMaxTokens scales with duration and has a floor', () => {
  assert.equal(chunk.qwenMaxTokens(1), 512);
  assert.ok(chunk.qwenMaxTokens(30) >= 30 * 12);
  assert.ok(chunk.qwenMaxTokens(60) > chunk.qwenMaxTokens(10));
});
// --- notices that must reach the user, and the llama log ---
const { deliverNotice } = require('../src/main/engines/notice');
test('notice: a visible window gets a toast', () => {
  const got = [];
  const ok = deliverNotice({ windowVisible: true, toast: (k, m) => got.push(['toast', k, m]), osNotify: (m) => got.push(['os', m]), osSupported: true }, 'warn', 'hi');
  assert.equal(ok, true);
  assert.deepEqual(got, [['toast', 'warn', 'hi']]);
});
test('notice: a hidden window means an OS notification instead', () => {
  const got = [];
  const ok = deliverNotice({ windowVisible: false, toast: (k, m) => got.push(['toast', k, m]), osNotify: (m) => got.push(['os', m]), osSupported: true }, 'error', 'hi');
  assert.equal(ok, true);
  assert.deepEqual(got, [['os', 'hi']]);
});
test('notice: nowhere to show it reports not delivered', () => {
  assert.equal(deliverNotice({ windowVisible: false, toast: () => {}, osNotify: () => {}, osSupported: false }, 'warn', 'hi'), false);
  assert.equal(deliverNotice({ windowVisible: false, toast: () => {}, osNotify: () => { throw new Error('x'); }, osSupported: true }, 'warn', 'hi'), false);
});
test('rotateLog: moves a log to .old, replacing an older .old; a missing log is fine', () => {
  const os = require('node:os');
  const { rotateLog } = require('../src/main/engines/qwen');
  const f = path.join(os.tmpdir(), `yap-rot-${process.pid}.log`);
  fs.writeFileSync(f + '.old', 'ancient'); fs.writeFileSync(f, 'recent');
  rotateLog(f);
  assert.equal(fs.existsSync(f), false);
  assert.equal(fs.readFileSync(f + '.old', 'utf8'), 'recent');
  rotateLog(f);
  assert.equal(fs.readFileSync(f + '.old', 'utf8'), 'recent');
  fs.unlinkSync(f + '.old');
});
test('tokensToWords merges pieces at word starts', () => {
  assert.deepEqual(tokensToWords(['▁Hel', 'lo', '▁there', '.'], [0, 0.2, 0.5, 0.9]), [
    { startMs: 0, endMs: 500, text: 'Hello' },
    { startMs: 500, endMs: 1100, text: 'there.' },
  ]);
});
test('tokensToWords ends a word where its sound ends when durations are given', () => {
  // "Yeah." then a 1.5 s pause: the word must not stretch over the silence, or a
  // one-word reply gets a voiceprint of mostly silence and pauses never split lines.
  assert.deepEqual(tokensToWords(['▁Ye', 'ah', '.', '▁So', '▁anyway'], [0.4, 0.48, 0.64, 2.2, 2.36], [0.08, 0.16, 0.08, 0.16, 0.32]), [
    { startMs: 400, endMs: 720, text: 'Yeah.' },
    { startMs: 2200, endMs: 2360, text: 'So' },
    { startMs: 2360, endMs: 2680, text: 'anyway' },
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

test('parseQwenOutput takes the text after <asr_text>', () => {
  assert.equal(parseQwenOutput('language Thai<asr_text>สวัสดี ครับ'), 'สวัสดี ครับ');
  assert.equal(parseQwenOutput('hello'), 'hello');
  assert.equal(parseQwenOutput(null), '');
});
test('the Qwen engine has the engine shape', () => {
  const e = createQwenEngine({ runtimeDir: 'C:/nonexistent', model: 'm', mmproj: 'p' });
  assert.equal(e.id, 'qwen');
  for (const k of ['transcribe', 'close', 'start', 'running']) assert.equal(typeof e[k], 'function');
  assert.equal(e.running(), false);
});


test('nextModeState: Thai on without Qwen installed starts the download and stays on Whisper', () => {
  assert.deepEqual(nextModeState('en', 'th-en', { qwen: false }), { mode: 'th-en', engine: 'whisper', download: 'qwen' });
});
test('nextModeState: Thai on with Qwen installed uses it at once', () => {
  assert.deepEqual(nextModeState('en', 'th-en', { qwen: true }), { mode: 'th-en', engine: 'qwen', download: null });
});
test('nextModeState: back to English stops Qwen and returns to Parakeet', () => {
  assert.deepEqual(nextModeState('th-en', 'en', { parakeet: true }), { mode: 'en', engine: 'parakeet', download: null, stopQwen: true });
});
test('nextModeState: a failed download is retried by asking for Thai again, and the engine stays Whisper', () => {
  assert.deepEqual(nextModeState('th-en', 'th-en', { qwen: false }), { mode: 'th-en', engine: 'whisper', download: 'qwen' });
});
test('nextModeState: no second download while one is running', () => {
  assert.deepEqual(nextModeState('th-en', 'th-en', { qwen: false }, { downloading: true }), { mode: 'th-en', engine: 'whisper', download: null });
});
test('nextModeState: an invalid mode changes nothing', () => {
  assert.deepEqual(nextModeState('th-en', 'fr', { qwen: true }), { mode: 'th-en', engine: 'qwen', download: null });
  assert.deepEqual(nextModeState('en', undefined, { parakeet: false }), { mode: 'en', engine: 'whisper', download: null });
});
test('Thai only uses Qwen when it is installed, Whisper without it', () => {
  assert.equal(pickEngine({ languageMode: 'th', installed: { parakeet: true, qwen: true } }), 'qwen');
  assert.equal(pickEngine({ languageMode: 'th', installed: { parakeet: true, qwen: false } }), 'whisper');
});
test('qwenLanguage: only Thai-only forces a language', () => {
  assert.equal(qwenLanguage('th'), 'Thai');
  assert.equal(qwenLanguage('th-en'), null);
  assert.equal(qwenLanguage('en'), null);
  assert.equal(qwenLanguage(undefined), null);
});
test('nextModeState: English to Thai-only downloads Qwen when missing, uses it when present', () => {
  assert.deepEqual(nextModeState('en', 'th', { qwen: false }), { mode: 'th', engine: 'whisper', download: 'qwen' });
  assert.deepEqual(nextModeState('en', 'th', { qwen: true }), { mode: 'th', engine: 'qwen', download: null });
});
test('nextModeState: Thai-only and both swap with no Qwen stop and no download when it is installed', () => {
  assert.deepEqual(nextModeState('th', 'th-en', { qwen: true }), { mode: 'th-en', engine: 'qwen', download: null });
  assert.deepEqual(nextModeState('th-en', 'th', { qwen: true }), { mode: 'th', engine: 'qwen', download: null });
});
test('nextModeState: Thai-only back to English stops Qwen; a running download is not doubled', () => {
  assert.deepEqual(nextModeState('th', 'en', { parakeet: true }), { mode: 'en', engine: 'parakeet', download: null, stopQwen: true });
  assert.deepEqual(nextModeState('th', 'th-en', { qwen: false }, { downloading: true }), { mode: 'th-en', engine: 'whisper', download: null });
});
test('toggleMode: each chip flips, and the last one on cannot be turned off', () => {
  assert.equal(toggleMode('en', 'th'), 'th-en');
  assert.equal(toggleMode('th', 'en'), 'th-en');
  assert.equal(toggleMode('th-en', 'th'), 'en');
  assert.equal(toggleMode('th-en', 'en'), 'th');
  assert.equal(toggleMode('en', 'en'), 'en');
  assert.equal(toggleMode('th', 'th'), 'th');
  assert.equal(toggleMode('en', 'fr'), 'en');
  assert.equal(toggleMode('weird', 'th'), 'th-en');
});
test('cycleMode: EN -> TH -> EN+TH -> EN', () => {
  assert.equal(cycleMode('en'), 'th');
  assert.equal(cycleMode('th'), 'th-en');
  assert.equal(cycleMode('th-en'), 'en');
  assert.equal(cycleMode('weird'), 'th');
});

const IN = (o) => ({ parakeet: true, qwen: false, openthai: false, ...o });
test('mapping: Thai and Thai + English use OpenThai when installed, even beside Qwen', () => {
  for (const languageMode of ['th', 'th-en']) {
    assert.equal(pickEngine({ languageMode, installed: IN({ openthai: true }) }), 'openthai');
    assert.equal(pickEngine({ languageMode, installed: IN({ openthai: true, qwen: true }) }), 'openthai');
  }
});
test('mapping: without OpenThai, Thai modes use Qwen, then Whisper', () => {
  for (const languageMode of ['th', 'th-en']) {
    assert.equal(pickEngine({ languageMode, installed: IN({ qwen: true }) }), 'qwen');
    assert.equal(pickEngine({ languageMode, installed: IN({}) }), 'whisper');
  }
});
test('mapping: English never uses OpenThai or Qwen', () => {
  assert.equal(pickEngine({ languageMode: 'en', installed: IN({ openthai: true, qwen: true }) }), 'parakeet');
  assert.equal(pickEngine({ languageMode: 'en', installed: IN({ parakeet: false, openthai: true, qwen: true }) }), 'whisper');
});
test('mapping: Qwen keeps its forced-Thai prefill; OpenThai gets no language from here', () => {
  assert.equal(qwenLanguage('th'), 'Thai');
});
test('nextModeState: OpenThai installed means no download and the OpenThai engine', () => {
  assert.deepEqual(nextModeState('en', 'th-en', IN({ openthai: true })), { mode: 'th-en', engine: 'openthai', download: null });
  assert.deepEqual(nextModeState('en', 'th', IN({ openthai: true })), { mode: 'th', engine: 'openthai', download: null });
});
test('nextModeState: leaving Thai for English still asks to stop the Thai engine', () => {
  assert.deepEqual(nextModeState('th-en', 'en', IN({ openthai: true })), { mode: 'en', engine: 'parakeet', download: null, stopQwen: true });
});
test('the OpenThai engine has the engine shape', () => {
  const e = createOpenThaiEngine({ binDir: 'C:/nonexistent', model: 'm' });
  assert.equal(e.id, 'openthai');
  for (const f of ['transcribe', 'close', 'start', 'running']) assert.equal(typeof e[f], 'function', f);
});
test('openthai serverArgs: language th, beam 5, no -ac, no -nfa, on the given port', () => {
  const a = serverArgs({ model: 'M.bin', port: 1234, vadModel: null });
  const at = (f) => a[a.indexOf(f) + 1];
  assert.equal(at('-m'), 'M.bin');
  assert.equal(at('-l'), 'th');
  assert.equal(at('-bs'), '5');
  assert.equal(at('--port'), '1234');
  assert.equal(at('--host'), '127.0.0.1');
  assert.ok(!a.includes('-ac') && !a.includes('--audio-ctx'), 'no audio-context trim');
  // Found live: with timestamp tokens on, OpenThai writes English as Thai letters (en 19% vs 2%).
  assert.ok(a.includes('-nt'), 'no timestamp tokens');
  assert.ok(!a.includes('-nfa') && !a.includes('--no-flash-attn'), 'flash attention stays on');
  assert.ok(!a.includes('--vad'), 'no VAD without a VAD model');
  const v = serverArgs({ model: 'M.bin', port: 1, vadModel: 'V.bin' });
  assert.ok(v.includes('--vad'));
  assert.equal(v[v.indexOf('-vm') + 1], 'V.bin');
});
test('parseOpenThaiOutput: text trimmed, segments become timed lines', () => {
  const r = parseOpenThaiOutput({ text: ' a b\n', segments: [{ start: 0, end: 1.5, text: ' a' }, { start: 2, end: 3.25, text: ' b' }, { start: 4, end: 5, text: '  ' }] });
  assert.equal(r.text, 'a b');
  assert.deepEqual(r.words, [{ startMs: 0, endMs: 1500, text: 'a' }, { startMs: 2000, endMs: 3250, text: 'b' }]);
  assert.deepEqual(parseOpenThaiOutput({}), { text: '', words: [] });
  // The server run with -nt sends segments without timings: text only, no fake timed lines.
  const untimed = parseOpenThaiOutput({ text: ' a b', segments: [{ text: ' a b' }] });
  assert.deepEqual(untimed, { text: 'a b', words: [] });
  assert.deepEqual(parseOpenThaiOutput({ text: 'x', segments: [{ start: null, end: null, text: 'x' }] }).words, []);
});
test('parseOpenThaiOutput tidies OpenThai\'s English: spaces at Thai/English joins, contractions, "I"', () => {
  // The shape of a real E+T dictation as OpenThai wrote it: Thai glued to English, "don t".
  const raw = 'so แบบ I was inสยาม and I was drinkingชาเย็นอะ but like I felt really แบบเกรงใจอะ you knowอ่า I don t really know how to explain it you don t want to be a burdenอ่า';
  assert.equal(parseOpenThaiOutput({ text: raw }).text,
    'so แบบ I was in สยาม and I was drinking ชาเย็นอะ but like I felt really แบบเกรงใจอะ you know อ่า I don\'t really know how to explain it you don\'t want to be a burden อ่า');
  // From the benchmark outputs: lower-case "i", split contractions, Thai glued to a name.
  assert.equal(parseOpenThaiOutput({ text: 'one day when i rode over It s no better i m sure we re fine millerได้กล่าว' }).text,
    'one day when I rode over It\'s no better I\'m sure we\'re fine miller ได้กล่าว');
  // Left alone: Thai on its own, a real "s" or "t" that is not a contraction, numbers.
  assert.equal(parseOpenThaiOutput({ text: 'ปี 2026 วิตามิน c and plan b or the letter t' }).text, 'ปี 2026 วิตามิน c and plan b or the letter t');
  // Timed segments get the same tidying.
  assert.equal(parseOpenThaiOutput({ text: 'x', segments: [{ start: 0, end: 1, text: 'i don t knowนะ' }] }).words[0].text, 'I don\'t know นะ');
});
(async () => {
  // --- engine manager: lazy engines, per-call choice, Whisper fallback ---
  const { createEngineManager } = require('../src/main/engines/manager');
  const fake = (id, result) => {
    const e = { id, calls: [], closed: 0, started: 0 };
    e.transcribe = async (req) => { e.calls.push(req); return typeof result === 'function' ? result(req) : result; };
    e.close = async () => { e.closed++; };
    e.start = async () => { e.started++; };
    return e;
  };
  const rig = ({ mode = 'en', installed = { parakeet: true, qwen: true }, parakeet, qwen, whisper, openthai }) => {
    const state = { mode, installed: { ...installed }, logs: [], toasts: [], made: [] };
    const engines = {
      parakeet: parakeet || fake('parakeet', { ok: true, text: 'p', words: [] }),
      qwen: qwen || fake('qwen', { ok: true, text: 'q' }),
      whisper: whisper || fake('whisper', { ok: true, text: 'w' }),
      openthai: openthai || fake('openthai', { ok: true, text: 'o' }),
    };
    const mgr = createEngineManager({
      getSettings: () => ({ languageMode: state.mode }),
      setup: { installed: () => state.installed, paths: () => ({ parakeetDir: 'P', qwenModel: 'M', qwenMmproj: 'J', llamaDir: 'L', openthaiModel: 'OM', whisperBinDir: 'WB' }) },
      log: (...a) => state.logs.push(a.join(' ')),
      notify: (msg) => state.toasts.push(msg),
      logPath: 'llama.log',
      factories: {
        parakeet: (dir) => { state.made.push(['parakeet', dir]); return engines.parakeet; },
        qwen: (opts) => { state.made.push(['qwen', opts]); return engines.qwen; },
        openthai: (opts) => { state.made.push(['openthai', opts]); return engines.openthai; },
        whisper: () => { state.made.push(['whisper']); return engines.whisper; },
      },
    });
    return { state, engines, mgr };
  };
  const mgrTest = async (name, fn) => {
    try { await fn(); console.log('ok  ', name); }
    catch (err) { failed++; console.log('FAIL', name, '\n     ', err.message); }
  };

  await mgrTest('whisper engine: the fallback decodes Thai + English mode as Thai, English mode as before', async () => {
    const whisperMod = require('../src/main/whisper');
    const transcriberMod = require('../src/main/transcriber');
    const seen = [];
    const t0 = transcriberMod.transcribe; const w0 = whisperMod.transcribe;
    transcriberMod.transcribe = async ({ settings }) => { seen.push(['plain', settings.language]); return { ok: true, text: 'x' }; };
    whisperMod.transcribe = async ({ settings }) => { seen.push(['words', settings.language]); return { ok: true, text: '[00:00:00.000 --> 00:00:00.500]  hi' }; };
    try {
      const run = async (settings, words) => createWhisperEngine(() => settings).transcribe({ wavPath: 'a.wav', durationSeconds: 1, words });
      await run({ languageMode: 'th-en', language: 'en' });
      await run({ languageMode: 'th-en', language: 'en' }, true);
      await run({ languageMode: 'th-en', language: 'ja' });
      await run({ languageMode: 'th-en' });
      await run({ languageMode: 'en', language: 'en' });
      await run({ languageMode: 'th', language: 'en' });
      await run({ languageMode: 'th', language: 'ja' });
      assert.deepEqual(seen, [['plain', 'th'], ['words', 'th'], ['plain', 'ja'], ['plain', 'th'], ['plain', 'en'], ['plain', 'th'], ['plain', 'ja']]);
    } finally { transcriberMod.transcribe = t0; whisperMod.transcribe = w0; }
  });
  await mgrTest('manager: English dictation goes to Parakeet and is tagged', async () => {
    const { engines, mgr } = rig({});
    const r = await mgr.currentEngine().transcribe({ wavPath: 'a.wav', durationSeconds: 2 });
    assert.equal(r.text, 'p');
    assert.equal(r.engine, 'parakeet');
    assert.equal(engines.whisper.calls.length, 0);
  });
  await mgrTest('manager: engines are created once and cached; Parakeet can be warmed up front', async () => {
    const { state, mgr } = rig({});
    mgr.warm();
    mgr.currentEngine(); mgr.currentEngine();
    assert.deepEqual(state.made, [['parakeet', 'P']]);
  });
  await mgrTest('manager: Thai + English uses a started Qwen with the managed paths', async () => {
    const { state, engines, mgr } = rig({ mode: 'th-en' });
    const r = await mgr.currentEngine().transcribe({ wavPath: 'a.wav', durationSeconds: 2 });
    assert.equal(r.engine, 'qwen');
    const q = state.made.find((m) => m[0] === 'qwen')[1];
    assert.deepEqual([q.runtimeDir, q.model, q.mmproj, q.logPath], ['L', 'M', 'J', 'llama.log']);
    assert.equal(engines.qwen.started, 1);
  });
  await mgrTest('manager: Thai modes use a started OpenThai with the managed paths and never create Qwen', async () => {
    for (const m of ['th', 'th-en']) {
      const { state, engines, mgr } = rig({ mode: m, installed: { parakeet: true, qwen: true, openthai: true } });
      const r = await mgr.currentEngine().transcribe({ wavPath: 'a.wav', durationSeconds: 2 });
      assert.equal(r.engine, 'openthai');
      const o = state.made.find((x) => x[0] === 'openthai')[1];
      assert.deepEqual([o.binDir, o.model, o.logPath], ['WB', 'OM', 'whisper-server.log']);
      assert.equal(engines.openthai.started, 1);
      assert.equal(state.made.some((x) => x[0] === 'qwen'), false);
      assert.equal(engines.openthai.calls[0].forceLanguage, undefined, 'no forced language: the server is fixed to Thai');
    }
  });
  await mgrTest('manager: a failed OpenThai call falls back to Whisper, announced once', async () => {
    const { state, mgr } = rig({ mode: 'th-en', installed: { parakeet: true, openthai: true }, openthai: fake('openthai', { ok: false, error: 'down' }) });
    const r = await mgr.currentEngine().transcribe({ wavPath: 'a.wav', durationSeconds: 2 });
    assert.equal(r.engine, 'whisper');
    assert.equal(state.toasts.length, 1);
    assert.match(state.toasts[0], /Thai model failed/);
  });
  await mgrTest('manager: warm(openthai) starts it; warm does nothing when it is not installed', async () => {
    const a = rig({ mode: 'th', installed: { parakeet: true, openthai: true } });
    a.mgr.warm('openthai');
    assert.equal(a.engines.openthai.started, 1);
    const b = rig({ mode: 'th', installed: { parakeet: true, openthai: false } });
    b.mgr.warm('openthai');
    assert.deepEqual(b.state.made, []);
  });
  await mgrTest('manager: the engine is chosen on every call, so a mode switch applies to the next one', async () => {
    const { state, mgr } = rig({});
    const a = await mgr.currentEngine().transcribe({ wavPath: 'a.wav', durationSeconds: 2 });
    state.mode = 'th-en';
    const b = await mgr.currentEngine().transcribe({ wavPath: 'b.wav', durationSeconds: 2 });
    assert.deepEqual([a.engine, b.engine], ['parakeet', 'qwen']);
  });
  await mgrTest('manager: nothing installed means Whisper, without creating other engines', async () => {
    const { state, mgr } = rig({ installed: { parakeet: false, qwen: false } });
    const r = await mgr.currentEngine().transcribe({ wavPath: 'a.wav', durationSeconds: 2 });
    assert.equal(r.engine, 'whisper');
    assert.deepEqual(state.made, [['whisper']]);
  });
  await mgrTest('manager: a failed Parakeet call is retried on Whisper with the same request, logged, toasted once', async () => {
    const { state, engines, mgr } = rig({ parakeet: fake('parakeet', { ok: false, error: 'boom' }) });
    const req = { wavPath: 'a.wav', durationSeconds: 2, words: true };
    const r1 = await mgr.currentEngine().transcribe(req);
    const r2 = await mgr.currentEngine().transcribe(req);
    assert.equal(r1.text, 'w');
    assert.equal(r1.engine, 'whisper');
    assert.deepEqual(engines.whisper.calls, [req, req]);
    assert.equal(state.logs.filter((l) => /parakeet/.test(l) && /boom/.test(l)).length, 2, 'every fallback is logged');
    assert.equal(state.toasts.length, 1, 'one toast per session');
    assert.match(state.toasts[0], /English/);
    assert.equal(r2.engine, 'whisper');
  });
  await mgrTest('manager: a failed Qwen call falls back to Whisper with the Thai toast', async () => {
    const { state, mgr } = rig({ mode: 'th-en', qwen: fake('qwen', { ok: false, error: 'down' }) });
    const r = await mgr.currentEngine().transcribe({ wavPath: 'a.wav', durationSeconds: 2 });
    assert.equal(r.engine, 'whisper');
    assert.match(state.toasts[0], /Thai/);
  });
  await mgrTest('manager: an engine closed by a mode switch still falls back for that request, with no notice', async () => {
    const { state, mgr } = rig({ mode: 'th-en', qwen: fake('qwen', { ok: false, error: 'Qwen engine is closed', closed: true }) });
    const r = await mgr.currentEngine().transcribe({ wavPath: 'a.wav', durationSeconds: 2 });
    assert.equal(r.engine, 'whisper');
    assert.equal(r.text, 'w');
    assert.deepEqual(state.toasts, []);
  });
  await mgrTest('manager: the fallback notice counts as announced only once it was delivered', async () => {
    const { state, engines, mgr } = rig({ mode: 'th-en', qwen: fake('qwen', { ok: false, error: 'down' }) });
    let deliver = false;
    const mgr2 = createEngineManager({
      getSettings: () => ({ languageMode: 'th-en' }),
      setup: { installed: () => ({ qwen: true }), paths: () => ({}) },
      notify: (msg) => { state.toasts.push(msg); return deliver; },
      factories: { qwen: () => engines.qwen, parakeet: () => engines.parakeet, whisper: () => engines.whisper },
    });
    await mgr2.currentEngine().transcribe({ wavPath: 'a.wav' });
    assert.equal(state.toasts.length, 1);
    deliver = true;
    await mgr2.currentEngine().transcribe({ wavPath: 'a.wav' });
    assert.equal(state.toasts.length, 2, 'asked again because the first was not delivered');
    await mgr2.currentEngine().transcribe({ wavPath: 'a.wav' });
    assert.equal(state.toasts.length, 2, 'announced once delivered');
  });
  await mgrTest('manager: a factory that throws falls back to Whisper instead of escaping', async () => {
    const { state, engines } = rig({});
    const mgr = createEngineManager({
      getSettings: () => ({ languageMode: 'en' }),
      setup: { installed: () => ({ parakeet: true }), paths: () => ({}) },
      log: (...a) => state.logs.push(a.join(' ')),
      notify: (m) => state.toasts.push(m),
      factories: { parakeet: () => { throw new Error('ctor boom'); }, qwen: () => engines.qwen, whisper: () => engines.whisper },
    });
    mgr.warm();   // must not throw either
    const r = await mgr.currentEngine().transcribe({ wavPath: 'a.wav', durationSeconds: 2 });
    assert.equal(r.engine, 'whisper');
    assert.equal(r.text, 'w');
    assert.ok(state.logs.some((l) => /ctor boom/.test(l)));
    assert.equal(state.toasts.length, 1);
  });
  await mgrTest('manager: warm(qwen) starts Qwen; release(qwen) closes it and a later use makes a fresh one', async () => {
    const { state, engines, mgr } = rig({ mode: 'th-en' });
    mgr.warm('qwen');
    assert.equal(engines.qwen.started, 1);
    await mgr.release('qwen');
    assert.equal(engines.qwen.closed, 1);
    mgr.warm('qwen');
    assert.equal(state.made.filter((m) => m[0] === 'qwen').length, 2);
  });
  await mgrTest('manager: warm(qwen) does nothing when Qwen is not installed', async () => {
    const { state, mgr } = rig({ mode: 'th-en', installed: { parakeet: true, qwen: false } });
    mgr.warm('qwen');
    assert.equal(state.made.length, 0);
  });

  await mgrTest('manager: release then immediate warm leaves one live Qwen, started only after the old close finished', async () => {
    const order = [];
    let open = 0;
    const mk = (n) => {
      const e = fake('qwen', { ok: true, text: 'q' });
      e.start = async () => { order.push(`start${n}`); open++; };
      e.close = async () => { order.push(`close${n}-begin`); await new Promise((r) => setTimeout(r, 40)); order.push(`close${n}-end`); open--; };
      return e;
    };
    const made = [mk(1), mk(2)]; let i = 0;
    const { mgr } = rig({ mode: 'th-en' });
    const m2 = createEngineManager({
      getSettings: () => ({ languageMode: 'th-en' }),
      setup: { installed: () => ({ qwen: true }), paths: () => ({}) },
      factories: { qwen: () => made[i++], parakeet: () => fake('p', {}), whisper: () => fake('w', {}) },
    });
    m2.warm('qwen');
    const rel = m2.release('qwen');
    m2.warm('qwen');
    await rel; await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(order, ['start1', 'close1-begin', 'close1-end', 'start2']);
    assert.equal(open, 1);
    assert.equal(i, 2, 'a fresh engine object');
    await m2.close();
  });

  // --- language controller: the switch, the download and its failure ---
  const { createLanguageController } = require('../src/main/engines/language');
  const langRig = ({ mode = 'en', qwen = false, openthai = false, total = 1000 } = {}) => {
    const s = { mode, qwen, openthai, saved: [], toasts: [], events: [], calls: [], installs: [], changes: 0, t: 0 };
    const ctl = createLanguageController({
      getMode: () => s.mode,
      saveMode: (m) => { s.mode = m; s.saved.push(m); },
      installed: () => ({ parakeet: true, qwen: s.qwen, openthai: s.openthai }),
      downloadTotal: () => total,
      startQwen: () => s.calls.push('start'),
      stopQwen: () => s.calls.push('stop'),
      runInstall: (opts, onProgress, signal) => new Promise((resolve, reject) => {
        s.installs.push({ opts, onProgress, resolve, reject, signal });
        // Like the real installer: an abort ends the run as 'cancelled'.
        signal?.addEventListener('abort', () => { if (s.autoCancel !== false) resolve({ ok: false, error: 'cancelled' }); }, { once: true });
      }),
      notify: (kind, message) => s.toasts.push([kind, message]),
      log: () => {},
      broadcast: (st) => s.events.push(st),
      onChange: () => s.changes++,
      now: () => s.t,
    });
    return { s, ctl };
  };
  const tick = () => new Promise((r) => setImmediate(r));
  await mgrTest('language: English to Thai with no Thai engine asks first and changes nothing', async () => {
    const { s, ctl } = langRig({ total: 2500 });
    const st = ctl.set('th-en');
    assert.deepEqual(st.confirm, { mode: 'th-en', bytes: 2500 });
    assert.deepEqual(s.saved, []);
    assert.equal(s.installs.length, 0);
    assert.equal(ctl.state().mode, 'en');
    assert.deepEqual(s.calls, []);
  });
  await mgrTest('language: once confirmed, Thai is saved and the download starts', async () => {
    const { s, ctl } = langRig();
    const st = ctl.set('th-en', { confirmed: true });
    assert.equal(st.confirm, undefined);
    assert.deepEqual(s.saved, ['th-en']);
    assert.equal(s.installs.length, 1);
  });
  await mgrTest('language: the HUD badge asks too, for the mode it would move to', async () => {
    const { s, ctl } = langRig();
    assert.equal(ctl.cycle().confirm.mode, 'th');
    assert.equal(s.installs.length, 0);
    assert.equal(ctl.toggle('th').confirm.mode, 'th-en');
  });
  await mgrTest('language: with a Thai engine on disk nothing is asked', async () => {
    const { s, ctl } = langRig({ openthai: true });
    const st = ctl.set('th');
    assert.equal(st.confirm, undefined);
    assert.deepEqual(s.saved, ['th']);
  });
  await mgrTest('language: retrying a failed download from a Thai mode does not ask again', async () => {
    const { s, ctl } = langRig({ mode: 'th' });
    ctl.resume();
    s.installs[0].resolve({ ok: false, error: 'network down' });
    await tick();
    const st = ctl.toggle('th');
    assert.equal(st.confirm, undefined);
    assert.equal(s.installs.length, 2);
  });
  await mgrTest('language: with OpenThai installed, Thai mode needs no download and warms the Thai engine', async () => {
    const { s, ctl } = langRig({ openthai: true });
    ctl.set('th-en', { confirmed: true });
    assert.deepEqual(s.calls, ['start']);
    assert.equal(s.installs.length, 0, 'nothing to download');
    assert.equal(ctl.state().installed, true);
    assert.equal(ctl.state().downloading, null);
  });


  await mgrTest('language: Thai on without Qwen saves the mode, downloads, toasts, and starts Qwen when done', async () => {
    const { s, ctl } = langRig();
    ctl.set('th-en', { confirmed: true });
    assert.deepEqual(s.saved, ['th-en']);
    assert.deepEqual(s.installs[0].opts, { extras: ['qwen'] });
    assert.deepEqual(s.toasts, [['warn', "Thai mode is downloading (2.5 GB). Using the standard model until it's ready."]]);
    assert.deepEqual(ctl.state().downloading, { received: 0, total: 1000 });
    assert.equal(ctl.state().installed, false);
    s.qwen = true; s.installs[0].resolve({ ok: true });
    await tick();
    assert.deepEqual(s.calls, ['start']);
    assert.equal(ctl.state().downloading, null);
    assert.equal(ctl.state().installed, true);
    assert.equal(ctl.state().error, null);
    assert.ok(s.changes >= 2, 'tray told');
  });
  await mgrTest('language: a failed download keeps the mode, reports the error once, and asking again retries', async () => {
    const { s, ctl } = langRig();
    ctl.set('th-en', { confirmed: true });
    s.installs[0].resolve({ ok: false, error: 'network down' });
    await tick();
    assert.equal(ctl.state().mode, 'th-en');
    assert.equal(ctl.state().error, 'network down');
    assert.equal(ctl.state().downloading, null);
    assert.deepEqual(s.calls, []);
    assert.equal(s.toasts.length, 2);
    assert.match(s.toasts[1][1], /network down/);
    assert.equal(s.toasts[1][0], 'error');
    ctl.set('th-en', { confirmed: true });
    assert.equal(s.installs.length, 2, 'retried');
    assert.equal(ctl.state().error, null, 'error cleared while retrying');
  });
  await mgrTest('language: a download that throws is a failure too', async () => {
    const { s, ctl } = langRig();
    ctl.set('th-en', { confirmed: true });
    s.installs[0].reject(new Error('disk full'));
    await tick();
    assert.equal(ctl.state().error, 'disk full');
  });
  await mgrTest('language: switching to English mid-download aborts it, quietly, and keeps no error', async () => {
    const { s, ctl } = langRig();
    ctl.set('th-en', { confirmed: true });
    assert.equal(s.installs[0].signal.aborted, false);
    ctl.set('en');
    assert.equal(ctl.state().mode, 'en');
    assert.deepEqual(s.saved, ['th-en', 'en']);
    assert.equal(s.installs[0].signal.aborted, true, 'abort signalled');
    await tick();
    assert.equal(ctl.state().downloading, null);
    assert.equal(ctl.state().error, null);
    assert.equal(s.toasts.length, 1, 'only the "downloading" notice, no error toast');
    assert.ok(!s.calls.includes('start'));
  });
  await mgrTest('language: returning to English warms the English engine; Thai does not', async () => {
    const s = { warmed: 0, mode: 'en' };
    const ctl = createLanguageController({
      getMode: () => s.mode, saveMode: (m) => { s.mode = m; },
      installed: () => ({ qwen: true }), warmEnglish: () => { s.warmed++; },
    });
    ctl.set('th-en', { confirmed: true }); assert.equal(s.warmed, 0);
    ctl.set('en'); assert.equal(s.warmed, 1);
    ctl.set('en'); assert.equal(s.warmed, 1, 'no change, no warm');
  });
  await mgrTest('language: Thai again right after an abort starts a fresh download once the old one has stopped', async () => {
    const { s, ctl } = langRig();
    ctl.set('th-en', { confirmed: true });
    ctl.set('en');
    ctl.set('th-en', { confirmed: true });
    assert.equal(s.installs.length, 1, 'not before the aborted one ends');
    await tick();
    assert.equal(s.installs.length, 2);
    assert.equal(s.installs[1].signal.aborted, false);
    assert.ok(ctl.state().downloading);
  });
  await mgrTest('language: a download that finished anyway before the abort took effect is kept', async () => {
    const { s, ctl } = langRig();
    s.autoCancel = false;
    ctl.set('th-en', { confirmed: true });
    ctl.set('en');
    s.qwen = true; s.installs[0].resolve({ ok: true });
    await tick();
    assert.equal(ctl.state().installed, true);
    assert.ok(!s.calls.includes('start'));
  });
  await mgrTest('language: Thai on twice during a download does not start a second one', async () => {
    const { s, ctl } = langRig();
    ctl.set('th-en', { confirmed: true }); ctl.set('th-en', { confirmed: true });
    assert.equal(s.installs.length, 1);
    assert.equal(s.toasts.length, 1);
  });
  await mgrTest('language: Thai on with Qwen installed starts it without a download; English stops it', async () => {
    const { s, ctl } = langRig({ qwen: true });
    ctl.set('th-en', { confirmed: true });
    assert.equal(s.installs.length, 0);
    assert.deepEqual(s.calls, ['start']);
    assert.equal(s.toasts.length, 0);
    ctl.set('en');
    assert.deepEqual(s.calls, ['start', 'stop']);
  });
  await mgrTest('language: progress ticks do not call onChange (tray rebuild); real changes do', async () => {
    const { s, ctl } = langRig({ total: 1000 });
    ctl.set('th-en', { confirmed: true });
    const base = s.changes;
    const { onProgress } = s.installs[0];
    for (let k = 0; k < 5; k++) { s.t = k * 300; onProgress({ id: 'qwen', phase: 'download', received: k * 10, total: 800 }); }
    assert.ok(s.events.length >= 5, 'windows still hear progress');
    assert.equal(s.changes, base);
    s.installs[0].resolve({ ok: false, error: 'x' });
    await tick();
    assert.equal(s.changes, base + 1);
  });
  await mgrTest('language: a cancelled download or one finishing after a switch to English records the error without a toast', async () => {
    let r = langRig();
    r.ctl.set('th-en', { confirmed: true });
    r.s.installs[0].resolve({ ok: false, error: 'cancelled' });
    await tick();
    assert.equal(r.s.toasts.length, 1, 'only the downloading toast');
    assert.equal(r.ctl.state().error, 'cancelled');
    r = langRig();
    r.s.autoCancel = false;
    r.ctl.set('th-en', { confirmed: true }); r.ctl.set('en');
    r.s.installs[0].resolve({ ok: false, error: 'network down' });
    await tick();
    assert.equal(r.s.toasts.length, 1);
    assert.equal(r.ctl.state().error, 'network down');
  });
  await mgrTest('language: English to Thai-only downloads like both-languages mode and starts Qwen when done', async () => {
    const { s, ctl } = langRig();
    ctl.set('th', { confirmed: true });
    assert.deepEqual(s.saved, ['th']);
    assert.deepEqual(s.installs[0].opts, { extras: ['qwen'] });
    s.qwen = true; s.installs[0].resolve({ ok: true });
    await tick();
    assert.deepEqual(s.calls, ['start']);
    assert.equal(ctl.state().mode, 'th');
  });
  await mgrTest('language: Thai-only <-> both never stops or restarts Qwen, and never downloads twice', async () => {
    const { s, ctl } = langRig({ qwen: true });
    ctl.set('th', { confirmed: true });
    assert.deepEqual(s.calls, ['start']);
    ctl.set('th-en', { confirmed: true }); ctl.set('th', { confirmed: true }); ctl.set('th-en', { confirmed: true });
    assert.deepEqual(s.calls, ['start'], 'no stop, no second start');
    assert.deepEqual(s.saved, ['th', 'th-en', 'th', 'th-en']);
    assert.equal(s.installs.length, 0);
    ctl.set('en');
    assert.deepEqual(s.calls, ['start', 'stop']);
  });
  await mgrTest('language: swapping Thai-only <-> both mid-download keeps the one download; English aborts it', async () => {
    const { s, ctl } = langRig();
    ctl.set('th', { confirmed: true }); ctl.set('th-en', { confirmed: true });
    assert.equal(s.installs.length, 1);
    assert.equal(s.installs[0].signal.aborted, false);
    ctl.set('en');
    assert.equal(s.installs[0].signal.aborted, true);
  });
  await mgrTest('language: a failed Thai-only download toasts and records the error', async () => {
    const { s, ctl } = langRig();
    ctl.set('th', { confirmed: true });
    s.installs[0].resolve({ ok: false, error: 'network down' });
    await tick();
    assert.equal(ctl.state().error, 'network down');
    assert.match(s.toasts[1][1], /network down/);
  });
  await mgrTest('language: launch resume warms Qwen in Thai-only mode too', async () => {
    const r = langRig({ mode: 'th', qwen: true });
    r.ctl.resume();
    assert.deepEqual(r.s.calls, ['start']);
  });
  await mgrTest('language: toggle and cycle go through the same switch', async () => {
    const { s, ctl } = langRig({ qwen: true });
    ctl.toggle('th'); assert.equal(ctl.state().mode, 'th-en');
    ctl.toggle('en'); assert.equal(ctl.state().mode, 'th');
    ctl.toggle('th'); assert.equal(ctl.state().mode, 'th', 'last one on stays on');
    ctl.cycle(); assert.equal(ctl.state().mode, 'th-en');
    ctl.cycle(); assert.equal(ctl.state().mode, 'en');
    assert.deepEqual(s.saved, ['th-en', 'th', 'th-en', 'en']);
  });
  await mgrTest('language: clicking TH after a failed Thai download retries it in every Thai mode instead of switching', async () => {
    for (const mode of ['th', 'th-en']) {
      const { s, ctl } = langRig({ mode });
      ctl.set(mode);
      s.installs[0].resolve({ ok: false, error: 'network down' });
      await tick();
      ctl.toggle('th');
      assert.equal(s.installs.length, 2, 'retried');
      assert.equal(ctl.state().mode, mode, 'mode kept');
    }
  });
  await mgrTest('language: an invalid mode is ignored', async () => {
    const { s, ctl } = langRig();
    ctl.set('fr');
    assert.deepEqual(s.saved, []);
    assert.equal(ctl.state().mode, 'en');
  });
  await mgrTest('language: launch resume warms Qwen, resumes a missing download, and skips after an error', async () => {
    let r = langRig({ mode: 'th-en', qwen: true });
    r.ctl.resume();
    assert.deepEqual(r.s.calls, ['start']);
    r = langRig({ mode: 'th-en', qwen: false });
    r.ctl.resume();
    assert.equal(r.s.installs.length, 1);
    assert.equal(r.s.toasts.length, 0, 'quiet at launch');
    r.s.installs[0].resolve({ ok: false, error: 'x' });
    await tick();
    r.ctl.resume();
    assert.equal(r.s.installs.length, 1, 'no retry loop after an error');
    r = langRig({ mode: 'en' });
    r.ctl.resume();
    assert.equal(r.s.installs.length + r.s.calls.length, 0);
  });
  await mgrTest('language: progress is summed across steps, capped at the total, and broadcast at most 4 times a second', async () => {
    const { s, ctl } = langRig({ total: 1000 });
    ctl.set('th-en', { confirmed: true });
    const before = s.events.length;
    const { onProgress } = s.installs[0];
    onProgress({ id: 'qwen', phase: 'download', received: 100, total: 800 });
    s.t = 100; onProgress({ id: 'qwen', phase: 'download', received: 200, total: 800 });
    s.t = 200; onProgress({ id: 'qwen', phase: 'download', received: 300, total: 800 });
    assert.equal(s.events.length - before, 1, 'throttled');
    assert.equal(ctl.state().downloading.received, 300, 'state is always current');
    s.t = 400; onProgress({ id: 'qwen', phase: 'done' });
    s.t = 800; onProgress({ id: 'llama', phase: 'download', received: 150, total: 200 });
    assert.equal(ctl.state().downloading.received, 950);
    s.t = 1200; onProgress({ id: 'llama', phase: 'download', received: 9999, total: 200 });
    assert.equal(ctl.state().downloading.received, 1000);
  });
  await mgrTest('manager: Thai-only asks Qwen to force Thai; both-languages mode does not', async () => {
    const th = rig({ mode: 'th' });
    const r = await th.mgr.currentEngine().transcribe({ wavPath: 'a.wav', durationSeconds: 2 });
    assert.equal(r.engine, 'qwen');
    assert.equal(th.engines.qwen.calls[0].forceLanguage, 'Thai');
    const both = rig({ mode: 'th-en' });
    await both.mgr.currentEngine().transcribe({ wavPath: 'a.wav', durationSeconds: 2 });
    assert.equal(both.engines.qwen.calls[0].forceLanguage, undefined);
  });
  await mgrTest('manager: switching Thai-only <-> both keeps the same Qwen engine (no restart)', async () => {
    const { state, engines, mgr } = rig({ mode: 'th' });
    await mgr.currentEngine().transcribe({ wavPath: 'a.wav', durationSeconds: 2 });
    state.mode = 'th-en';
    await mgr.currentEngine().transcribe({ wavPath: 'b.wav', durationSeconds: 2 });
    assert.equal(state.made.filter((m) => m[0] === 'qwen').length, 1);
    assert.equal(engines.qwen.closed, 0);
  });
  await mgrTest('manager: a thrown engine counts as a failure; Whisper failing is returned as is', async () => {
    const p = fake('parakeet', () => { throw new Error('crash'); });
    const w = fake('whisper', { ok: false, error: 'no whisper' });
    const { mgr } = rig({ parakeet: p, whisper: w });
    const r = await mgr.currentEngine().transcribe({ wavPath: 'a.wav', durationSeconds: 2 });
    assert.equal(r.ok, false);
    assert.equal(r.error, 'no whisper');
    assert.equal(r.engine, 'whisper');
  });
  await mgrTest('manager: close() closes every engine that was created', async () => {
    const { engines, mgr } = rig({ mode: 'th-en' });
    await mgr.currentEngine().transcribe({ wavPath: 'a.wav', durationSeconds: 2 });
    await mgr.close();
    assert.equal(engines.qwen.closed, 1);
    assert.equal(engines.parakeet.closed, 0, 'never created, nothing to close');
  });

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

  // Qwen against a fake llama-server: start is shared, a killed server is restarted once, close is safe.
  {
    const os = require('node:os');
    const wav = path.join(os.tmpdir(), `yap-qwen-${process.pid}.wav`);
    fs.writeFileSync(wav, Buffer.alloc(100));
    const logPath = path.join(os.tmpdir(), `yap-qwen-${process.pid}.log`);
    const eng = createQwenEngine({
      runtimeDir: os.tmpdir(), model: 'unused', mmproj: 'unused', logPath,
      serverCommand: [process.execPath, path.join(__dirname, 'fixtures', 'fake-llama-server.js')],
    });
    try {
      const s1 = eng.start(); const s2 = eng.start();
      assert.equal(s1, s2, 'concurrent start shares one promise');
      await s1;
      assert.equal(eng.running(), true);
      const a = await eng.transcribe({ wavPath: wav, durationSeconds: 1 });
      assert.equal(a.ok, true, a.error);
      assert.equal(a.text, 'hello');
      assert.equal(a.words, undefined);
      const pid1 = eng.pid();
      process.kill(pid1);
      await new Promise((r) => setTimeout(r, 300));
      const [b, c] = await Promise.all([eng.transcribe({ wavPath: wav }), eng.transcribe({ wavPath: wav })]);
      assert.equal(b.ok, true, b.error);
      assert.equal(c.ok, true, c.error);
      assert.notEqual(eng.pid(), pid1, 'server was restarted');
      const bad = await eng.transcribe({ wavPath: 'C:/nonexistent.wav' });
      assert.equal(bad.ok, false);
      await eng.close(); await eng.close();
      assert.equal(eng.running(), false);
      const after = await eng.transcribe({ wavPath: wav });
      assert.equal(after.ok, false);
      console.log('ok   Qwen restarts a dead server once, shares startup, and closes cleanly');
    } catch (err) { failed++; console.log('FAIL Qwen fake server\n     ', err.message); }
    await eng.close();
    // A server that exits during startup fails fast with the log tail.
    const dud = createQwenEngine({
      runtimeDir: os.tmpdir(), model: 'x', mmproj: 'y', logPath,
      serverCommand: [process.execPath, path.join(__dirname, 'fixtures', 'dying-llama-server.js')],
    });
    try {
      const t0 = Date.now();
      const r = await dud.transcribe({ wavPath: wav });
      assert.equal(r.ok, false);
      assert.match(r.error, /boom: bad model/);
      assert.ok(Date.now() - t0 < 15000, 'failed fast');
      console.log('ok   Qwen server that dies at startup fails fast with the log tail');
    } catch (err) { failed++; console.log('FAIL Qwen startup death\n     ', err.message); }
    await dud.close();
    try { fs.unlinkSync(wav); fs.unlinkSync(logPath); } catch {}
  }

  // Long audio, length cut-offs and client errors against the fake server.
  {
    const os = require('node:os');
    const rate = 16000;
    const wav = path.join(os.tmpdir(), `yap-qwen-long-${process.pid}.wav`);
    const mk = (sec) => fs.writeFileSync(wav, chunk.encodeWav(tone(sec, rate), rate));
    const reqlog = path.join(os.tmpdir(), `yap-qwen-req-${process.pid}.txt`);
    const count = path.join(os.tmpdir(), `yap-qwen-count-${process.pid}.txt`);
    const lines = () => { try { return fs.readFileSync(reqlog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
    const spawns = () => { try { return fs.readFileSync(count, 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };
    const mkEng = () => createQwenEngine({
      runtimeDir: os.tmpdir(), model: 'u', mmproj: 'u', logPath: path.join(os.tmpdir(), `yap-qwen-long-${process.pid}.log`),
      serverCommand: [process.execPath, path.join(__dirname, 'fixtures', 'fake-llama-server.js')],
    });
    const fresh = (env = {}) => {
      for (const f of [reqlog, count]) { try { fs.unlinkSync(f); } catch {} }
      for (const k of ['FAKE_LLAMA_FAIL_FIRST', 'FAKE_LLAMA_MODE', 'FAKE_LLAMA_LENGTH', 'FAKE_LLAMA_NUMBER']) delete process.env[k];
      Object.assign(process.env, { FAKE_LLAMA_REQLOG: reqlog, FAKE_LLAMA_COUNT: count }, env);
    };
    const cases = [
      ['audio over 45 s is sent in ~30 s pieces and joined in order', async () => {
        fresh({ FAKE_LLAMA_NUMBER: '1' }); mk(100);
        const eng = mkEng();
        const r = await eng.transcribe({ wavPath: wav, durationSeconds: 100 });
        await eng.close();
        assert.equal(r.ok, true, r.error);
        const ls = lines();
        assert.ok(ls.length >= 3 && ls.length <= 4, `pieces ${ls.length}`);
        assert.equal(r.text, ls.map((_, i) => `hello ${i + 1}`).join(' '));
        for (const l of ls) assert.ok(l.bytes <= (36 * rate * 2) + 44, 'piece over 36 s');
        assert.equal(ls.reduce((n, l) => n + l.bytes - 44, 0), 100 * rate * 2, 'every sample sent once');
      }],
      ['Thai-only sends a "language Thai<asr_text>" assistant prefill, and only then; the text still parses', async () => {
        fresh(); mk(2);
        const eng = mkEng();
        const plain = await eng.transcribe({ wavPath: wav, durationSeconds: 2 });
        const forced = await eng.transcribe({ wavPath: wav, durationSeconds: 2, forceLanguage: 'Thai' });
        await eng.close();
        assert.equal(plain.ok, true, plain.error);
        assert.equal(forced.ok, true, forced.error);
        const [a, b] = lines();
        assert.equal(a.prefill, null);
        assert.equal(b.prefill, 'language Thai<asr_text>');
        assert.equal(forced.text, 'hello');
      }],
      ['audio of 40 s goes in one request, with a token budget that scales', async () => {
        fresh(); mk(40);
        const eng = mkEng();
        const r = await eng.transcribe({ wavPath: wav, durationSeconds: 40 });
        await eng.close();
        assert.equal(r.ok, true, r.error);
        const ls = lines();
        assert.equal(ls.length, 1);
        assert.ok(ls[0].maxTokens >= 40 * 12, `max_tokens ${ls[0].maxTokens}`);
      }],
      ['a reply cut off by the token limit is a failure, and the server is left running', async () => {
        fresh({ FAKE_LLAMA_LENGTH: '1' }); mk(5);
        const eng = mkEng();
        const r = await eng.transcribe({ wavPath: wav, durationSeconds: 5 });
        assert.equal(r.ok, false);
        assert.match(r.error, /token limit|truncat|cut/i);
        assert.equal(spawns(), 1, 'no restart');
        assert.equal(lines().length, 1, 'no retry');
        await eng.close();
      }],
      ['an HTTP 400 fails the request without killing or restarting the server', async () => {
        fresh({ FAKE_LLAMA_MODE: '400', FAKE_LLAMA_FAIL_FIRST: '1' }); mk(5);
        const eng = mkEng();
        await eng.start();
        const pid = eng.pid();
        const r = await eng.transcribe({ wavPath: wav, durationSeconds: 5 });
        assert.equal(r.ok, false);
        assert.match(r.error, /400/);
        assert.equal(eng.pid(), pid, 'same server');
        assert.equal(spawns(), 1);
        await eng.close();
      }],
      ['a request closed by the engine being closed is flagged closed', async () => {
        fresh(); mk(5);
        const eng = mkEng();
        await eng.start();
        await eng.close();
        const r = await eng.transcribe({ wavPath: wav });
        assert.equal(r.ok, false);
        assert.equal(r.closed, true);
      }],
    ];
    for (const [name, fn] of cases) {
      try { await fn(); console.log(`ok   Qwen: ${name}`); }
      catch (err) { failed++; console.log(`FAIL Qwen: ${name}\n     `, err.message); }
    }
    for (const k of ['FAKE_LLAMA_REQLOG', 'FAKE_LLAMA_COUNT', 'FAKE_LLAMA_FAIL_FIRST', 'FAKE_LLAMA_MODE', 'FAKE_LLAMA_LENGTH', 'FAKE_LLAMA_NUMBER']) delete process.env[k];
    for (const f of [wav, reqlog, count]) { try { fs.unlinkSync(f); } catch {} }
  }

  // A live-but-failing server: the request fails (500 or dropped socket), the engine restarts once and retries.
  {
    const os = require('node:os');
    const wav = path.join(os.tmpdir(), `yap-qwen-f-${process.pid}.wav`);
    fs.writeFileSync(wav, Buffer.alloc(100));
    const cases = [
      ['non-200 answer', { FAKE_LLAMA_MODE: '500' }, 1],
      ['dropped connection', { FAKE_LLAMA_MODE: 'drop' }, 1],
      ['two concurrent failing requests share one restart', { FAKE_LLAMA_MODE: '500' }, 2],
    ];
    for (const [name, env, concurrency] of cases) {
      const count = path.join(os.tmpdir(), `yap-qwen-count-${process.pid}.txt`);
      try { fs.unlinkSync(count); } catch {}
      Object.assign(process.env, env, { FAKE_LLAMA_COUNT: count, FAKE_LLAMA_FAIL_FIRST: '1' });
      const eng = createQwenEngine({
        runtimeDir: os.tmpdir(), model: 'u', mmproj: 'u', logPath: path.join(os.tmpdir(), `yap-qwen-f-${process.pid}.log`),
        serverCommand: [process.execPath, path.join(__dirname, 'fixtures', 'fake-llama-server.js')],
      });
      try {
        await eng.start();
        const pid1 = eng.pid();
        const rs = await Promise.all(Array.from({ length: concurrency }, () => eng.transcribe({ wavPath: wav })));
        for (const r of rs) { assert.equal(r.ok, true, r.error); assert.equal(r.text, 'hello'); }
        assert.notEqual(eng.pid(), pid1, 'restarted');
        assert.equal(fs.readFileSync(count, 'utf8').split('\n').filter(Boolean).length, 2, 'exactly one restart');
        console.log(`ok   Qwen restarts exactly once and retries: ${name}`);
      } catch (err) { failed++; console.log(`FAIL Qwen ${name}\n     `, err.message); }
      await eng.close();
      try { fs.unlinkSync(count); } catch {}
    }
    // Kill and transcribe at once: the request meets a dead port and still succeeds after one restart.
    delete process.env.FAKE_LLAMA_FAIL_FIRST; delete process.env.FAKE_LLAMA_MODE;
    const count = path.join(os.tmpdir(), `yap-qwen-count-${process.pid}.txt`);
    try { fs.unlinkSync(count); } catch {}
    process.env.FAKE_LLAMA_COUNT = count;
    const eng = createQwenEngine({
      runtimeDir: os.tmpdir(), model: 'u', mmproj: 'u', logPath: path.join(os.tmpdir(), `yap-qwen-f-${process.pid}.log`),
      serverCommand: [process.execPath, path.join(__dirname, 'fixtures', 'fake-llama-server.js')],
    });
    try {
      await eng.start();
      const pid1 = eng.pid();
      process.kill(pid1);
      const r = await eng.transcribe({ wavPath: wav });
      assert.equal(r.ok, true, r.error);
      assert.notEqual(eng.pid(), pid1);
      assert.equal(fs.readFileSync(count, 'utf8').split('\n').filter(Boolean).length, 2, 'exactly one respawn');
      console.log('ok   Qwen recovers when the server is killed right before a request');
    } catch (err) { failed++; console.log('FAIL Qwen kill-then-request\n     ', err.message); }
    await eng.close();
    delete process.env.FAKE_LLAMA_COUNT;
    try { fs.unlinkSync(count); fs.unlinkSync(wav); } catch {}
  }

  // OpenThai against a fake whisper-server: shared start, one restart on a dead or failing server, no restart on 4xx, safe close.
  {
    const os = require('node:os');
    const wav = path.join(os.tmpdir(), `yap-ot-${process.pid}.wav`);
    fs.writeFileSync(wav, Buffer.alloc(100));
    const count = path.join(os.tmpdir(), `yap-ot-count-${process.pid}.txt`);
    const arglog = path.join(os.tmpdir(), `yap-ot-args-${process.pid}.txt`);
    const spawns = () => { try { return fs.readFileSync(count, 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };
    const logs = () => { try { return fs.readFileSync(arglog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
    const ENVS = ['FAKE_WHISPER_COUNT', 'FAKE_WHISPER_FAIL_FIRST', 'FAKE_WHISPER_MODE', 'FAKE_WHISPER_ARGLOG', 'FAKE_WHISPER_DELAY'];
    const fresh = (env = {}) => {
      for (const f of [count, arglog]) { try { fs.unlinkSync(f); } catch {} }
      for (const k of ENVS) delete process.env[k];
      Object.assign(process.env, { FAKE_WHISPER_COUNT: count, FAKE_WHISPER_ARGLOG: arglog }, env);
    };
    const mk = () => createOpenThaiEngine({
      binDir: os.tmpdir(), model: 'unused.bin', logPath: path.join(os.tmpdir(), `yap-ot-${process.pid}.log`),
      serverCommand: [process.execPath, path.join(__dirname, 'fixtures', 'fake-whisper-server.js')],
    });
    const check = async (name, fn) => {
      const eng = mk();
      try { await fn(eng); console.log(`ok   ${name}`); }
      catch (err) { failed++; console.log(`FAIL ${name}\n     `, err.message); }
      await eng.close();
    };

    fresh();
    await check('OpenThai: start is shared, the request is language th with no -ac, text and timed segments come back', async (eng) => {
      const s1 = eng.start(); const s2 = eng.start();
      assert.equal(s1, s2, 'concurrent start shares one promise');
      await s1;
      assert.equal(eng.running(), true);
      const r = await eng.transcribe({ wavPath: wav, durationSeconds: 1, words: true });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.text, 'สวัสดี hello');
      assert.deepEqual(r.words, [{ startMs: 0, endMs: 1500, text: 'สวัสดี' }, { startMs: 2000, endMs: 3250, text: 'hello' }]);
      assert.equal(typeof r.elapsedMs, 'number');
      const [spawn, req] = logs();
      assert.ok(!spawn.args.includes('-ac'), 'server started without -ac');
      assert.equal(spawn.args[spawn.args.indexOf('-l') + 1], 'th');
      assert.equal(spawn.args[spawn.args.indexOf('-bs') + 1], '5');
      assert.equal(req.url, '/inference');
      assert.equal(req.fields.language, 'th');
      assert.equal(req.fields.response_format, 'verbose_json');
      assert.equal(req.fields.file, '<100 bytes>');
      assert.ok(!('audio_ctx' in req.fields), 'request carries no audio context');
      assert.equal(spawns(), 1);
    });

    fresh();
    await check('OpenThai: a killed server is restarted once, concurrent callers share the restart', async (eng) => {
      await eng.start();
      const pid1 = eng.pid();
      process.kill(pid1);
      await new Promise((r) => setTimeout(r, 300));
      const rs = await Promise.all([eng.transcribe({ wavPath: wav }), eng.transcribe({ wavPath: wav })]);
      for (const r of rs) assert.equal(r.ok, true, r.error);
      assert.notEqual(eng.pid(), pid1, 'restarted');
      assert.equal(spawns(), 2, 'exactly one restart');
    });

    for (const mode of ['500', 'drop']) {
      fresh({ FAKE_WHISPER_FAIL_FIRST: '1', FAKE_WHISPER_MODE: mode });
      await check(`OpenThai: ${mode === '500' ? '5xx answer' : 'dropped connection'} restarts once and retries`, async (eng) => {
        await eng.start();
        const r = await eng.transcribe({ wavPath: wav });
        assert.equal(r.ok, true, r.error);
        assert.equal(spawns(), 2, 'exactly one restart');
      });
    }

    fresh({ FAKE_WHISPER_FAIL_FIRST: '1', FAKE_WHISPER_MODE: '400' });
    await check('OpenThai: a 4xx is the request\'s fault: reported, server kept', async (eng) => {
      await eng.start();
      const pid = eng.pid();
      const r = await eng.transcribe({ wavPath: wav });
      assert.equal(r.ok, false);
      assert.match(r.error, /400/);
      assert.equal(eng.pid(), pid, 'same server');
      assert.equal(spawns(), 1, 'no restart');
    });

    fresh();
    await check('OpenThai: an unreadable wav fails without touching the server', async (eng) => {
      const r = await eng.transcribe({ wavPath: 'C:/nonexistent.wav' });
      assert.equal(r.ok, false);
      assert.equal(spawns(), 0);
    });

    fresh();
    await check('OpenThai: close is idempotent, kills only its child, and later calls answer closed', async (eng) => {
      await eng.start();
      const pid = eng.pid();
      await eng.close(); await eng.close();
      assert.equal(eng.running(), false);
      await new Promise((r) => setTimeout(r, 300));
      assert.throws(() => process.kill(pid, 0), 'child is gone');
      const r = await eng.transcribe({ wavPath: wav });
      assert.deepEqual([r.ok, r.closed], [false, true]);
    });

    fresh({ FAKE_WHISPER_DELAY: '600' });
    await check('OpenThai: closed mid-request answers ok:false with closed:true, not a restart', async (eng) => {
      await eng.start();
      const p = eng.transcribe({ wavPath: wav });
      await new Promise((r) => setTimeout(r, 150));
      await eng.close();
      const r = await p;
      assert.deepEqual([r.ok, r.closed], [false, true]);
      assert.equal(spawns(), 1, 'no restart after close');
    });

    // A server that exits during startup fails fast with the log tail.
    fresh();
    const dud = createOpenThaiEngine({
      binDir: os.tmpdir(), model: 'x', logPath: path.join(os.tmpdir(), `yap-ot-${process.pid}.log`),
      serverCommand: [process.execPath, path.join(__dirname, 'fixtures', 'dying-llama-server.js')],
    });
    try {
      const t0 = Date.now();
      const r = await dud.transcribe({ wavPath: wav });
      assert.equal(r.ok, false);
      assert.match(r.error, /boom: bad model/);
      assert.ok(Date.now() - t0 < 15000, 'failed fast');
      console.log('ok   OpenThai server that dies at startup fails fast with the log tail');
    } catch (err) { failed++; console.log('FAIL OpenThai startup death\n     ', err.message); }
    await dud.close();
    for (const k of ENVS) delete process.env[k];
    for (const f of [wav, count, arglog, path.join(os.tmpdir(), `yap-ot-${process.pid}.log`)]) { try { fs.unlinkSync(f); } catch {} }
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

  const qDir = process.env.YAPANESE_QWEN_DIR;
  const qModel = process.env.YAPANESE_QWEN_MODEL;
  const qMmproj = process.env.YAPANESE_QWEN_MMPROJ;
  const tDir = process.env.YAPANESE_THAI_DIR;
  if (!qDir || !qModel || !qMmproj || !tDir) {
    console.log('skip Qwen live test (set YAPANESE_QWEN_DIR, _MODEL, _MMPROJ and YAPANESE_THAI_DIR)');
  } else {
    const os = require('node:os');
    const wav = path.join(tDir, JSON.parse(fs.readFileSync(path.join(tDir, 'manifest.json'), 'utf8')).th[0].file);
    const eng = createQwenEngine({ runtimeDir: qDir, model: qModel, mmproj: qMmproj, logPath: path.join(os.tmpdir(), 'yap-qwen-live.log') });
    try {
      const t0 = Date.now();
      await eng.start();
      const cold = Date.now() - t0;
      const r = await eng.transcribe({ wavPath: wav, durationSeconds: 10 });
      assert.equal(r.ok, true, r.error);
      assert.match(r.text, /[฀-๿]/, 'Thai characters');
      const pid = eng.pid();
      process.kill(pid); // no wait: the request meets the dead server
      const t1 = Date.now();
      const r2 = await eng.transcribe({ wavPath: wav, durationSeconds: 10 });
      const warm = Date.now() - t1;
      assert.equal(r2.ok, true, r2.error);
      assert.notEqual(eng.pid(), pid);
      console.log(`ok   Qwen live: cold start ${(cold / 1000).toFixed(1)} s, per-clip ${r.elapsedMs} ms, restart+retry ${(warm / 1000).toFixed(1)} s, "${r.text.slice(0, 40)}"`);
    } catch (err) { failed++; console.log('FAIL Qwen live\n     ', err.message); }
    await eng.close();
  }

  if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
  console.log('\nall passed');
})();
