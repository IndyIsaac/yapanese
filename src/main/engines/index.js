'use strict';

/**
 * Which speech engine serves a language mode, and how modes change. Pure, so
 * it can be required without Electron. THE one place the mode -> engine
 * mapping lives (swap an engine here and nowhere else).
 *
 *   en    -> Parakeet when installed
 *   th, th-en -> OpenThai (whisper-server, language fixed to Thai, writes
 *            English as English) when installed, else Qwen3-ASR when installed
 *            (forced to Thai for 'th', left to detect for 'th-en')
 *   anything else, or the engine missing -> Whisper, which is always the fallback
 *
 * With OpenThai installed Qwen is never started.
 */
function pickEngine({ languageMode, installed } = {}) {
  const has = installed || {};
  if (languageMode === 'th' || languageMode === 'th-en') return has.openthai ? 'openthai' : has.qwen ? 'qwen' : 'whisper';
  return has.parakeet ? 'parakeet' : 'whisper';
}

/** The language Qwen is told to decode in, or null to let it detect. */
function qwenLanguage(languageMode) {
  return languageMode === 'th' ? 'Thai' : null;
}

const MODES = ['en', 'th', 'th-en'];
const norm = (m) => (MODES.includes(m) ? m : 'en');

/**
 * The outcome of asking for a language mode. Pure.
 *
 *   -> { mode, engine, download: 'qwen' | null, stopQwen?: true }
 *
 * `download` is set when a Thai mode is wanted and Qwen is not on disk
 * (and no download is already running, per opts.downloading): the engine
 * stays Whisper until it lands. Asking for Thai again after a failed
 * download is the retry. `stopQwen` appears only when leaving every Thai
 * mode for English; moving between 'th' and 'th-en' keeps the same Qwen
 * server. An unknown requested mode changes nothing.
 */
function nextModeState(current, requested, installed, { downloading = false } = {}) {
  const has = installed || {};
  const from = norm(current);
  const mode = MODES.includes(requested) ? requested : from;
  const out = { mode, engine: pickEngine({ languageMode: mode, installed: has }), download: null };
  if (mode !== 'en' && !has.qwen && !has.openthai && !downloading) out.download = 'qwen';
  if (from !== 'en' && mode === 'en') out.stopQwen = true;
  return out;
}

/** The EN / TH chips: flip one. At least one stays on, so the last one on is a no-op. */
function toggleMode(current, which) {
  const m = norm(current);
  let en = m !== 'th';
  let th = m !== 'en';
  if (which === 'en') en = !en;
  else if (which === 'th') th = !th;
  else return m;
  if (!en && !th) return m;
  return en && th ? 'th-en' : en ? 'en' : 'th';
}

/** The HUD badge: EN -> TH -> EN+TH -> EN. */
function cycleMode(current) {
  return { en: 'th', th: 'th-en', 'th-en': 'en' }[current] || 'th';
}

module.exports = { pickEngine, nextModeState, qwenLanguage, toggleMode, cycleMode, MODES };
