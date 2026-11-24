'use strict';

/**
 * Exercise first-run setup without Electron and without the UI.
 *
 *   node tools/test-setup.js                 what is installed, and what setup would do
 *   node tools/test-setup.js --install       actually run it (cpu engine unless --cuda)
 *   node tools/test-setup.js --install --cuda --extras fast
 *
 * The install path here is the same code the Setup screen drives, so a
 * failure that only shows up against the real endpoints — a moved release, a
 * changed digest — is findable without speaking into a microphone.
 */

const setup = require('../src/main/setup');

// ---- Offline checks: paths, installed(), runtime asset choice ------------
// Run against a temp LOCALAPPDATA so nothing real is read or written.
{
  const assert = require('node:assert/strict');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');

  let failed = 0;
  const test = async (name, fn) => {
    try { await fn(); console.log('ok  ', name); }
    catch (err) { failed++; console.log('FAIL', name, '\n     ', err.message); }
  };
  const stub = (file, bytes) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const fd = fs.openSync(file, 'w');
    fs.ftruncateSync(fd, bytes);
    fs.closeSync(fd);
  };

  const realLocal = process.env.LOCALAPPDATA;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yap-setup-test-'));
  process.env.LOCALAPPDATA = tmp;

  const done = (async () => {
    await test('paths() is pure path math under the yap folder', () => {
      const p = setup.paths();
      assert.equal(p.parakeetDir, path.join(tmp, 'yap', 'models', 'parakeet-tdt-0.6b-v2-int8'));
      assert.equal(p.qwenModel, path.join(tmp, 'yap', 'models', 'qwen3-asr-1.7b', 'Qwen3-ASR-1.7B-Q8_0.gguf'));
      assert.equal(p.qwenMmproj, path.join(tmp, 'yap', 'models', 'qwen3-asr-1.7b', 'mmproj-Qwen3-ASR-1.7B-Q8_0.gguf'));
      assert.equal(p.llamaDir, path.join(tmp, 'yap', 'llama'));
      assert.equal(fs.existsSync(path.join(tmp, 'yap')), false);
    });

    await test('installed() is false for an empty models dir', () => {
      assert.deepEqual(setup.installed(), { parakeet: false, qwen: false });
    });

    await test('parakeet is installed once all four files have the declared sizes', () => {
      const m = setup.MODELS.parakeet;
      const dir = setup.paths().parakeetDir;
      for (const f of m.files.slice(0, 3)) stub(path.join(dir, f.name), f.bytes);
      assert.equal(setup.installed().parakeet, false);
      const last = m.files[3];
      stub(path.join(dir, last.name), last.bytes + 1);
      assert.equal(setup.installed().parakeet, false, 'wrong size must not count');
      stub(path.join(dir, last.name), last.bytes);
      assert.equal(setup.installed().parakeet, true);
      assert.equal(m.files.find((f) => f.name === 'encoder.int8.onnx').bytes, 652282309);
    });

    await test('qwen needs both model files and llama-server.exe', () => {
      const m = setup.MODELS.qwen;
      const dir = path.join(tmp, 'yap', 'models', m.dir);
      for (const f of m.files) stub(path.join(dir, f.name), f.bytes);
      assert.equal(setup.installed().qwen, false, 'no runtime yet');
      stub(path.join(setup.paths().llamaDir, 'llama-server.exe'), 10);
      assert.equal(setup.installed().qwen, true);
      fs.rmSync(path.join(dir, m.files[1].name));
      assert.equal(setup.installed().qwen, false, 'missing mmproj');
    });

    await test('runtime assets: cuda zips for NVIDIA, cpu zip otherwise', async () => {
      const cuda = await setup.runtimeAssets({ nvidia: true });
      assert.deepEqual(cuda.map((a) => a.file), [
        'llama-b12560-bin-win-cuda-12.4-x64.zip', 'cudart-llama-bin-win-cuda-12.4-x64.zip']);
      const cpu = await setup.runtimeAssets({ nvidia: false });
      assert.deepEqual(cpu.map((a) => a.file), ['llama-b12560-bin-win-cpu-x64.zip']);
      for (const a of [...cuda, ...cpu]) {
        assert.match(a.sha256, /^[0-9a-f]{64}$/);
        assert.ok(a.bytes > 0);
      }
    });

    await test('every model file is pinned with size and sha256', () => {
      for (const id of ['parakeet', 'qwen']) {
        for (const f of setup.MODELS[id].files) {
          assert.match(f.sha256, /^[0-9a-f]{64}$/, f.name);
          assert.ok(f.bytes > 0, f.name);
        }
      }
    });
  })().finally(() => {
    process.env.LOCALAPPDATA = realLocal;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  module.exports = { offline: done.then(() => { if (failed) { console.log(`\n${failed} failed`); process.exit(1); } console.log('\nall passed\n'); }) };
}

const argv = process.argv.slice(2);
const has = (flag) => argv.includes(flag);
const valueOf = (flag) => {
  const at = argv.indexOf(flag);
  return at === -1 ? null : argv[at + 1];
};

function bar(received, total, width = 28) {
  const filled = total ? Math.round((received / total) * width) : 0;
  return `[${'#'.repeat(filled)}${'.'.repeat(width - filled)}]`;
}

const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;

(async () => {
  await module.exports.offline;
  const state = await setup.inspect();

  console.log(`ready:       ${state.ready}`);
  console.log(`gpu:         ${state.gpu.nvidia ? 'NVIDIA present' : 'no NVIDIA adapter'} -> recommends ${state.recommended}`);
  console.log(`engine:      ${state.engine.installed ? `${state.engine.kind} at ${state.engine.path}` : 'not installed'}`);
  console.log(`bin dir:     ${state.binDir}`);
  console.log(`models dir:  ${state.modelsDir}`);
  console.log('models:');
  for (const m of state.models) {
    console.log(`  ${m.installed ? 'x' : ' '} ${m.id.padEnd(7)} ${mb(m.bytes).padStart(9)}  ${m.required ? 'required' : 'optional'}`);
  }

  if (!has('--install')) {
    console.log('\n(run with --install to fetch what is missing)');
    return;
  }

  const engine = state.engine.installed ? null : (has('--cuda') ? 'cuda' : 'cpu');
  const extras = valueOf('--extras') ? valueOf('--extras').split(',') : [];
  console.log(`\ninstalling: engine=${engine || 'already present'} extras=${extras.join(',') || 'none'}\n`);

  // A 640 MB download fires this a few thousand times. Redrawing on every
  // one of them is what turns a test log into three megabytes of bar.
  let lastDraw = 0;
  const draw = (line, force) => {
    if (!force && Date.now() - lastDraw < 250) return;
    lastDraw = Date.now();
    process.stdout.write(`\r${line.padEnd(72)}`);
  };

  const res = await setup.install({ engine, extras }, {
    onLog: (m) => process.stdout.write(`\r${''.padEnd(72)}\r${m}\n`),
    onProgress: (p) => {
      if (p.phase === 'download' && p.total) {
        draw(`${p.label} ${bar(p.received, p.total)} ${mb(p.received)} / ${mb(p.total)}`,
             p.received === p.total);
      } else if (p.phase === 'install') {
        draw(`${p.label} unpacking…`, true);
      } else if (p.phase === 'done') {
        draw(`${p.label} done`, true);
        process.stdout.write('\n');
      }
    },
  });

  console.log(`\n\n${res.ok ? 'ok' : `FAILED at ${res.failed}: ${res.error}`}`);
  const after = await setup.inspect();
  console.log(`ready: ${after.ready}`);
  process.exit(res.ok ? 0 : 1);
})().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
