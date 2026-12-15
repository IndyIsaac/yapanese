'use strict';

/**
 * Display logic for the main window, kept free of the DOM so Node can test it
 * (tools/test-page-logic.js). Loaded by index.html as a plain script, where it
 * becomes window.PageLogic.
 */
(function (root) {
  const THAI = /[฀-๿]/;

  /** Thai and non-Thai stretches of `text`, in order. */
  function splitRuns(text) {
    const runs = [];
    for (const ch of String(text || '')) {
      const thai = THAI.test(ch);
      const last = runs[runs.length - 1];
      if (last && last.thai === thai) last.text += ch;
      else runs.push({ thai, text: ch });
    }
    return runs;
  }

  const escape = (s) => s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const WORDCH = /[\p{L}\p{N}]/u;

  /**
   * Flag every index of `text` covered by an occurrence of `needle`. With
   * `whole`, a needle holding Latin letters or digits only counts as a whole
   * word, the same rule the word list replaces by (src/main/wordfixes.js).
   */
  function cover(flags, text, needle, ci, whole = false) {
    if (!needle) return;
    const hay = ci ? text.toLowerCase() : text;
    const n = ci ? needle.toLowerCase() : needle;
    const wordOnly = whole && /[A-Za-z0-9]/.test(needle);
    for (let i = hay.indexOf(n); i !== -1; i = hay.indexOf(n, i + 1)) {
      if (wordOnly && (WORDCH.test(text[i - 1] || '') || WORDCH.test(text[i + n.length] || ''))) continue;
      for (let j = i; j < i + n.length; j++) flags[j] = true;
    }
  }

  /**
   * One transcript as HTML: Thai in <span class="th">, words the word list
   * changed in class "fix", search matches in <mark> (outside the span).
   */
  function renderWords(text, { query = '', fixed = [] } = {}) {
    const s = String(text || '');
    const fix = new Array(s.length).fill(false);
    const hit = new Array(s.length).fill(false);
    for (const f of fixed || []) cover(fix, s, f, false, true);
    cover(hit, s, String(query || '').trim(), true);

    let out = '';
    let i = 0;
    while (i < s.length) {
      const thai = THAI.test(s[i]);
      let j = i + 1;
      while (j < s.length && THAI.test(s[j]) === thai && fix[j] === fix[i] && hit[j] === hit[i]) j++;
      let piece = escape(s.slice(i, j));
      const cls = [thai && 'th', fix[i] && 'fix'].filter(Boolean).join(' ');
      if (cls) piece = `<span class="${cls}">${piece}</span>`;
      if (hit[i]) piece = `<mark>${piece}</mark>`;
      out += piece;
      i = j;
    }
    return out;
  }

  const pad = (n) => String(n).padStart(2, '0');

  /** The local calendar day of an ISO time, as YYYY-MM-DD. */
  function dayKey(iso) {
    const d = new Date(iso);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  /** Entries grouped by local day, newest day and newest entry first. */
  function groupByDay(entries, now = new Date()) {
    const today = dayKey(now.toISOString());
    const y = new Date(now); y.setDate(y.getDate() - 1);
    const yesterday = dayKey(y.toISOString());
    const sorted = (entries || []).slice().sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
    const days = [];
    for (const e of sorted) {
      const key = dayKey(e.startedAt);
      let day = days[days.length - 1];
      if (!day || day.key !== key) {
        const d = new Date(e.startedAt);
        const label = key === today ? 'Today' : key === yesterday ? 'Yesterday'
          : `${d.toLocaleDateString('en-GB', { weekday: 'short' })} ${d.getDate()} ${d.toLocaleDateString('en-GB', { month: 'short' })}`;
        day = { key, label, entries: [] };
        days.push(day);
      }
      day.entries.push(e);
    }
    return days;
  }

  function ordinal(n) {
    const teen = n % 100 >= 11 && n % 100 <= 13;
    return n + (teen ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th'));
  }

  /** The big date on Today: { day: 'Monday', date: '14th' }. */
  function dayHeadline(date) {
    return { day: date.toLocaleDateString('en-GB', { weekday: 'long' }), date: ordinal(date.getDate()) };
  }

  const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter('th', { granularity: 'word' }) : null;

  /** Words said, and how much of the lettering was Thai (0..1). */
  function wordStats(entries) {
    let words = 0;
    let thai = 0;
    let latin = 0;
    for (const e of entries || []) {
      const text = e && e.text;
      if (!text) continue;
      words += (text.match(/[A-Za-z0-9']+/g) || []).length;
      for (const run of splitRuns(text)) {
        if (!run.thai) continue;
        thai += run.text.length;
        if (segmenter) {
          for (const seg of segmenter.segment(run.text)) if (seg.isWordLike) words++;
        } else words++;
      }
      latin += (text.match(/[A-Za-z]/g) || []).length;
    }
    return { words, thaiShare: thai + latin ? thai / (thai + latin) : 0 };
  }

  /** Whether to offer the Thai download: only to someone who has not chosen yet. */
  function shouldOfferThai({ mode, installed, downloading, dismissed, englishReady } = {}) {
    return !!(englishReady && !installed && !downloading && !dismissed && mode === 'en');
  }

  /** Whether the local day has moved on since `lastKey` (a dayKey) was drawn. */
  function isNewDay(lastKey, now = new Date()) {
    return lastKey !== dayKey(now.toISOString());
  }

  /**
   * What the light in the top bar shows. Green has to mean that pressing the
   * shortcut now would work, so it goes red for anything that would stop it,
   * naming the first thing to fix. `hook` is null until the shortcut listener
   * has answered; `mic` is null until the microphones have been listed.
   */
  function statusLight({ ready, hook = null, mic = null, state = 'idle' } = {}) {
    const red = (word, title) => ({ light: 'red', word, title });
    if (!ready) return red('Setup needed', 'Not ready: setup is not finished');
    // The island's waveform says recording; words would only repeat it.
    if (state === 'recording') return { light: 'green', word: '', title: 'Recording' };
    if (state === 'transcribing') return { light: 'green', word: 'Transcribing', title: 'Transcribing' };
    if (mic === false) return red('No microphone', 'Not ready: no microphone, or Windows is blocking access to it');
    if (hook === false) return red('Shortcut off', 'The keyboard shortcut is not working. Use the Record button, or restart Yapanese');
    if (hook === null) return { light: 'off', word: '', title: 'Starting…' };
    return { light: 'green', word: '', title: 'Ready to dictate' };
  }

  const api = { splitRuns, renderWords, dayKey, groupByDay, dayHeadline, wordStats, shouldOfferThai, isNewDay, statusLight };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PageLogic = api;
})(typeof self !== 'undefined' ? self : this);
