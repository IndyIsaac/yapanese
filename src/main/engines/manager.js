'use strict';

const { pickEngine } = require('./index');

const FALLBACK_NOTICE = {
  parakeet: 'The English model failed, so the standard model was used.',
  qwen: 'The Thai + English model failed, so the standard model was used.',
};

/**
 * Owns the speech engines and answers "which one now?". Electron-free: the
 * settings, setup state, logging and the user-facing notice are injected.
 *
 *   currentEngine() -> { id, transcribe(req) }
 *
 * The choice is made on every call, so a language-mode switch applies from
 * the next recording or meeting segment. Engines are created lazily and kept.
 * When Parakeet or Qwen answer ok:false (or throw), the same request is
 * retried on Whisper; that is logged every time and announced once a session.
 * Every result carries `engine`, the id of whichever engine produced it.
 */
function createEngineManager({ getSettings, setup, log = () => {}, notify = () => {}, logPath, factories } = {}) {
  const make = factories || {
    parakeet: (dir) => require('./parakeet').createParakeetEngine(dir),
    qwen: (opts) => require('./qwen').createQwenEngine(opts),
    whisper: (get) => require('./whisper').createWhisperEngine(get),
  };
  const engines = {};
  let announced = false;

  function get(id) {
    if (engines[id]) return engines[id];
    const p = setup.paths();
    if (id === 'parakeet') {
      engines.parakeet = make.parakeet(p.parakeetDir);
    } else if (id === 'qwen') {
      engines.qwen = make.qwen({ runtimeDir: p.llamaDir, model: p.qwenModel, mmproj: p.qwenMmproj, logPath, log });
      // Load the model now rather than on the first segment.
      Promise.resolve(engines.qwen.start()).catch((err) => log('qwen: start failed —', err.message));
    } else {
      engines.whisper = make.whisper(getSettings);
    }
    return engines[id];
  }

  /** Create an engine early so its model load is not paid by the first use:
   *  Parakeet by default, or Qwen (which also starts its server). A factory
   *  that throws is logged and left for the Whisper fallback. */
  function warm(id = 'parakeet') {
    if (!setup.installed()[id]) return;
    try { get(id); } catch (err) { log(`engine: ${id} could not be created —`, err.message); }
  }

  /** Close and forget one engine (leaving Thai mode frees the llama server). */
  async function release(id) {
    const e = engines[id];
    delete engines[id];
    if (e) await Promise.resolve(e.close()).catch(() => {});
  }

  function whisperOnly(failedId) {
    return {
      id: 'whisper',
      async transcribe(req) {
        if (!announced) {
          announced = true;
          try { notify(FALLBACK_NOTICE[failedId]); } catch {}
        }
        return { ...(await get('whisper').transcribe(req)), engine: 'whisper' };
      },
    };
  }

  function currentEngine() {
    const languageMode = (getSettings() || {}).languageMode || 'en';
    const id = pickEngine({ languageMode, installed: setup.installed() });
    let primary;
    try { primary = get(id); }
    catch (err) {
      // A constructor that throws is the same as an engine that answers
      // ok:false: dictation falls back to Whisper rather than failing.
      log(`engine: ${id} could not be created (${err.message}); using whisper`);
      return whisperOnly(id);
    }
    if (id === 'whisper') {
      return {
        id,
        async transcribe(req) { return { ...(await primary.transcribe(req)), engine: 'whisper' }; },
      };
    }
    return {
      id,
      async transcribe(req) {
        let res;
        try { res = await primary.transcribe(req); }
        catch (err) { res = { ok: false, error: err.message }; }
        if (res && res.ok) return { ...res, engine: id };
        log(`engine: ${id} failed (${res && res.error}); retrying with whisper`);
        if (!announced) {
          announced = true;
          try { notify(FALLBACK_NOTICE[id]); } catch {}
        }
        return { ...(await get('whisper').transcribe(req)), engine: 'whisper' };
      },
    };
  }

  async function close() {
    const open = Object.values(engines);
    for (const id of Object.keys(engines)) delete engines[id];
    await Promise.all(open.map((e) => Promise.resolve(e.close()).catch(() => {})));
  }

  return { currentEngine, warm, release, close };
}

module.exports = { createEngineManager };
