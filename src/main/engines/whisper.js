'use strict';

const whisper = require('../whisper');
const transcriber = require('../transcriber');
const { parseTimestamped } = require('../meeting');

/**
 * The existing whisper.cpp path behind the engine contract:
 *   transcribe({ wavPath, durationSeconds, words }) -> { ok, text, words?, error?, elapsedMs }
 *
 * Plain dictation goes through transcriber (yap fallback, setup hints, noise
 * filtering), unchanged. When word timings are asked for, whisper-cli is
 * called with timestamps and the lines are parsed into [{ startMs, endMs, text }].
 */
function createWhisperEngine(getSettings) {
  return {
    id: 'whisper',

    async transcribe({ wavPath, durationSeconds, words = false }) {
      const base = getSettings() || {};
      // Thai modes (Thai only, Thai + English): Whisper is the stand-in while the Thai model
      // downloads or after it fails. Decoding Thai speech as English comes
      // back as garbage, so the default language becomes Thai (an explicit
      // user choice other than English is kept).
      const settings = (base.languageMode === 'th-en' || base.languageMode === 'th') && (!base.language || base.language === 'en')
        ? { ...base, language: 'th' }
        : base;
      const started = Date.now();
      let res;
      if (words) {
        res = await whisper.transcribe({ wavPath, durationSeconds, settings, timestamps: true, words: true });
        if (res.ok) {
          const parsed = parseTimestamped(res.text);
          res = { ...res, words: parsed, text: parsed.map((w) => w.text).join(' ') };
        }
      } else {
        res = await transcriber.transcribe({ wavPath, durationSeconds, settings });
      }
      return { ...res, elapsedMs: Date.now() - started };
    },

    async close() {},
  };
}

module.exports = { createWhisperEngine };
