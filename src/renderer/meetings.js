'use strict';

/**
 * The Meetings view: the day as a thin strip, the open meeting as zoomable
 * tracks with a lane per voice, then its transcript and a side panel. Data
 * comes from main (src/main/meetings-data.js); the arithmetic is in
 * meetings-logic.js.
 */
(function () {
  const api = window.yapanese;
  const L = window.MeetingsLogic;
  const { renderWords } = window.PageLogic;

  const NO_AUDIO = 'Turn on Keep recordings in Settings to see and play the audio.';
  const MODE = { en: 'EN', th: 'TH', 'th-en': 'E+T' };
  const MANY_VOICES = 6;
  const ZOOM_STEP = 1.5;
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
  // The tracks as last laid out. `drawn` is the span of px that has clips in it.
  const view = { m: null, clips: [], colour: null, ms: 0, w: 0, pps: 0, drawn: [0, 0], head: 0 };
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
    const kept = day.meetings.some((m) => m.file === state.file);
    if (!kept) {
      // The latest meeting first: right after one ends, that is the one you want.
      const latest = day.meetings.reduce((a, m) => (!a || m.startedAt > a.startedAt ? m : a), null);
      state.file = latest ? latest.file : null;
      state.line = 0;
    }
    // The final pass can merge lines, so a kept index may now be past the end.
    const m = selected();
    state.line = m ? Math.max(0, Math.min(state.line, m.lines.length - 1)) : 0;
    render();
    if (!kept) $('mt-body').scrollTop = 0;
  }

  function step(dir) {
    const i = state.days.indexOf(state.date);
    const next = i < 0 ? (dir > 0 ? state.days[0] : null) : state.days[i + dir];
    if (next) load(next);
  }

  function render() {
    renderHead();
    renderStrip();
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
      out += `<i style="height:${Math.round(Math.min(1, peak) * 92)}%"></i>`;
    }
    return out;
  }

  /** The whole day in one row: a block per meeting, a mark per dictation. */
  function renderStrip() {
    const day = state.day;
    const r = L.range(day, Date.now());
    const w = Math.max(100, $('mt-timeline').clientWidth);
    const x = (ms) => L.x(ms, r, w);

    // Hour ticks, thinned until the labels have room.
    const HOUR = 3600000;
    const hours = (r.toMs - r.fromMs) / HOUR;
    let every = 1;
    while ((w / hours) * every < MIN_TICK_GAP) every++;
    let ticks = '';
    for (let t = r.fromMs, n = 0; t <= r.toMs; t += HOUR, n++) {
      if (n % every === 0) ticks += `<span style="left:${x(t).toFixed(1)}px">${hhmm(t)}</span>`;
    }
    $('mt-ticks').innerHTML = ticks;

    $('mt-strip').innerHTML = day.dictations.map((d) => `<i class="mark" style="left:${x(d.startedAt).toFixed(1)}px"></i>`).join('')
      + day.meetings.map((m) => {
        const left = x(m.startedAt);
        const width = Math.max(6, x(L.meetingEnd(m)) - left);
        const name = esc(`${heading(m)}, ${hhmm(m.startedAt)}–${hhmm(L.meetingEnd(m))}`);
        const on = m.file === state.file;
        return `<button type="button" class="band${on ? ' on' : ''}" data-file="${esc(m.file)}" title="${name}" aria-label="${name}" aria-pressed="${on}" style="left:${left.toFixed(1)}px;width:${width.toFixed(1)}px"></button>`;
      }).join('');

    const now = Date.now();
    const nowEl = $('mt-now');
    nowEl.hidden = !(now >= r.fromMs && now <= r.toMs);
    nowEl.style.left = `${x(now).toFixed(1)}px`;
  }

  // ---------------------------------------------------------- tracks
  // Only the open meeting, and only the part in sight plus a screen each side:
  // an hour zoomed right in is 100,000 px wide.

  function renderTracks(m) {
    const same = view.m && view.m.file === m.file;
    const w = $('mt-scroll').clientWidth;
    view.colour = colours(state.day);
    // The tab was left while this loaded: no width to lay out in. Opening it again redraws.
    if (!w) { view.m = same ? m : null; return; }
    view.m = m;
    view.clips = L.clips(m);
    view.ms = L.trackMs(m);
    view.w = w;
    if (!same) view.head = 0;
    const spoke = new Set(m.lines.map((l) => l.speaker));
    view.voices = L.lanes({ meetings: [m] }).map((l) => l.voice).filter((v) => spoke.has(v));
    $('mt-scroll').parentElement.classList.toggle('many', view.voices.length >= MANY_VOICES);
    $('mt-names').innerHTML = view.voices.map((v) => `<div class="lane-label" data-voice="${esc(v)}" title="${esc(v)}"><span class="lane-dot" style="color:${view.colour.get(v)}"></span><span class="lane-name">${esc(v)}</span></div>`).join('');
    $('mt-lanes').innerHTML = view.voices.map((v) => `<div class="lane" data-voice="${esc(v)}"></div>`).join('');
    zoomTo(same ? view.pps : L.openingZoom(view.ms, view.w), 0);
    if (!same) $('mt-scroll').scrollLeft = 0;
    toLine(!same);
  }

  /** Zoom to `pps`, keeping what sits `at` px into view where it is. */
  function zoomTo(pps, at) {
    if (!view.m) return;
    const sc = $('mt-scroll');
    const from = view.pps || pps;
    const headAt = view.head * from - sc.scrollLeft;
    if (at == null) at = headAt >= 0 && headAt <= view.w ? headAt : view.w / 2;
    const left = L.zoomScroll(sc.scrollLeft, at, from, view.pps = L.clampZoom(pps, view.ms, view.w));
    const { min, max } = L.zoomLimits(view.ms, view.w);
    const fit = view.pps <= min;
    $('mt-canvas').style.width = fit ? '100%' : `${Math.round((view.ms / 1000) * view.pps)}px`;
    sc.scrollLeft = left;
    $('mt-zoom-out').disabled = fit;
    $('mt-zoom-fit').disabled = fit;
    $('mt-zoom-in').disabled = view.pps >= max;
    paint();
    placeHead(view.head);
  }

  function paint() {
    const { m, pps, w } = view;
    const left = $('mt-scroll').scrollLeft;
    const a = Math.max(0, left - w);
    const b = left + 2 * w;
    view.drawn = [a, b];

    const step = L.rulerStep(pps);
    let ruler = '';
    for (let s = Math.floor(a / pps / step) * step; s * pps <= b && s * 1000 < view.ms; s += step) ruler += `<span style="left:${(s * pps).toFixed(1)}px">${L.elapsed(s)}</span>`;
    $('mt-ruler').innerHTML = ruler;

    const audioAt = m.startedAt + ((m.audio && m.audio.startMs) || 0);
    const rows = new Map(view.voices.map((v) => [v, '']));
    for (const c of L.inSpan(view.clips, m.startedAt + (a / pps) * 1000, m.startedAt + (b / pps) * 1000)) {
      const env = m.audio && m.audio.sides && m.audio.sides[c.speaker === 'Me' ? 'Me' : 'Them'];
      const width = Math.max(2, ((c.endMs - c.startMs) / 1000) * pps);
      const inner = env && env.length ? bars(env, m.audio.rate, c.startMs - audioAt, c.endMs - audioAt, width) : '';
      rows.set(c.speaker, rows.get(c.speaker) + `<div class="clip${inner ? '' : ' flat'}${c.lineIndex === state.line ? ' sel' : ''}" data-line="${c.lineIndex}" title="${esc(c.text)}" style="left:${(((c.startMs - m.startedAt) / 1000) * pps).toFixed(1)}px;width:${width.toFixed(1)}px;color:${view.colour.get(c.speaker)}">${inner}</div>`);
    }
    document.querySelectorAll('#mt-lanes .lane').forEach((el) => { el.innerHTML = rows.get(el.dataset.voice); });
  }

  function placeHead(sec) {
    view.head = sec;
    $('mt-playhead').style.transform = `translateX(${(sec * view.pps).toFixed(1)}px)`;
  }

  /** Is this moment in sight, with room to see what follows it? */
  function inSight(sec) {
    const at = sec * view.pps - $('mt-scroll').scrollLeft;
    return at >= 0 && at <= view.w - 24;
  }

  function scrollToSec(sec) { $('mt-scroll').scrollLeft = sec * view.pps - view.w * 0.2; }

  /** Put the playhead on the selected line, scrolling to it if asked and needed. */
  function toLine(follow) {
    const m = selected();
    if (!m || m !== view.m || !m.lines.length) return;
    const sec = L.clockMs(m.lines[state.line].clock) / 1000;
    if (follow && !inSight(sec)) scrollToSec(sec);
    paint();
    placeHead(sec);
  }

  function renderMeeting() {
    const m = selected();
    $('mt-empty').hidden = !!m || state.day.meetings.length > 0;
    $('mt-meeting').hidden = !m;
    $('mt-body').hidden = !m;
    $('mt-side').hidden = !m;
    if (!m) { view.m = null; return; }

    $('mt-title').textContent = heading(m);
    const lines = m.lines.length;
    $('mt-meta').textContent = `${hhmm(m.startedAt)}–${hhmm(L.meetingEnd(m))} · ${lines} line${lines === 1 ? '' : 's'}`;
    renderTracks(m);
    const colour = view.colour;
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
    renderStrip();
    renderMeeting();
    $('mt-body').scrollTop = 0;
  }

  /** `follow` scrolls the tracks to the line; playback moves them itself. */
  function selectLine(i, follow = true) {
    const m = selected();
    if (!m || !m.lines.length) return;
    state.line = Math.max(0, Math.min(m.lines.length - 1, i));
    document.querySelectorAll('#mt-lines .mt-line').forEach((n) => n.classList.toggle('on', Number(n.dataset.i) === state.line));
    toLine(follow);
    document.querySelector('#mt-lines .mt-line.on')?.scrollIntoView({ block: 'nearest' });
  }

  /** Select a line; if the audio is running, carry on from there. */
  function goTo(i) {
    const was = !!playing;
    selectLine(i);
    if (was) play();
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
    toLine(true);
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
    const seen = inSight(view.head);   // before a new line moves the playhead
    let i = state.line;
    while (i + 1 < m.lines.length && L.clockMs(m.lines[i + 1].clock) <= at) i++;
    if (i !== state.line) selectLine(i, false);
    // Follow the playhead, unless the tracks were scrolled away from it.
    if (seen && !inSight(at / 1000)) scrollToSec(at / 1000);
    placeHead(Math.min(at, view.ms) / 1000);
  }

  function moveLine(by) { if (selected()) goTo(state.line + by); }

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
  $('mt-strip').addEventListener('click', (e) => {
    const band = e.target.closest('.band');
    if (band) select(band.dataset.file);
  });
  $('mt-lines').addEventListener('click', (e) => {
    const row = e.target.closest('.mt-line');
    if (row) goTo(Number(row.dataset.i));
  });
  $('mt-open').addEventListener('click', () => { const m = selected(); if (m) api.openMeeting(m.file); });

  // Anywhere in the tracks picks a moment: the line running then, or the last before it.
  $('mt-canvas').addEventListener('click', (e) => {
    if (!view.m) return;
    const clip = e.target.closest('.clip');
    const ms = ((e.clientX - $('mt-canvas').getBoundingClientRect().left) / view.pps) * 1000;
    goTo(clip ? Number(clip.dataset.line) : L.lineAt(view.m, ms));
  });
  $('mt-scroll').addEventListener('scroll', () => {
    if (!view.m) return;
    const left = $('mt-scroll').scrollLeft;
    if ((left < view.drawn[0] + view.w / 3 && view.drawn[0] > 0) || left + view.w > view.drawn[1] - view.w / 3) paint();
  });
  $('mt-scroll').addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    zoomTo(view.pps * Math.exp(-e.deltaY * 0.002), e.clientX - $('mt-scroll').getBoundingClientRect().left);
  }, { passive: false });
  $('mt-zoom-out').addEventListener('click', () => zoomTo(view.pps / ZOOM_STEP));
  $('mt-zoom-in').addEventListener('click', () => zoomTo(view.pps * ZOOM_STEP));
  $('mt-zoom-fit').addEventListener('click', () => zoomTo(0));

  // Both are measured in pixels, so a resized window redraws them. A meeting
  // shown whole stays whole.
  let lastW = 0;
  new ResizeObserver(() => {
    const w = $('mt-timeline').clientWidth;
    if (!state.day || !w || w === lastW) return;
    lastW = w;
    renderStrip();
    if (!view.m) return;
    const whole = view.pps <= L.zoomLimits(view.ms, view.w).min;
    const seen = inSight(view.head);
    view.w = Math.max(1, $('mt-scroll').clientWidth);
    zoomTo(whole ? 0 : view.pps, 0);
    if (seen && !inSight(view.head)) scrollToSec(view.head);
  }).observe($('mt-timeline'));

  window.Meetings = { show, select, selectLine, zoomTo, play, stop, state };
})();
