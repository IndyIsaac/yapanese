'use strict';

/**
 * Which speech engine serves a language mode. Pure, so it can be required
 * without Electron.
 *
 *   en    -> Parakeet when installed
 *   th-en -> Qwen3-ASR when installed
 *   anything else, or the engine missing -> Whisper, which is always the fallback
 */
function pickEngine({ languageMode, installed } = {}) {
  const has = installed || {};
  if (languageMode === 'th-en') return has.qwen ? 'qwen' : 'whisper';
  return has.parakeet ? 'parakeet' : 'whisper';
}

const MODES = ['en', 'th-en'];

/**
 * The outcome of asking for a language mode. Pure.
 *
 *   -> { mode, engine, download: 'qwen' | null, stopQwen?: true }
 *
 * `download` is set when Thai + English is wanted and Qwen is not on disk
 * (and no download is already running, per opts.downloading): the engine
 * stays Whisper until it lands. Asking for Thai again after a failed
 * download is the retry. `stopQwen` appears only when leaving Thai mode.
 * An unknown requested mode changes nothing.
 */
function nextModeState(current, requested, installed, { downloading = false } = {}) {
  const has = installed || {};
  const from = current === 'th-en' ? 'th-en' : 'en';
  const mode = MODES.includes(requested) ? requested : from;
  const out = { mode, engine: pickEngine({ languageMode: mode, installed: has }), download: null };
  if (mode === 'th-en' && !has.qwen && !downloading) out.download = 'qwen';
  if (from === 'th-en' && mode === 'en') out.stopQwen = true;
  return out;
}

module.exports = { pickEngine, nextModeState, MODES };
