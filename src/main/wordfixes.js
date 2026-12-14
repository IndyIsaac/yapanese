'use strict';

/**
 * Word fixes: the user's own list of "heard = write" pairs (Settings ▸
 * Language), applied to every transcript, dictation and meeting alike, from
 * every engine. For words a model keeps writing the way they sound, like a
 * brand said casually (สังโสม for แสงโสม) or a colleague's name.
 *
 * Tried first and dropped: passing the words to the model as a hint (Whisper's
 * initial prompt). On a real recording OpenThai wrote สังโสม with or without
 * the hint; a fix list is the thing that reliably changes the output.
 *
 * Thai is matched anywhere, since Thai writes no spaces between words. Anything
 * with Latin letters or digits is matched as a whole word, in any case.
 */

const HAS_LATIN = /[A-Za-z0-9]/;

function parseWordFixes(text) {
  return String(text || '').split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && line.includes('='))
    .map((line) => {
      const i = line.indexOf('=');
      return { from: line.slice(0, i).trim(), to: line.slice(i + 1).trim() };
    })
    .filter((f) => f.from);
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function applyWordFixes(text, fixes) {
  if (typeof text !== 'string' || !text || !fixes || !fixes.length) return text;
  let out = text;
  for (const { from, to } of fixes) {
    const re = HAS_LATIN.test(from)
      ? new RegExp(`(?<![\\p{L}\\p{N}])${escape(from)}(?![\\p{L}\\p{N}])`, 'giu')
      : new RegExp(escape(from), 'gu');
    out = out.replace(re, () => to);
  }
  return out.replace(/ {2,}/g, ' ');
}

module.exports = { parseWordFixes, applyWordFixes };
