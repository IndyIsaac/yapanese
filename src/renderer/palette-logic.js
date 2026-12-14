'use strict';

/**
 * The palette's pure parts, kept free of the DOM so Node can test them
 * (tools/test-palette-logic.js). Loaded by palette.html as a plain script,
 * where it becomes window.PaletteLogic; main requires it to read meetings.
 */
(function (root) {
  // The format src/main/meeting.js writes: `[h:mm:ss] Speaker: text`.
  const LINE = /^\[(\d+:\d{2}:\d{2})\] ([^:]+): (.+)$/;
  const REMOVED_HEADING = 'Removed as speaker echo (check if any of these were you):';
  const FILE_DATE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2})(\d{2}) Meeting\.txt$/;

  /** A meeting transcript's spoken lines. Lines the app removed as speaker
   *  echo, and anything that is not a transcript line, are left out. */
  function parseMeeting(text, file) {
    const out = [];
    for (const raw of String(text || '').split(/\r?\n/)) {
      const line = raw.trim();
      if (line === REMOVED_HEADING) break;
      const m = LINE.exec(line);
      if (m) out.push({ kind: 'meeting', file, clock: m[1], speaker: m[2].trim(), text: m[3].trim() });
    }
    return out;
  }

  /** `2026-12-14 1030 Meeting.txt` -> `2026-12-14T10:30`. */
  function meetingDate(file) {
    const m = FILE_DATE.exec(String(file || '').split(/[\\/]/).pop());
    return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}` : null;
  }

  function clockMs(clock) {
    const [h, m, s] = String(clock).split(':').map(Number);
    return ((h * 60 + m) * 60 + s) * 1000;
  }

  function items(corpus) {
    const out = [];
    for (const e of corpus.entries || []) {
      // A finished meeting is also a history entry holding the whole
      // transcript, echo section included. Its lines come from the file.
      if (e.kind === 'meeting') continue;
      if (!e.text || !e.text.trim()) continue;
      out.push({ kind: 'dictation', id: e.id, text: e.text, when: e.startedAt, at: Date.parse(e.startedAt) || 0 });
    }
    for (const m of corpus.meetings || []) {
      const when = meetingDate(m.file);
      const start = when ? Date.parse(when) : 0;
      for (const l of m.lines || []) {
        out.push({ kind: 'meeting', file: m.file, speaker: l.speaker, clock: l.clock, text: l.text, when, at: start + clockMs(l.clock) });
      }
    }
    return out;
  }

  /**
   * Everything that contains every word of the query (any case; Thai matches
   * as a substring, since it has no spaces). The whole query as a phrase
   * ranks first, then newest first. An empty query lists the newest
   * dictations.
   */
  function search(corpus, query, limit = 8) {
    const q = String(query || '').toLowerCase().replace(/\s+/g, ' ').trim();
    const all = items(corpus);
    const strip = ({ at, ...rest }) => rest;
    if (!q) {
      return all.filter((i) => i.kind === 'dictation').sort((a, b) => b.at - a.at).slice(0, limit).map(strip);
    }
    const terms = q.split(' ');
    return all
      .map((i) => ({ i, low: i.text.toLowerCase() }))
      .filter(({ low }) => terms.every((t) => low.includes(t)))
      .map(({ i, low }) => ({ i, phrase: terms.length > 1 && low.includes(q) ? 1 : 0 }))
      .sort((a, b) => b.phrase - a.phrase || b.i.at - a.i.at)
      .slice(0, limit)
      .map(({ i }) => strip(i));
  }

  const segmenter = new Intl.Segmenter('th', { granularity: 'word' });

  /**
   * `text`, starting shortly before the first match when that match would
   * otherwise sit past the two lines a row shows. Cut on a word boundary
   * (Thai included) and marked with an ellipsis.
   */
  function snippet(text, query, lead = 40) {
    const s = String(text || '');
    const low = s.toLowerCase();
    const terms = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
    const hits = terms.map((t) => low.indexOf(t)).filter((i) => i >= 0);
    if (!hits.length) return s;
    const first = Math.min(...hits);
    if (first <= lead) return s;
    let start = first;
    for (const g of segmenter.segment(s)) {
      if (g.index >= first - lead) { start = g.index; break; }
    }
    return `…${s.slice(start).trimStart()}`;
  }

  /** The rows that do something instead of copying, filtered by the query. */
  function actions(query, { meetingOn = false } = {}) {
    const all = [
      { id: 'meeting', label: meetingOn ? 'Stop the meeting' : 'Start a meeting' },
      { id: 'settings', label: 'Open Settings' },
    ];
    // A word start of three letters or more: a short query meant for a
    // dictation ("e", "in") must never surface "Start a meeting".
    const terms = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
    return all.filter((a) => {
      const words = a.label.toLowerCase().split(' ').filter((w) => w !== 'a' && w !== 'the');
      return terms.every((t) => t.length >= 3 && words.some((w) => w.startsWith(t)));
    });
  }

  const api = { parseMeeting, meetingDate, search, actions, snippet, REMOVED_HEADING };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PaletteLogic = api;
})(typeof self !== 'undefined' ? self : this);
