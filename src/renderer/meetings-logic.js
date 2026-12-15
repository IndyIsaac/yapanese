'use strict';

/**
 * The Meetings view's pure parts, kept free of the DOM so Node can test them
 * (tools/test-meetings-logic.js). Loaded by index.html as a plain script,
 * where it becomes window.MeetingsLogic.
 *
 * A day, as main sends it (src/main/meetings-data.js):
 *   { date: 'YYYY-MM-DD',
 *     meetings: [{ file, title, startedAt, durationMs|null, mode|null,
 *                  lines: [{ clock, speaker, text }], audio|null }],
 *     dictations: [{ id, startedAt, durationMs }] }
 * Times are milliseconds since the epoch.
 */
(function (root) {
  const HOUR = 3600000;
  const WORD_MS = 450;
  const LINE_PAD_MS = 600;
  const VOICE_COLOURS = 5;   // --voice-2 .. --voice-6, then round again
  const words = new Intl.Segmenter('th', { granularity: 'word' });

  function clockMs(clock) {
    const [h, m, s] = String(clock).split(':').map(Number);
    return ((h * 60 + m) * 60 + s) * 1000;
  }

  function wordCount(text) {
    let n = 0;
    for (const w of words.segment(String(text || ''))) if (w.isWordLike) n++;
    return n;
  }

  /**
   * When each line runs. Files keep only start times, so a line ends at the
   * next line, at an estimate from its length, or at the meeting's end,
   * whichever comes first.
   */
  function clips(meeting) {
    const cap = meeting.durationMs != null ? meeting.startedAt + meeting.durationMs : Infinity;
    const starts = meeting.lines.map((l) => meeting.startedAt + clockMs(l.clock));
    return meeting.lines.map((l, i) => {
      const startMs = starts[i];
      const next = i + 1 < starts.length ? starts[i + 1] : Infinity;
      const guess = startMs + wordCount(l.text) * WORD_MS + LINE_PAD_MS;
      return { meeting: meeting.file, speaker: l.speaker, startMs, endMs: Math.max(startMs, Math.min(next, guess, cap)), text: l.text, lineIndex: i };
    });
  }

  /** The meeting's real end when history knows it, else its last line's. */
  function meetingEnd(meeting) {
    if (meeting.durationMs != null) return meeting.startedAt + meeting.durationMs;
    const c = clips(meeting);
    return c.length ? c[c.length - 1].endMs : meeting.startedAt;
  }

  /** Me first, then every other voice in the order it first spoke that day. */
  function lanes(day) {
    const out = [{ voice: 'Me', color: 'var(--ink)' }];
    const seen = new Set(['Me']);
    for (const m of day.meetings || []) {
      for (const l of m.lines) {
        if (seen.has(l.speaker)) continue;
        seen.add(l.speaker);
        out.push({ voice: l.speaker, color: `var(--voice-${2 + ((out.length - 1) % VOICE_COLOURS)})` });
      }
    }
    return out;
  }

  function dayStart(date) {
    const [y, m, d] = date.split('-').map(Number);
    return new Date(y, m - 1, d).getTime();
  }

  /**
   * The span the timeline covers: from 08:00, or earlier to the hour if
   * something started earlier, to the end of the day's activity rounded up to
   * the hour, never before 18:00. Today runs to now once now is past that.
   */
  function range(day, now) {
    const base = dayStart(day.date);
    let first = Infinity;
    let last = -Infinity;
    for (const m of day.meetings || []) { first = Math.min(first, m.startedAt); last = Math.max(last, meetingEnd(m)); }
    for (const d of day.dictations || []) { first = Math.min(first, d.startedAt); last = Math.max(last, d.startedAt + (d.durationMs || 0)); }
    const fromMs = Math.min(base + 8 * HOUR, Number.isFinite(first) ? base + Math.floor((first - base) / HOUR) * HOUR : Infinity);
    const evening = base + 18 * HOUR;
    const today = now >= base && now < base + 24 * HOUR;
    const toMs = today
      ? Math.max(evening, now)
      : Math.max(evening, Number.isFinite(last) ? base + Math.ceil((last - base) / HOUR) * HOUR : evening);
    return { fromMs, toMs };
  }

  function x(ms, r, width) {
    return ((ms - r.fromMs) / (r.toMs - r.fromMs)) * width;
  }

  /** Who talked how much, by the time their lines ran. */
  function talkShare(meeting) {
    const by = new Map();
    for (const c of clips(meeting)) by.set(c.speaker, (by.get(c.speaker) || 0) + (c.endMs - c.startMs));
    const total = [...by.values()].reduce((a, b) => a + b, 0) || 1;
    return [...by].map(([voice, ms]) => ({ voice, ms, share: ms / total })).sort((a, b) => b.ms - a.ms);
  }

  // ---- one meeting, zoomed. `pps` is pixels per second, `w` the width in sight.

  const MAX_PPS = 30;        // a 3 px bar is then one loudness sample (10 a second)
  const OPENING_S = 120;
  const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
  const LABEL_PX = 64;

  /** How long the tracks run: the meeting's length, but never short of its last line. */
  function trackMs(meeting) {
    const c = clips(meeting);
    const last = c.length ? c[c.length - 1].endMs : meeting.startedAt;
    return Math.max(1000, Math.max(meetingEnd(meeting), last) - meeting.startedAt);
  }

  /** Out to the whole meeting, in to where there is nothing more to see. */
  function zoomLimits(ms, w) {
    const min = w / (Math.max(1000, ms) / 1000);
    return { min, max: Math.max(min, MAX_PPS) };
  }

  function clampZoom(pps, ms, w) {
    const { min, max } = zoomLimits(ms, w);
    return Math.max(min, Math.min(max, pps));
  }

  /** Two minutes in sight: fitting an hour would leave every line a sliver. */
  function openingZoom(ms, w) { return clampZoom(w / OPENING_S, ms, w); }

  /** Where to scroll so what sits `at` px into view stays there through a zoom. */
  function zoomScroll(scrollLeft, at, from, to) {
    return Math.max(0, ((scrollLeft + at) * to) / from - at);
  }

  /** Seconds between ruler labels: the smallest round step with room for one. */
  function rulerStep(pps) {
    return STEPS.find((s) => s * pps >= LABEL_PX) || STEPS[STEPS.length - 1];
  }

  function elapsed(sec) {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = String(Math.floor(sec % 60)).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
  }

  function inSpan(list, fromMs, toMs) {
    return list.filter((c) => c.endMs >= fromMs && c.startMs <= toMs);
  }

  /** The line running `ms` into the meeting, else the last one before it. */
  function lineAt(meeting, ms) {
    let at = 0;
    meeting.lines.forEach((l, i) => { if (clockMs(l.clock) <= ms) at = i; });
    return at;
  }

  const api = { clockMs, wordCount, clips, meetingEnd, lanes, range, x, talkShare, trackMs, zoomLimits, clampZoom, openingZoom, zoomScroll, rulerStep, elapsed, inSpan, lineAt };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MeetingsLogic = api;
})(typeof self !== 'undefined' ? self : this);
