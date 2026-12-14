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
 *     dictations: [{ id, startedAt, durationMs, peaks|null }] }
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

  /** The meeting running at `ms`; where two overlap, the later one. */
  function meetingAt(day, ms) {
    let best = null;
    for (const m of day.meetings || []) {
      if (ms >= m.startedAt && ms < meetingEnd(m) && (!best || m.startedAt > best.startedAt)) best = m;
    }
    return best ? best.file : null;
  }

  const api = { clockMs, wordCount, clips, meetingEnd, lanes, range, x, talkShare, meetingAt };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MeetingsLogic = api;
})(typeof self !== 'undefined' ? self : this);
