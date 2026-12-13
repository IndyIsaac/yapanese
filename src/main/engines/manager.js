'use strict';

const path = require('node:path');
const { pickEngine, qwenLanguage } = require('./index');

const FALLBACK_NOTICE = {
  parakeet: 'The English model failed, so the standard model was used.',
  qwen: 'The Thai model failed, so the standard model was used.',
  openthai: 'The Thai model failed, so the standard model was used.',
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
 * retried on Whisper; that is logged every time and announced once a session
 * (not when the engine was merely closed by a language switch).
 * Every result carries `engine`, the id of whichever engine produced it.
 */
function createEngineManager({ getSettings, setup, log = () => {}, notify = () => {}, logPath, factories } = {}) {
  const make = factories || {
    parakeet: (dir) => require('./parakeet').createParakeetEngine(dir),
    qwen: (opts) => require('./qwen').createQwenEngine(opts),
    openthai: (opts) => require('./openthai').createOpenThaiEngine(opts),
    whisper: (get) => require('./whisper').createWhisperEngine(get),
  };
  const engines = {};
  const releasing = {};   // id -> promise of a close still in flight
  let announced = false;

  function get(id) {
    if (engines[id]) return engines[id];
    const p = setup.paths();
    if (id === 'parakeet') {
      engines.parakeet = make.parakeet(p.parakeetDir);
    } else if (id === 'qwen' || id === 'openthai') {
      const inst = id === 'qwen'
        ? make.qwen({ runtimeDir: p.llamaDir, model: p.qwenModel, mmproj: p.qwenMmproj, logPath, log })
        : make.openthai({
          binDir: p.whisperBinDir, model: p.openthaiModel, vadModel: p.vadModel, log,
          logPath: logPath ? path.join(path.dirname(logPath), 'whisper-server.log') : undefined,
        });
      engines[id] = inst;
      // Load the model now rather than on the first segment, but only once an
      // older one that is still closing has let go of the port and the GPU.
      const gate = releasing[id];
      const begin = () => (engines[id] === inst ? inst.start() : undefined);
      Promise.resolve(gate ? gate.then(begin) : begin()).catch((err) => log(`${id}: start failed —`, err.message));
    } else {
      engines.whisper = make.whisper(getSettings);
    }
    return engines[id];
  }

  /** Create an engine early so its model load is not paid by the first use:
   *  Parakeet by default, or Qwen / OpenThai (which also start their servers). A factory
   *  that throws is logged and left for the Whisper fallback. */
  function warm(id = 'parakeet') {
    if (!setup.installed()[id]) return;
    try { get(id); } catch (err) { log(`engine: ${id} could not be created —`, err.message); }
  }

  /** Close and forget one engine (leaving Thai mode frees the llama server). */
  function release(id) {
    const e = engines[id];
    delete engines[id];
    if (!e) return releasing[id] || undefined;
    const p = Promise.resolve(e.close()).catch(() => {}).then(() => { if (releasing[id] === p) delete releasing[id]; });
    releasing[id] = p;
    return p;
  }

  /** The one-per-session fallback notice. notify() may answer false when it
   *  could not reach the user (no visible window, no OS notification); the
   *  notice then stays unannounced so the next fallback tries again. */
  function announce(failedId) {
    if (announced) return;
    try { announced = notify(FALLBACK_NOTICE[failedId]) !== false; } catch {}
  }

  function whisperOnly(failedId) {
    return {
      id: 'whisper',
      async transcribe(req) {
        announce(failedId);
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
    // Thai-only mode tells Qwen which language to decode in; the fallback gets
    // the plain request (Whisper picks its language from the mode itself).
    const forced = id === 'qwen' ? qwenLanguage(languageMode) : null;
    return {
      id,
      async transcribe(req) {
        let res;
        try { await releasing[id]; res = await primary.transcribe(forced ? { ...req, forceLanguage: forced } : req); }
        catch (err) { res = { ok: false, error: err.message }; }
        if (res && res.ok) return { ...res, engine: id };
        log(`engine: ${id} failed (${res && res.error}); retrying with whisper`);
        // An engine closed because the user switched modes is not a failure to report.
        if (!(res && res.closed)) announce(id);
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
