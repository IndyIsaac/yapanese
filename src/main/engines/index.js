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

module.exports = { pickEngine };
