'use strict';

const path = require('node:path');
const os = require('node:os');

/**
 * The app's own engine layer, as a bench engine: `app:en` or `app:th-en`.
 * Builds the manager from setup.paths() exactly as src/main/main.js does, so a
 * benchmark exercises the shipped code, not a copy. A silent Whisper fallback
 * would invalidate the numbers, so any result from another engine throws.
 *
 *   { name, transcribe(file, seconds) -> text, stop() -> Promise }
 */
const MODES = { 'app:en': { mode: 'en', engine: 'parakeet' }, 'app:th-en': { mode: 'th-en', engine: 'qwen' } };

function createAppEngine(kind, { logPath = path.join(os.tmpdir(), 'yapanese-bench-llama.log') } = {}) {
  const want = MODES[kind];
  if (!want) throw new Error(`unknown app engine "${kind}"`);
  const setup = require('../../src/main/setup');
  if (!setup.installed()[want.engine]) throw new Error(`${want.engine} is not installed (run the app's setup first)`);
  const { createEngineManager } = require('../../src/main/engines/manager');
  const manager = createEngineManager({
    getSettings: () => ({ languageMode: want.mode, speed: 'balanced', language: 'en', vad: true, model: '' }),
    setup,
    logPath,
    log: (...a) => console.error('[engine]', ...a),
  });
  return {
    name: `${kind} (${want.engine}, via the app's engine manager)`,
    async transcribe(file, seconds) {
      const e = manager.currentEngine();
      const res = await e.transcribe({ wavPath: file, durationSeconds: seconds, settings: { speed: 'balanced', language: 'en', vad: true, model: '' } });
      if (!res || !res.ok) throw new Error(`${want.engine} failed: ${res && res.error}`);
      if (res.engine !== want.engine) throw new Error(`expected ${want.engine} but ${res.engine} answered`);
      return res.text;
    },
    stop: () => manager.close(),
  };
}

module.exports = { createAppEngine, isAppEngine: (k) => Object.prototype.hasOwnProperty.call(MODES, k) };
