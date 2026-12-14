'use strict';

/**
 * The island's pure parts, kept free of the DOM so Node can test them
 * (tools/test-island-logic.js). Loaded by hud.html as a plain script, where it
 * becomes window.IslandLogic.
 */
(function (root) {
  // Thai has no spaces between words, so both counting and cutting go by the
  // segmenter's word boundaries. Cutting anywhere else can strand a vowel or
  // tone mark from the consonant it sits on.
  const segmenter = new Intl.Segmenter('th', { granularity: 'word' });
  const graphemes = new Intl.Segmenter('th', { granularity: 'grapheme' });

  const MODE_LABEL = { en: 'EN', th: 'TH', 'th-en': 'E+T' };

  function tidy(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
  }

  function countWords(text) {
    let n = 0;
    for (const s of segmenter.segment(tidy(text))) if (s.isWordLike) n++;
    return n;
  }

  /** The first words of `text`, at most `maxChars` long plus an ellipsis. */
  function preview(text, maxChars = 34) {
    const s = tidy(text);
    if (s.length <= maxChars) return s;
    let end = 0;
    for (const g of segmenter.segment(s)) {
      const next = g.index + g.segment.length;
      if (next > maxChars) break;
      end = next;
    }
    // One word longer than the whole space: show its start rather than nothing.
    // Cut by grapheme even then, so a tone mark keeps its consonant.
    let g = 0;
    if (end === 0) for (const c of graphemes.segment(s)) { if (c.index + c.segment.length > maxChars - 1) break; g = c.index + c.segment.length; }
    const kept = end > 0 ? s.slice(0, end).trimEnd() : s.slice(0, g);
    return `${kept}…`;
  }

  function doneLine({ text, delivered }) {
    return {
      verb: delivered === 'copied' ? 'Copied' : 'Pasted',
      preview: preview(text),
      words: countWords(text),
    };
  }

  /** Which named window size a state needs (see src/main/hud-geometry.js). */
  function formFor(state) {
    if (state === 'idle') return 'rest';
    if (state === 'done') return 'wide';
    return 'active';
  }

  const api = { MODE_LABEL, countWords, preview, doneLine, formFor };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IslandLogic = api;
})(typeof self !== 'undefined' ? self : this);
