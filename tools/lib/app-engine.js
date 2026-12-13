'use strict';

const path = require('node:path');
const os = require('node:os');

/**
 * The app's own engine layer, as a bench engine: `app:en`, `app:th` or `app:th-en`.
 * Builds the manager from setup.paths() exactly as src/main/main.js does, so a
 * benchmark exercises the shipped code, not a copy. A silent Whisper fallback
 * would invalidate the numbers, so any result from another engine throws.
 *
 *   { name, transcribe(file, seconds) -> text, stop() -> Promise }
 */
// The engine that must answer is whatever the app's own mode mapping picks on this machine.
const MODES = { 'app:en': { mode: 'en' }, 'app:th': { mode: 'th' }, 'app:th-en': { mode: 'th-en' } };

function createAppEngine(kind, { logPath = path.join(os.tmpdir(), 'yapanese-bench-llama.log') } = {}) {
  const want = MODES[kind];
  if (!want) throw new Error(`unknown app engine "${kind}"`);
  const setup = require('../../src/main/setup');
  const { pickEngine } = require('../../src/main/engines');
  const engine = pickEngine({ languageMode: want.mode, installed: setup.installed() });
  if (engine === 'whisper') throw new Error(`no engine for ${want.mode} is installed (run the app's setup first)`);
  const { createEngineManager } = require('../../src/main/engines/manager');
  const manager = createEngineManager({
    getSettings: () => ({ languageMode: want.mode, speed: 'balanced', language: 'en', vad: true, model: '' }),
    setup,
    logPath,
    log: (...a) => console.error('[engine]', ...a),
  });
  return {
    name: `${kind} (${engine}, via the app's engine manager)`,
    async transcribe(file, seconds) {
      const e = manager.currentEngine();
      const res = await e.transcribe({ wavPath: file, durationSeconds: seconds, settings: { speed: 'balanced', language: 'en', vad: true, model: '' } });
      if (!res || !res.ok) throw new Error(`${engine} failed: ${res && res.error}`);
      if (res.engine !== engine) throw new Error(`expected ${engine} but ${res.engine} answered`);
      return res.text;
    },
    stop: () => manager.close(),
  };
}

module.exports = { createAppEngine, isAppEngine: (k) => Object.prototype.hasOwnProperty.call(MODES, k) };
