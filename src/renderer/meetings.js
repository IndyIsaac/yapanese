'use strict';

/**
 * The Meetings view: one day as a timeline with a lane per voice, the
 * selected meeting's transcript under it, and a side panel. Data comes from
 * main (src/main/meetings-data.js); the arithmetic is in meetings-logic.js.
 */
(function () {
  const api = window.yapanese;
  const L = window.MeetingsLogic;
  const { renderWords } = window.PageLogic;

  const NO_AUDIO = 'Turn on Keep recordings in Settings to see and play the audio.';
  const MODE = { en: 'EN', th: 'TH', 'th-en': 'E+T' };
  const LABEL_W = 96;
  const CLIP_H = 18;
  const BAR_STEP = 3;          // a 2 px bar and a 1 px gap
  const MIN_TICK_GAP = 52;     // px between hour labels
  const LOOKAHEAD_S = 20;      // fetch and schedule audio this far ahead
  const SEGMENT_MAX_MS = 60000; // kept segments are under a minute

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const pad = (n) => String(n).padStart(2, '0');
  const dateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const hhmm = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

  const state = { days: [], date: null, day: null, file: null, line: 0 };
  let loading = 0;
  let playing = null;          // { ctx, t0, fromMs, file, queue, timer }

  /** The app titles meetings "Meeting <date> <time>"; the picker already says the date. */
  function heading(m) {
    return /^Meeting \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(m.title) ? `Meeting at ${hhmm(m.startedAt)}` : m.title;
  }

  function emptyDay(date) { return { date, meetings: [], dictations: [] }; }
  function selected() { return state.day ? state.day.meetings.find((m) => m.file === state.file) || null : null; }
  function colours(day) { return new Map(L.lanes(day).map((l) => [l.voice, l.color])); }

  async function show() {
    const days = await api.getMeetingDays().catch(() => []);
    state.days = Array.isArray(days) ? days : [];
    if (!state.date || !state.days.includes(state.date)) state.date = state.days[0] || dateKey(new Date());
    await load(state.date);
  }

  async function load(date) {
    stop();
    const token = ++loading;
    const day = (await api.getMeetingDay(date).catch(() => null)) || emptyDay(date);
    if (token !== loading) return;
    state.date = date;
    state.day = day;
    if (!day.meetings.some((m) => m.file === state.file)) {
      // The latest meeting first: right after one ends, that is the one you want.
      const latest = day.meetings.reduce((a, m) => (!a || m.startedAt > a.startedAt ? m : a), null);
      state.file = latest ? latest.file : null;
      state.line = 0;
    }
    // The final pass can merge lines, so a kept index may now be past the end.
    const m = selected();
    state.line = m ? Math.max(0, Math.min(state.line, m.lines.length - 1)) : 0;
    render();
  }

  function step(dir) {
    const i = state.days.indexOf(state.date);
    const next = i < 0 ? (dir > 0 ? state.days[0] : null) : state.days[i + dir];
    if (next) load(next);
  }

  function render() {
    renderHead();
    renderTimeline();
    renderMeeting();
  }

  function renderHead() {
    const [y, m, d] = state.date.split('-').map(Number);
    $('mt-date').textContent = new Date(y, m - 1, d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    const i = state.days.indexOf(state.date);
    // Days run newest first: "earlier" is further down the list.
    $('mt-prev').disabled = i < 0 ? state.days.length === 0 : i >= state.days.length - 1;
    $('mt-next').disabled = i <= 0;
  }

  /** Bars for one clip: the loudest moment under each 3 px of its width. */
  function bars(envelope, rate, fromMs, toMs, width) {
    const count = Math.max(1, Math.floor(width / BAR_STEP));
    const span = (toMs - fromMs) / count;
    let out = '';
    for (let k = 0; k < count; k++) {
      const a = Math.floor(((fromMs + k * span) / 1000) * rate);
      const b = Math.max(a + 1, Math.ceil(((fromMs + (k + 1) * span) / 1000) * rate));
      let peak = 0;
      for (let i = Math.max(0, a); i < Math.min(envelope.length, b); i++) peak = Math.max(peak, envelope[i]);
      out += `<i style="height:${Math.max(2, Math.round(peak * CLIP_H))}px"></i>`;
    }
    return out;
  }

  function clipHtml({ left, width, colour, inner, attrs, sel }) {
    const cls = `clip${inner ? '' : ' flat'}${sel ? ' sel' : ''}`;
    return `<div class="${cls}" ${attrs} style="left:${left.toFixed(1)}px;width:${width.toFixed(1)}px;color:${colour}">${inner}</div>`;
  }

  function renderTimeline() {
    const day = state.day;
    const lanes = L.lanes(day);
    const colour = colours(day);
    const r = L.range(day, Date.now());
    const trackW = Math.max(100, $('mt-timeline').clientWidth - LABEL_W);
    const x = (ms) => L.x(ms, r, trackW);

    // Hour ticks, thinned until the labels have room.
    const HOUR = 3600000;
    const hours = (r.toMs - r.fromMs) / HOUR;
    let every = 1;
    while ((trackW / hours) * every < MIN_TICK_GAP) every++;
    let ticks = '';
    for (let t = r.fromMs, n = 0; t <= r.toMs; t += HOUR, n++) {
      if (n % every === 0) ticks += `<span style="left:${x(t).toFixed(1)}px">${hhmm(t)}</span>`;
    }
    $('mt-ticks').innerHTML = ticks;

    const byLane = new Map(lanes.map((l) => [l.voice, '']));
    for (const m of day.meetings) {
      for (const c of L.clips(m)) {
        const side = c.speaker === 'Me' ? 'Me' : 'Them';
        const env = m.audio && m.audio.sides && m.audio.sides[side];
        const left = x(c.startMs);
        const width = Math.max(2, x(c.endMs) - left);
        const at = m.startedAt + ((m.audio && m.audio.startMs) || 0);
        const inner = env && env.length ? bars(env, m.audio.rate, c.startMs - at, c.endMs - at, width) : '';
        byLane.set(c.speaker, byLane.get(c.speaker) + clipHtml({
          left, width, colour: colour.get(c.speaker), inner,
          attrs: `data-file="${esc(m.file)}" data-line="${c.lineIndex}"`,
          sel: m.file === state.file && c.lineIndex === state.line,
        }));
      }
    }
    for (const d of day.dictations) {
      const left = x(d.startedAt);
      const width = Math.max(2, x(d.startedAt + (d.durationMs || 0)) - left);
      const inner = d.peaks && d.peaks.length ? bars(d.peaks, 10, 0, d.durationMs || d.peaks.length * 100, width) : '';
      byLane.set('Me', byLane.get('Me') + clipHtml({ left, width, colour: colour.get('Me'), inner, attrs: `data-dict="${esc(d.id)}"` }));
    }

    const bands = day.meetings.map((m) => {
      const left = x(m.startedAt);
      const width = Math.max(4, x(L.meetingEnd(m)) - left);
      return `<div class="band${m.file === state.file ? ' on' : ''}" data-file="${esc(m.file)}" title="${esc(heading(m))}" style="left:${left.toFixed(1)}px;width:${width.toFixed(1)}px"></div>`;
    }).join('');

    $('mt-lanes').innerHTML = `<div class="mt-bands">${bands}</div>` + lanes.map((l) => `
      <div class="lane" data-voice="${esc(l.voice)}">
        <span class="lane-label"><span class="lane-dot" style="color:${l.color}"></span><span class="lane-name">${esc(l.voice)}</span></span>
        <div class="lane-track">${byLane.get(l.voice)}</div>
      </div>`).join('');

    const now = Date.now();
    const nowEl = $('mt-now');
    nowEl.hidden = !(now >= r.fromMs && now <= r.toMs);
    nowEl.style.left = `${(LABEL_W + x(now)).toFixed(1)}px`;
  }

  function renderMeeting() {
    const m = selected();
    $('mt-empty').hidden = !!m || state.day.meetings.length > 0;
    $('mt-meeting').hidden = !m;
    $('mt-side').hidden = !m;
    if (!m) return;

    $('mt-title').textContent = heading(m);
    const lines = m.lines.length;
    $('mt-meta').textContent = `${hhmm(m.startedAt)}–${hhmm(L.meetingEnd(m))} · ${lines} line${lines === 1 ? '' : 's'}`;
    const colour = colours(state.day);
    $('mt-lines').innerHTML = m.lines.map((l, i) => `
      <div class="mt-line${i === state.line ? ' on' : ''}" data-i="${i}">
        <span class="t">${esc(l.clock)}</span>
        <span class="who" style="color:${colour.get(l.speaker)}">${esc(l.speaker)}</span>
        <span class="w">${renderWords(l.text)}</span>
      </div>`).join('');

    $('mt-play').hidden = !m.audio;
    $('mt-share').innerHTML = L.talkShare(m).map((s) => {
      const pct = Math.round(s.share * 100);
      return `<div class="share"><b>${esc(s.voice)}</b><span>${pct}%</span><span class="share-bar"><i style="width:${pct}%;color:${colour.get(s.voice)}"></i></span></div>`;
    }).join('');
    $('mt-mode-block').hidden = !MODE[m.mode];
    $('mt-mode').textContent = MODE[m.mode] || '';
    $('mt-audio').textContent = m.audio ? 'Audio kept' : NO_AUDIO;
  }

  function select(file, line = 0) {
    stop();
    state.file = file;
    state.line = line;
    renderTimeline();
    renderMeeting();
  }

  function selectLine(i) {
    const m = selected();
    if (!m || !m.lines.length) return;
    state.line = Math.max(0, Math.min(m.lines.length - 1, i));
    document.querySelectorAll('#mt-lines .mt-line').forEach((n) => n.classList.toggle('on', Number(n.dataset.i) === state.line));
    document.querySelectorAll('#mt-lanes .clip.sel').forEach((n) => n.classList.remove('sel'));
    document.querySelector(`#mt-lanes .clip[data-file="${CSS.escape(m.file)}"][data-line="${state.line}"]`)?.classList.add('sel');
    document.querySelector('#mt-lines .mt-line.on')?.scrollIntoView({ block: 'nearest' });
  }

  // ---------------------------------------------------------- playback
  // Both sides of the call, mixed, from the selected line on. Segments are
  // fetched a little ahead of the playhead, so a long meeting never loads
  // all at once.

  function setPlaying(on) {
    const v = $('view-meetings');
    if (on) v.dataset.playing = 'true'; else delete v.dataset.playing;
    $('mt-play').dataset.playing = String(on);
    $('mt-play-label').textContent = on ? 'Stop' : 'Play';
  }

  function stop() {
    if (!playing) return;
    clearInterval(playing.timer);
    playing.ctx.close().catch(() => {});
    playing = null;
    setPlaying(false);
  }

  async function play() {
    const m = selected();
    if (!m || !m.audio || !m.lines.length) return;
    stop();
    const fromMs = L.clockMs(m.lines[state.line].clock);
    const run = { ctx: new AudioContext(), fromMs, file: m.file, queue: [], timer: 0, endMs: fromMs, pumping: false };
    playing = run;
    setPlaying(true);
    const segs = await api.getMeetingSegments(m.file).catch(() => []);
    if (playing !== run) return;
    run.queue = (segs || []).filter((s) => s.offsetMs > fromMs - SEGMENT_MAX_MS).sort((a, b) => a.offsetMs - b.offsetMs);
    if (!run.queue.length) { stop(); return; }
    run.t0 = run.ctx.currentTime + 0.1;
    run.timer = setInterval(() => tick(run), 200);
    pump(run);
  }

  function elapsedMs(run) { return run.t0 == null ? 0 : Math.max(0, (run.ctx.currentTime - run.t0) * 1000); }

  async function pump(run) {
    if (run.pumping) return;
    run.pumping = true;
    try {
      while (playing === run && run.queue.length && run.queue[0].offsetMs - run.fromMs < elapsedMs(run) + LOOKAHEAD_S * 1000) {
        const seg = run.queue.shift();
        const bytes = await api.getMeetingSegment(run.file, seg.segFile).catch(() => null);
        if (playing !== run) return;
        const wav = bytes && window.Wav.decodePcm16(bytes);
        if (!wav || !wav.samples.length) continue;
        const buffer = run.ctx.createBuffer(1, wav.samples.length, wav.sampleRate);
        buffer.copyToChannel(wav.samples, 0);
        const rel = (seg.offsetMs - run.fromMs) / 1000;
        if (rel + buffer.duration <= 0) continue;
        const src = run.ctx.createBufferSource();
        src.buffer = buffer;
        src.connect(run.ctx.destination);
        if (rel >= 0) src.start(run.t0 + rel); else src.start(run.t0, -rel);
        run.endMs = Math.max(run.endMs, seg.offsetMs + buffer.duration * 1000);
      }
    } finally {
      run.pumping = false;
    }
  }

  /** Keeps the audio fed, the playing line selected, and stops at the end. */
  function tick(run) {
    if (playing !== run) return;
    const at = run.fromMs + elapsedMs(run);
    if (!run.queue.length && !run.pumping && at >= run.endMs) { stop(); return; }
    pump(run);
    const m = selected();
    if (!m || m.file !== run.file) return;
    let i = state.line;
    while (i + 1 < m.lines.length && L.clockMs(m.lines[i + 1].clock) <= at) i++;
    if (i !== state.line) selectLine(i);
  }

  function moveLine(by) {
    const m = selected();
    if (!m) return;
    const was = !!playing;
    selectLine(state.line + by);
    if (was) play();
  }

  document.addEventListener('keydown', (e) => {
    if (!$('view-meetings').classList.contains('on') || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.target.closest && e.target.closest('input, textarea, select')) return;
    if (e.key === ' ' || e.code === 'Space') {
      e.preventDefault();
      // A clicked button keeps focus, and Space on its way up would click it
      // again; let go of it so Space means play here.
      if (document.activeElement && document.activeElement.tagName === 'BUTTON') document.activeElement.blur();
      if (playing) stop(); else play();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault(); moveLine(1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault(); moveLine(-1);
    }
  });
  $('mt-play').addEventListener('click', () => { if (playing) stop(); else play(); });
  // Closed to the tray: nothing on screen could stop it.
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });

  $('mt-prev').addEventListener('click', () => step(1));
  $('mt-next').addEventListener('click', () => step(-1));
  $('mt-lanes').addEventListener('click', (e) => {
    const band = e.target.closest('.band');
    if (band) select(band.dataset.file);
  });
  $('mt-lines').addEventListener('click', (e) => {
    const row = e.target.closest('.mt-line');
    if (row) selectLine(Number(row.dataset.i));
  });
  $('mt-open').addEventListener('click', () => { const m = selected(); if (m) api.openMeeting(m.file); });

  // The timeline is measured in pixels, so a resized window redraws it.
  let lastW = 0;
  new ResizeObserver(() => {
    const w = $('mt-timeline').clientWidth;
    if (state.day && w && w !== lastW) { lastW = w; renderTimeline(); }
  }).observe($('mt-timeline'));

  window.Meetings = { show, select, selectLine, play, stop, state };
})();
