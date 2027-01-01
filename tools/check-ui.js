'use strict';

// Checks the main window can only answer in a real renderer: computed styles
// and layout, from the same fixture data as tools/shoot-ui.js.
//   npx electron tools/check-ui.js
// Exits 1 if any check fails.

const { app, BrowserWindow, nativeTheme, ipcMain } = require('electron');
const path = require('node:path');

const fixture = require('./ui-stub/fixture.js');
// One English fix and one long row that sits near the 6-line clamp.
fixture.entries = fixture.entries.concat([
  { id: 'c1', startedAt: new Date().toISOString(), durationMs: 2000, delivered: 'pasted',
    text: 'Ask Sarah about the deck.', fixed: ['Sarah'] },
]);

ipcMain.on('stub:fixture', (e) => { e.returnValue = JSON.stringify(fixture); });
app.on('window-all-closed', () => {});

let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(ok ? 'ok  ' : 'FAIL', name, ok ? '' : detail);
};

async function open(w, h, theme) {
  nativeTheme.themeSource = theme;
  const win = new BrowserWindow({
    width: w, height: h, show: false, useContentSize: true,
    webPreferences: { preload: path.join(__dirname, 'ui-stub', 'preload.js'), contextIsolation: true },
  });
  await win.loadFile(path.join(__dirname, '..', 'src', 'renderer', 'index.html'));
  await new Promise((r) => setTimeout(r, 600));
  return win;
}
const js = (win, code) => win.webContents.executeJavaScript(code);

async function openPalette(emptyCorpus) {
  process.env.PALETTE_EMPTY = emptyCorpus ? '1' : '0';
  const win = new BrowserWindow({
    width: 640, height: 420, show: false, frame: false,
    webPreferences: { preload: path.join(__dirname, 'ui-stub', 'palette-preload.js'), contextIsolation: true },
  });
  await win.loadFile(path.join(__dirname, '..', 'src', 'renderer', 'palette.html'));
  await new Promise((r) => setTimeout(r, 400));
  return win;
}

async function openHud(theme) {
  nativeTheme.themeSource = theme;
  const win = new BrowserWindow({
    width: 300, height: 60, show: false, transparent: true, frame: false,
    webPreferences: { preload: path.join(__dirname, 'ui-stub', 'hud-preload.js'), contextIsolation: true },
  });
  await win.loadFile(path.join(__dirname, '..', 'src', 'renderer', 'hud.html'));
  // A hidden window renders no frames, so transitions never finish; the probes
  // check end states, not the animation.
  await win.webContents.insertCSS('*, *::before, *::after { transition: none !important; }');
  await new Promise((r) => setTimeout(r, 400));
  return win;
}

async function run() {
  const dark = await open(940, 660, 'dark');
  const scheme = await js(dark, 'getComputedStyle(document.documentElement).colorScheme');
  check('the page declares light and dark, so native popups follow the theme', /dark/.test(scheme), `colorScheme=${scheme}`);

  const fix = await js(dark, `(() => {
    const f = [...document.querySelectorAll('#today-rows .fix')].find((n) => n.textContent === 'Sarah');
    const ink = getComputedStyle(document.documentElement).getPropertyValue('--ink').trim();
    const probe = document.createElement('span'); probe.style.color = ink; document.body.append(probe);
    const inkRgb = getComputedStyle(probe).color; probe.remove();
    return f ? { line: getComputedStyle(f).textDecorationColor, ink: inkRgb } : null;
  })()`);
  check('an English word-list fix is underlined in ink, not Thai red', fix && fix.line === fix.ink, JSON.stringify(fix));

  const markBg = await js(dark, `(() => {
    showView('all'); const i = document.getElementById('search'); i.value = 'deck'; i.dispatchEvent(new Event('input'));
    const m = document.querySelector('#entries mark'); return m ? getComputedStyle(m).backgroundColor : null;
  })()`);
  const thaiTint = await js(dark, `(() => { const p = document.createElement('mark'); p.style.background = 'color-mix(in srgb, var(--thai) 20%, transparent)'; document.body.append(p); const c = getComputedStyle(p).backgroundColor; p.remove(); return c; })()`);
  check('an English search match is not tinted Thai red', markBg && markBg !== thaiTint, `mark=${markBg} thaiTint=${thaiTint}`);

  const clamp = await js(dark, `document.fonts.ready.then(() => new Promise((r) => setTimeout(r, 100))).then(() => {
    showView('today');
    const x = document.querySelector('#today-rows .entry[data-id="e4"] .x');
    const more = x.parentElement.querySelector('.more');
    return { cut: x.scrollHeight > x.clientHeight + 2, shown: !more.hidden };
  })`);
  check('a clamped row offers "Show all" once fonts have loaded', clamp.cut ? clamp.shown : true, JSON.stringify(clamp));
  dark.destroy();

  const narrow = await open(720, 480, 'light');
  const order = await js(narrow, `(() => {
    const rec = document.getElementById('record-btn').getBoundingClientRect().top;
    const row = document.querySelector('#today-rows .entry').getBoundingClientRect().top;
    return { rec, row };
  })()`);
  check('at the minimum width Record sits above the day, not below it', order.rec < order.row, JSON.stringify(order));

  const focusCost = await js(narrow, `(() => {
    const before = document.getElementById('today-rows').firstElementChild;
    window.dispatchEvent(new Event('focus'));
    return document.getElementById('today-rows').firstElementChild === before;
  })()`);
  check('focusing the window on the same day does not redraw the lists', focusCost, 'rows were rebuilt');
  narrow.destroy();

  for (const theme of ['light', 'dark']) {
    const hud = await openHud(theme);
    const idle = await js(hud, `(() => {
      const p = document.getElementById('pill'), lamp = p.querySelector('.lamp'), lang = document.getElementById('lang');
      return { bg: getComputedStyle(p).backgroundColor, lamp: getComputedStyle(lamp).backgroundColor,
               label: lang.textContent, labelColor: getComputedStyle(lang).color };
    })()`);
    check(`island (${theme}): a black capsule in either theme`, /^rgba?\(11, 13, 16/.test(idle.bg), idle.bg);
    if (theme === 'dark') {
      check('island: the idle dot is grey', idle.lamp === 'rgb(139, 153, 150)', idle.lamp);
      check('island: the mixed-mode label reads E+T in Thai red', idle.label === 'E+T' && idle.labelColor === 'rgb(255, 106, 77)', JSON.stringify(idle));

      const text = 'ส่ง deck ก่อนเที่ยงนะ';
      const done = await js(hud, `(() => {
        __stub.emit('state', { state: 'idle', delivered: 'pasted', text: ${JSON.stringify(text)} });
        const m = document.getElementById('msg');
        return { forms: __stub.forms(), th: !!m.querySelector('span.th'), text: m.textContent,
                 want: IslandLogic.countWords(${JSON.stringify(text)}) };
      })()`);
      check('island: done asks for the wide form', done.forms[done.forms.length - 1] === 'wide', JSON.stringify(done.forms));
      check('island: done shows a tick, the words with Thai marked, and the word count',
        done.th && done.text.includes('✓') && done.text.includes(`${done.want} words`), JSON.stringify(done));

      const held = await js(hud, `(() => {
        setState('recording');
        return new Promise((r) => setTimeout(r, 300)).then(() => {
        const lamp = getComputedStyle(document.querySelector('#pill .lamp')).backgroundColor;
        const bar = getComputedStyle(document.querySelector('#meter i')).backgroundColor;
        return { lamp, bar };
      }); })()`);
      check('island: the held dot is white, never Thai red', held.lamp === 'rgb(255, 255, 255)', held.lamp);
      check('island: the level bars are not red', !/255, 106, 77|232, 66, 47/.test(held.bar), held.bar);

      const writing = await js(hud, `(() => { setState('transcribing'); return document.getElementById('msg').textContent; })()`);
      check('island: processing reads "writing…"', writing === 'writing…', writing);

      // The same red as the top bar's warning light; the words stay white,
      // because red words on the island are Thai.
      const error = await js(hud, `(() => {
        __stub.emit('state', { state: 'idle', error: 'No speech heard' });
        return new Promise((r) => setTimeout(r, 300)).then(() => {
          const m = document.getElementById('msg');
          return { text: m.textContent, lamp: getComputedStyle(document.querySelector('#pill .lamp')).backgroundColor, words: getComputedStyle(m).color };
        });
      })()`);
      check('island: an error is a red dot', error.text === 'No speech heard' && error.lamp === 'rgb(255, 69, 58)', JSON.stringify(error));
      check('island: the error words are white', error.text === 'No speech heard' && error.words === 'rgb(255, 255, 255)', JSON.stringify(error));

      const unready = await js(hud, `(() => {
        setState('idle'); __stub.emit('readiness', { ready: false });
        return new Promise((r) => setTimeout(r, 300)).then(() => getComputedStyle(document.querySelector('#pill .lamp')).backgroundColor);
      })()`);
      check('island: unfinished setup turns the dot red', unready === 'rgb(255, 69, 58)', unready);
    }
    hud.destroy();
  }

  // ---- The update bar: one press, then it says what is happening.
  const up = await open(940, 660, 'light');
  const bar = (status) => js(up, `(() => { renderUpdate(${JSON.stringify(status)}); const a = document.getElementById('update-action');
    return { hidden: document.getElementById('update-bar').hidden, title: document.getElementById('update-title').textContent, note: document.getElementById('update-note').textContent,
             action: a.textContent, disabled: a.disabled, dismiss: !document.getElementById('update-dismiss').hidden, setting: (renderUpdateSetting(${JSON.stringify(status)}), document.getElementById('update-state').textContent) }; })()`);
  const soon = await bar({ state: 'ready', version: '9.9.9', soon: true });
  check('update: after pressing Update it says it is restarting, with nothing left to press',
    soon.title === 'Updating to version 9.9.9' && /comes back by itself/.test(soon.note) && soon.disabled && !soon.dismiss && /Restarting/.test(soon.setting), JSON.stringify(soon));
  const later = await bar({ state: 'ready', version: '9.9.9' });
  check('update: one downloaded in the background still offers Restart now', later.action === 'Restart now' && !later.disabled && later.dismiss, JSON.stringify(later));
  up.destroy();

  // ---- Meetings view, against the stub's two sample days.
  const [mtSync, mtCall] = Object.values(fixture.meetingDays).sort((a, b) => b.date.localeCompare(a.date))[0].meetings.map((m) => m.file);
  const mt = await open(940, 660, 'light');
  const settle = () => new Promise((r) => setTimeout(r, 200));
  const tab = await js(mt, `(() => {
    const names = [...document.querySelectorAll('.nav button')].map((b) => b.dataset.view);
    const b = document.querySelector('.nav button[data-view="meetings"]');
    if (b) b.click();
    return { names, on: !!document.querySelector('#view-meetings.on') };
  })()`);
  check('meetings: the tab sits between All and Settings and opens the view',
    tab.on && tab.names.indexOf('meetings') === tab.names.indexOf('all') + 1 && tab.names.indexOf('settings') === tab.names.indexOf('meetings') + 1, JSON.stringify(tab));
  await settle();
  const lanes = () => js(mt, `[...document.querySelectorAll('#mt-lanes .lane')].map((l) => l.dataset.voice)`);
  const callLanes = await lanes();
  const flat = await js(mt, `(() => { const c = document.querySelector('#mt-lanes .clip'); return { flat: c.classList.contains('flat'), bars: c.querySelectorAll('i').length }; })()`);
  await js(mt, `document.querySelector('.band[data-file="${mtSync}"]').click()`);
  const syncLanes = await lanes();
  check('meetings: the tracks hold only the open meeting, Me first, then in order of first speaking',
    JSON.stringify([callLanes, syncLanes]) === JSON.stringify([['Me', 'Speaker 2', 'Speaker 4'], ['Me', 'Speaker 2', 'Speaker 3']]), JSON.stringify([callLanes, syncLanes]));
  const barred = await js(mt, `(() => { const c = document.querySelector('#mt-lanes .clip'); return { flat: c.classList.contains('flat'), bars: c.querySelectorAll('i').length }; })()`);
  check('meetings: a clip with kept audio draws bars, one without is a flat bar', barred.bars > 3 && !barred.flat && flat.flat && flat.bars === 0, JSON.stringify({ barred, flat }));
  await js(mt, `document.querySelector('.band[data-file="${mtCall}"]').click()`);
  const meColour = await js(mt, `(() => {
    const rgb = (v) => { const p = document.createElement('span'); p.style.color = v; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; };
    const clip = document.querySelector('.lane[data-voice="Me"] .clip');
    const dot = document.querySelector('.lane-label[data-voice="Me"] .lane-dot');
    return { clip: clip && getComputedStyle(clip).color, dot: dot && getComputedStyle(dot).backgroundColor, ink: rgb('var(--ink)'), thai: rgb('var(--thai)') };
  })()`);
  check('meetings: the Me lane is ink, never the Thai red', meColour.clip === meColour.ink && meColour.dot === meColour.ink && meColour.clip !== meColour.thai, JSON.stringify(meColour));
  const voices = await js(mt, `(() => {
    const rgb = (v) => { const p = document.createElement('span'); p.style.color = v; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; };
    return { lanes: [...document.querySelectorAll('#mt-names .lane-dot')].map((d) => getComputedStyle(d).backgroundColor), thai: rgb('var(--thai)') };
  })()`);
  check('meetings: every voice has its own colour and none is red', new Set(voices.lanes).size === voices.lanes.length && !voices.lanes.includes(voices.thai), JSON.stringify(voices));
  const picked = await js(mt, `(() => {
    const first = document.getElementById('mt-title').textContent;
    const firstNote = document.getElementById('mt-audio').textContent.trim();
    const playHidden = document.getElementById('mt-play').hidden;
    document.querySelector('.band[data-file="${mtSync}"]').click();
    return { first, firstNote, playHidden, then: document.getElementById('mt-title').textContent,
             note: document.getElementById('mt-audio').textContent.trim(), play: document.getElementById('mt-play').hidden,
             sel: document.querySelector('.band.on')?.dataset.file, rows: document.querySelectorAll('#mt-lines .mt-line').length };
  })()`);
  check('meetings: the latest meeting is selected first', picked.first === 'Meeting at 14:30', JSON.stringify(picked));
  check('meetings: without kept audio the note is verbatim and there is no play button',
    picked.firstNote === 'Turn on Keep recordings in Settings to see and play the audio.' && picked.playHidden, JSON.stringify(picked));
  check('meetings: clicking a meeting band selects it and shows its transcript',
    picked.then === 'Meeting at 10:00' && picked.sel === mtSync && picked.rows === 24 && picked.note === 'Audio kept' && !picked.play, JSON.stringify(picked));
  const thaiLine = await js(mt, `!!document.querySelector('#mt-lines .mt-line .th')`);
  check('meetings: Thai in the transcript is marked', thaiLine);
  // ---- Zoom, with the kept-audio meeting open.
  const track = () => js(mt, `(() => { const s = document.getElementById('mt-scroll'), c = document.querySelector('#mt-lanes .clip[data-line="0"]');
    return { view: s.clientWidth, all: s.scrollWidth, left: Math.round(s.scrollLeft), bar: s.offsetHeight - s.clientHeight, clip: c ? Math.round(c.getBoundingClientRect().width) : 0,
             out: document.getElementById('mt-zoom-out').disabled, in: document.getElementById('mt-zoom-in').disabled, fit: document.getElementById('mt-zoom-fit').disabled }; })()`);
  const opened = await track();
  check('zoom: a meeting opens at a readable size, with more to scroll to', opened.clip >= 15 && opened.all > opened.view * 1.5 && !opened.out && !opened.in, JSON.stringify(opened));
  check('zoom: the scrollbar is the slim one the app draws, not the browser default', opened.bar === 12, JSON.stringify(opened));
  await js(mt, "document.getElementById('mt-zoom-in').click()");
  const zoomed = await track();
  check('zoom: + makes clips wider', zoomed.clip > opened.clip * 1.3, JSON.stringify({ opened, zoomed }));
  await js(mt, "document.getElementById('mt-zoom-fit').click()");
  const fitted = await track();
  check('zoom: Fit shows the whole meeting, with no scrollbar and nothing further out', fitted.all === fitted.view && fitted.bar === 0 && fitted.out && fitted.fit && !fitted.in, JSON.stringify(fitted));
  const wheel = await js(mt, `(() => {
    const s = document.getElementById('mt-scroll'), box = s.getBoundingClientRect(), at = 300;
    const under = () => (s.scrollLeft + at) / s.scrollWidth;
    const roll = (ctrlKey) => { const e = new WheelEvent('wheel', { deltaY: -100, ctrlKey, clientX: box.left + at, clientY: box.top + 30, bubbles: true, cancelable: true }); s.dispatchEvent(e); return e.defaultPrevented; };
    const w0 = s.scrollWidth, plain = roll(false), w1 = s.scrollWidth, u0 = under();
    let ctrl; for (let i = 0; i < 4; i++) ctrl = roll(true);
    return { plain, ctrl, same: w0 === w1, grew: s.scrollWidth / w1, drift: Math.abs(under() - u0) };
  })()`);
  check('zoom: Ctrl + scroll zooms around the pointer, a plain scroll is left alone', !wheel.plain && wheel.ctrl && wheel.same && wheel.grew > 1.5 && wheel.drift < 0.005, JSON.stringify(wheel));

  // ---- Picking a moment.
  const line = () => js(mt, `(() => {
    const on = document.querySelector('#mt-lines .mt-line.on'), r = on.getBoundingClientRect(), b = document.querySelector('.mt-body').getBoundingClientRect();
    const s = document.getElementById('mt-scroll').getBoundingClientRect(), p = document.getElementById('mt-playhead').getBoundingClientRect();
    return { line: Number(on.dataset.i), rowSeen: r.top >= b.top - 1 && r.bottom <= b.bottom + 1, headSeen: p.left >= s.left - 1 && p.left <= s.right,
             page: document.querySelector('.meetings').scrollTop, sel: document.querySelector('#mt-lanes .clip.sel')?.dataset.line }; })()`);
  await js(mt, "document.getElementById('mt-zoom-fit').click(); document.querySelector('#mt-lanes .clip[data-line=\"20\"]').click()");
  const clicked = await line();
  check('tracks: clicking a clip selects its line, and the timeline stays in sight', clicked.line === 20 && clicked.sel === '20' && clicked.rowSeen && clicked.page === 0, JSON.stringify(clicked));
  const gap = await js(mt, `(() => {
    const c = document.getElementById('mt-canvas').getBoundingClientRect(), a = document.querySelector('#mt-lanes .clip[data-line="5"]').getBoundingClientRect();
    document.getElementById('mt-canvas').dispatchEvent(new MouseEvent('click', { clientX: a.right + 6, clientY: c.top + 5, bubbles: true }));
    return Number(document.querySelector('#mt-lines .mt-line.on').dataset.i); })()`);
  check('tracks: clicking a quiet stretch selects the line before it', gap === 5, String(gap));
  await js(mt, "Meetings.zoomTo(12); Meetings.selectLine(0); Meetings.selectLine(23)");
  const end = await line();
  check('tracks: selecting a line out of sight brings it into view', end.line === 23 && end.headSeen && end.sel === '23', JSON.stringify(end));

  // A dictation landing refreshes the page; it must not move what you are looking at.
  const refreshed = await js(mt, `(async () => { const s = document.getElementById('mt-scroll'); s.scrollLeft = 200; const was = [s.scrollLeft, s.scrollWidth];
    await Meetings.show(); return { was, now: [s.scrollLeft, s.scrollWidth] }; })()`);
  check('tracks: a refresh keeps the zoom and the place', JSON.stringify(refreshed.was) === JSON.stringify(refreshed.now), JSON.stringify(refreshed));

  // An hour-long call must not put every bar of every line on the page.
  const hour = await js(mt, `(() => {
    const d = Meetings.state.day, t0 = d.meetings[0].startedAt;
    const lines = Array.from({ length: 700 }, (_, i) => ({ clock: '0:' + String(Math.floor(i * 5 / 60)).padStart(2, '0') + ':' + String(i * 5 % 60).padStart(2, '0'), speaker: i % 2 ? 'Me' : 'Speaker 2', text: 'one two three four five six' }));
    const n = 36000, side = new Array(n).fill(0.5);
    d.meetings.push({ file: 'hour', title: 'Hour', startedAt: t0, durationMs: 3600000, mode: null, lines, audio: { rate: 10, startMs: 0, sides: { Me: side, Them: side } } });
    Meetings.select('hour'); Meetings.zoomTo(30);
    const t = performance.now(); Meetings.selectLine(650); const took = performance.now() - t;
    const out = { took: Math.round(took), clips: document.querySelectorAll('#mt-lanes .clip').length, sel: document.querySelector('#mt-lanes .clip.sel')?.dataset.line };
    d.meetings.pop(); Meetings.select("${mtSync}"); return out; })()`);
  check('tracks: a long call draws only what is in sight', hour.clips > 0 && hour.clips < 60 && hour.sel === '650', JSON.stringify(hour));

  // Seven voices at the default size: the transcript still has room, under one scrollbar.
  const crowd = await js(mt, `(() => {
    const d = Meetings.state.day;
    const lines = Array.from({ length: 60 }, (_, i) => ({ clock: '0:0' + Math.floor(i / 12) + ':' + String(i * 5 % 60).padStart(2, '0'), speaker: i % 7 ? 'Speaker ' + (i % 7 + 1) : 'Me', text: 'one two three' }));
    d.meetings.push({ file: 'crowd', title: 'Crowd', startedAt: d.meetings[0].startedAt, durationMs: 300000, mode: null, lines, audio: null });
    Meetings.select('crowd');
    const page = document.querySelector('.meetings'), body = document.getElementById('mt-body');
    const out = { lanes: document.querySelectorAll('#mt-lanes .lane').length, over: page.scrollHeight - page.clientHeight, body: body.clientHeight };
    d.meetings.pop(); Meetings.select("${mtSync}"); return out; })()`);
  check('meetings: seven voices at the default size still fit, under one scrollbar', crowd.lanes === 7 && crowd.over <= 0 && crowd.body >= 150, JSON.stringify(crowd));

  const strip = await js(mt, `({ bands: document.querySelectorAll('#mt-strip .band').length, marks: document.querySelectorAll('#mt-strip .mark').length,
    on: [...document.querySelectorAll('#mt-strip .band.on')].map((b) => b.dataset.file), h: document.getElementById('mt-timeline').offsetHeight })`);
  check('day strip: a block per meeting, a mark per dictation, the open one framed, and thin', strip.bands === 2 && strip.marks === 3 && strip.on.length === 1 && strip.on[0] === mtSync && strip.h <= 48, JSON.stringify(strip));

  const days = await js(mt, `(() => {
    const next = document.getElementById('mt-next').disabled;
    document.getElementById('mt-prev').click();
    return next;
  })()`);
  await settle();
  const emptyDay = await js(mt, `(() => {
    const e = document.getElementById('mt-empty');
    return { nextDisabledOnNewest: ${days}, text: e && !e.hidden ? e.textContent.trim() : null,
             tracks: document.getElementById('mt-meeting').hidden, marks: document.querySelectorAll('#mt-strip .mark').length,
             next: document.getElementById('mt-next').disabled, side: document.getElementById('mt-side').hidden };
  })()`);
  check('meetings: the newest day has no next arrow', emptyDay.nextDisabledOnNewest === true, JSON.stringify(emptyDay));
  check('meetings: a day with only dictations shows its marks and a quiet empty state',
    emptyDay.text === 'No meetings this day.' && emptyDay.tracks && emptyDay.marks === 1 && emptyDay.next === false && emptyDay.side, JSON.stringify(emptyDay));
  // ---- Playback (the stub's segments are silence).
  const press = (k) => js(mt, `document.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, code: ${JSON.stringify(k === ' ' ? 'Space' : k)}, bubbles: true, cancelable: true }))`);
  const playState = () => js(mt, `({ playing: document.getElementById('view-meetings').dataset.playing || null,
    line: Number(document.querySelector('#mt-lines .mt-line.on')?.dataset.i), calls: __stub.calls() })`);
  await js(mt, "document.getElementById('mt-next').click()");
  await settle();
  await js(mt, `document.querySelector('.band[data-file="${mtSync}"]').click()`);
  await press(' ');
  await settle();
  const playing = await playState();
  check('playback: Space on a meeting with audio plays it and fetches its segments',
    playing.playing === 'true' && playing.calls.some((c) => c[0] === 'segments' && c[1] === mtSync) && playing.calls.some((c) => c[0] === 'segment' && c[1] === mtSync), JSON.stringify({ ...playing, calls: playing.calls.length }));
  const headAt = () => js(mt, "document.getElementById('mt-playhead').getBoundingClientRect().left");
  const h0 = await headAt();
  await new Promise((r) => setTimeout(r, 900));
  const h1 = await headAt();
  check('playback: the playhead moves with the audio', h1 > h0, JSON.stringify({ h0, h1 }));
  await press(' ');
  await settle();
  const stopped = await playState();
  check('playback: Space again stops', stopped.playing === null, JSON.stringify({ ...stopped, calls: stopped.calls.length }));
  // A real click leaves focus on the button that was clicked; Space still plays.
  const fromTab = await js(mt, `(() => {
    const tab = document.querySelector('.nav button[data-view="meetings"]'); tab.focus();
    tab.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }));
    return new Promise((r) => setTimeout(() => r({ playing: document.getElementById('view-meetings').dataset.playing || null, focus: document.activeElement.tagName }), 200));
  })()`);
  check('playback: Space plays even with focus left on a clicked button', fromTab.playing === 'true', JSON.stringify(fromTab));
  await press(' ');
  await press('ArrowRight');
  const moved = await playState();
  await press('ArrowLeft');
  const back = await playState();
  check('playback: right and left arrows move the selected line', moved.line === 1 && back.line === 0, JSON.stringify({ moved: moved.line, back: back.line }));
  // Leaving the tab stops the audio: nothing there could stop it otherwise.
  await press(' ');
  await settle();
  const left = await js(mt, `(() => { const was = document.getElementById('view-meetings').dataset.playing || null; showView('today');
    const now = document.getElementById('view-meetings').dataset.playing || null; showView('meetings'); return { was, now }; })()`);
  check('playback: leaving the Meetings tab stops it', left.was === 'true' && left.now === null, JSON.stringify(left));
  await settle();
  await js(mt, `document.querySelector('.band[data-file="${mtSync}"]').click()`);
  // A re-read can leave the selected line past the end (the final pass merges lines).
  const stale = await js(mt, `(async () => { Meetings.state.line = 99; await Meetings.show(); Meetings.play();
    await new Promise((r) => setTimeout(r, 200));
    const out = { playing: document.getElementById('view-meetings').dataset.playing || null, on: document.querySelectorAll('#mt-lines .mt-line.on').length };
    Meetings.stop(); return out; })()`);
  check('playback: a stale selected line is clamped, and Play still works', stale.playing === 'true' && stale.on === 1, JSON.stringify(stale));
  await js(mt, `document.querySelector('.band[data-file="${mtCall}"]').click()`);
  const before = (await playState()).calls.length;
  await press(' ');
  await settle();
  const quiet = await playState();
  check('playback: Space on a meeting without audio does nothing', quiet.playing === null && quiet.calls.length === before, JSON.stringify({ ...quiet, calls: quiet.calls.length, before }));
  mt.destroy();

  // ---- Found in review. A fresh window, so it can be resized and left mid-load.
  const mr = await open(940, 660, 'light');
  await js(mr, "showView('meetings')");
  await settle();
  const near = await js(mr, `(() => {
    const d = Meetings.state.day, t0 = d.meetings[0].startedAt, mk = (file, at) => ({ file, title: file, startedAt: t0 + at, durationMs: 120000, mode: null, audio: null, lines: [{ clock: '0:00:01', speaker: 'Me', text: 'hi' }] });
    const was = d.meetings; d.meetings = [mk('first', 0), mk('second', 240000)]; Meetings.select('second');
    const hit = (f) => { const r = document.querySelector('.band[data-file="' + f + '"]').getBoundingClientRect(); return document.elementFromPoint(r.left + 1.5, r.top + r.height / 2)?.dataset.file; };
    const a = [hit('first'), hit('second')]; Meetings.select('first'); const b = [hit('first'), hit('second')];
    d.meetings = was; Meetings.select("${mtSync}"); return { a, b }; })()`);
  check('day strip: each of two close meetings answers to its own block', near.a[0] === 'first' && near.b[0] === 'first' && near.a[1] === 'second' && near.b[1] === 'second', JSON.stringify(near));
  const bare = await js(mr, `(() => {
    const d = Meetings.state.day; Meetings.selectLine(20);
    d.meetings.push({ file: 'bare', title: 'A very long title somebody typed into the transcript by hand, which goes on and on for quite a while', startedAt: d.meetings[0].startedAt, durationMs: 60000, mode: null, audio: null, lines: [] });
    Meetings.select('bare');
    const bar = document.querySelector('.mt-bar').getBoundingClientRect(), plus = document.getElementById('mt-zoom-in').getBoundingClientRect();
    const out = { head: document.getElementById('mt-playhead').getBoundingClientRect().left - document.getElementById('mt-canvas').getBoundingClientRect().left, plusW: Math.round(plus.width), inside: plus.right <= bar.right + 1 };
    d.meetings.pop(); Meetings.select("${mtSync}"); return out; })()`);
  check('tracks: a meeting with no lines starts its playhead at zero', Math.abs(bare.head) < 1, JSON.stringify(bare));
  check('zoom: a long title leaves the buttons whole', bare.plusW >= 30 && bare.inside, JSON.stringify(bare));
  const dayTop = await js(mr, `(async () => { const b = document.getElementById('mt-body'); b.scrollTop = 300; const was = b.scrollTop;
    Meetings.state.file = 'gone'; await Meetings.show(); return { was, now: b.scrollTop }; })()`);
  check('meetings: a newly opened meeting starts at the top of its transcript', dayTop.was > 0 && dayTop.now === 0, JSON.stringify(dayTop));
  const headIn = () => js(mr, `(() => { const s = document.getElementById('mt-scroll').getBoundingClientRect(), p = document.getElementById('mt-playhead').getBoundingClientRect(); return p.left >= s.left - 1 && p.left <= s.right; })()`);
  await js(mr, `Meetings.select("${mtSync}"); Meetings.zoomTo(30); document.getElementById('mt-scroll').scrollLeft = 4000; Meetings.play()`);
  await settle();
  check('playback: Play brings the playhead into view', await headIn());
  // Two lines a second apart; put the right-hand edge at the second and play across it.
  await js(mr, 'Meetings.stop()');
  await js(mr, `(() => { const l = Meetings.state.day.meetings.find((m) => m.file === "${mtSync}").lines; const s = document.getElementById('mt-scroll');
    l[11].clock = '0:01:53'; l[12].clock = '0:01:54'; Meetings.selectLine(11); s.scrollLeft = 114 * 30 - (s.clientWidth - 24) - 1; Meetings.play(); })()`);
  await new Promise((r) => setTimeout(r, 2600));
  const crossed = await js(mr, `({ line: Meetings.state.line, left: document.getElementById('mt-playhead').getBoundingClientRect().left - document.getElementById('mt-scroll').getBoundingClientRect().left, w: document.getElementById('mt-scroll').clientWidth })`);
  check('playback: the tracks turn the page even when a line starts right at the edge', crossed.line >= 12 && crossed.left < crossed.w * 0.6, JSON.stringify(crossed));
  await js(mr, `Meetings.stop(); Meetings.selectLine(11); (() => { const s = document.getElementById('mt-scroll'); s.scrollLeft = 113 * 30 - (s.clientWidth - 60); })()`);
  mr.setContentSize(730, 660);
  for (let i = 0; i < 20 && (await js(mr, 'innerWidth')) > 740; i++) await settle();
  await mr.webContents.capturePage();   // a hidden window only reports a resize when it draws
  await settle();
  check('tracks: narrowing the window keeps the playhead in sight', await headIn());
  const away = await js(mr, `(async () => { const p = Meetings.state; Meetings.select(p.day.meetings.find((m) => m.file !== "${mtSync}").file);
    p.file = "${mtSync}"; const loading = Meetings.show(); showView('today'); await loading; showView('meetings'); await new Promise((r) => setTimeout(r, 200));
    const s = document.getElementById('mt-scroll'); return { all: s.scrollWidth, view: s.clientWidth }; })()`);
  check('zoom: leaving the tab while a day loads does not reopen it at Fit', away.all > away.view * 1.5, JSON.stringify(away));
  mr.destroy();

  const mtNarrow = await open(720, 480, 'dark');
  await js(mtNarrow, "showView('meetings')");
  await settle();
  const stack = await js(mtNarrow, `(() => {
    const page = document.querySelector('.mt-page').getBoundingClientRect();
    const side = document.getElementById('mt-side').getBoundingClientRect();
    const share = document.querySelector('.share-bar i');
    const body = document.getElementById('mt-body');
    return { sideways: body.scrollWidth - body.clientWidth, hbar: body.offsetHeight - body.clientHeight, pageBottom: Math.round(page.bottom), sideTop: Math.round(side.top), sideW: Math.round(side.width),
             fill: share ? Math.round(share.getBoundingClientRect().width) : -1, track: share ? Math.round(share.parentElement.getBoundingClientRect().width) : -1,
             over: document.querySelector('.meetings').scrollHeight - document.querySelector('.meetings').clientHeight,
             scrollW: document.querySelector('.meetings').scrollWidth, clientW: document.querySelector('.meetings').clientWidth };
  })()`);
  check('meetings: at 720 px the side panel moves below the transcript, nothing runs off the side',
    stack.sideTop >= stack.pageBottom && stack.sideW > 300 && stack.scrollW <= stack.clientW, JSON.stringify(stack));
  check('meetings: at the smallest window there is one scrollbar, not two', stack.over <= 0 && stack.hbar === 0, JSON.stringify(stack));
  check('meetings: talk-share bars fill to their share', stack.fill > stack.track * 0.2, JSON.stringify(stack));
  mtNarrow.destroy();

  const pal = await openPalette(false);
  const firstRow = await js(pal, `(() => { const r = document.querySelector('#results .row'); return { action: r.classList.contains('action'), sel: r.getAttribute('aria-selected') }; })()`);
  check('palette: with nothing typed, the first row is something you said, not an action', !firstRow.action && firstRow.sel === 'true', JSON.stringify(firstRow));
  const type = (q) => js(pal, `(() => { const i = document.getElementById('q'); i.value = ${JSON.stringify(q)}; i.dispatchEvent(new Event('input')); })()`);
  const key = (k) => js(pal, `document.getElementById('q').dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true, cancelable: true }))`);
  await type('deck');
  const hits = await js(pal, `[...document.querySelectorAll('#results .row')].map((r) => ({ mark: !!r.querySelector('mark'), sel: r.getAttribute('aria-selected') }))`);
  check('palette: typing finds matches and highlights them', hits.length >= 3 && hits.every((h) => h.mark), JSON.stringify(hits));
  await type('ก่อนเที่ยง');
  const thai = await js(pal, `!!document.querySelector('#results .row span.th')`);
  check('palette: a Thai match keeps its Thai marked', thai);
  await type('deck');
  await key('ArrowDown');
  const second = await js(pal, `(() => { const rows = [...document.querySelectorAll('#results .row')]; return { i: rows.findIndex((r) => r.getAttribute('aria-selected') === 'true'), text: rows[1].dataset.text }; })()`);
  check('palette: ArrowDown moves the selection', second.i === 1, JSON.stringify(second));
  await key('Enter');
  await new Promise((r) => setTimeout(r, 50));
  const afterEnter = await js(pal, '__stub.calls()');
  check('palette: Enter copies the selected row', JSON.stringify(afterEnter[afterEnter.length - 1]) === JSON.stringify(['copy', second.text]), JSON.stringify(afterEnter));
  await key('Tab');
  await new Promise((r) => setTimeout(r, 50));
  const afterTab = await js(pal, '__stub.calls()');
  check('palette: Tab opens Settings', JSON.stringify(afterTab[afterTab.length - 1]) === JSON.stringify(['action', 'settings']), JSON.stringify(afterTab));
  pal.destroy();

  const empty = await openPalette(true);
  const rows = await js(empty, `[...document.querySelectorAll('#results .row')].map((r) => r.textContent.trim())`);
  check('palette: with nothing said yet it offers just the two actions', rows.length === 2 && /Start a meeting/.test(rows[0]) && /Open Settings/.test(rows[1]), JSON.stringify(rows));
  const emptyEnter = await js(empty, `(() => {
    const none = !document.querySelector('#results .row[aria-selected="true"]');
    document.getElementById('q').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    return new Promise((r) => setTimeout(() => r({ none, calls: __stub.calls() }), 50));
  })()`);
  check('palette: Enter on an empty palette does not start a meeting', emptyEnter.none && emptyEnter.calls.length === 0, JSON.stringify(emptyEnter));
  empty.destroy();

  process.env.PALETTE_DELAY = '400';
  const slow = await openPalette(false);
  const kept = await js(slow, `(() => {
    __stub.emit('palette:show');
    const i = document.getElementById('q'); i.value = 'deck'; i.dispatchEvent(new Event('input'));
    return new Promise((r) => setTimeout(() => r({ q: i.value, marks: document.querySelectorAll('#results mark').length }), 900));
  })()`);
  check('palette: typing while the list loads is kept', kept.q === 'deck' && kept.marks > 0, JSON.stringify(kept));
  slow.destroy();
  process.env.PALETTE_DELAY = '0';

  // The status light: a small black island in the bar, its dot green or red,
  // a waveform while recording, and never green when dictation would fail.
  for (const theme of ['light', 'dark']) {
    const lw = await open(720, 480, theme);
    // The dot fades between colours, and a hidden window draws no frames to
    // run the fade, so each fade is skipped to its end before reading.
    const at = (ready, hook, mic, state) => js(lw, `(() => {
      window.applyMic?.(${mic}); applyReadiness({ ready: ${ready}, hook: ${hook} }); applyState({ state: '${state}' });
      const s = document.getElementById('status'); const isl = s.querySelector('.island'); const box = s.getBoundingClientRect();
      const dot = s.querySelector('.island-dot'); const wave = s.querySelector('.island-wave');
      dot?.getAnimations().filter((a) => a.transitionProperty).forEach((a) => a.finish());
      return { light: s.dataset.light, text: s.innerText.trim(), title: s.title,
        said: isl?.getAttribute('aria-label'), bg: dot && getComputedStyle(dot).backgroundColor,
        pill: isl && getComputedStyle(isl).backgroundColor, radius: isl && parseFloat(getComputedStyle(isl).borderTopLeftRadius),
        h: isl && isl.getBoundingClientRect().height, wave: !!wave && getComputedStyle(wave).display !== 'none',
        textColor: getComputedStyle(document.getElementById('status-text')).color,
        drag: getComputedStyle(s).getPropertyValue('-webkit-app-region'),
        fits: box.right <= document.querySelector('.lang-bar').getBoundingClientRect().left
          && box.left >= document.querySelector('.nav').getBoundingClientRect().right };
    })()`);
    const green = await at(true, true, true, 'idle');
    const red = await at(false, true, true, 'idle');
    const off = await at(true, null, null, 'idle');
    const rec = await at(true, true, true, 'recording');
    const busy = await at(true, true, true, 'transcribing');
    const noMic = await at(true, true, false, 'idle');
    check(`${theme}: the light is a black pill`, green.pill === 'rgb(0, 0, 0)' && green.radius >= green.h / 2 && green.h >= 18 && green.h <= 26, JSON.stringify(green));
    check(`${theme}: ready is a green dot and no words`, green.light === 'green' && green.text === '' && !green.wave && green.said === 'Ready to dictate' && green.title === green.said, JSON.stringify(green));
    check(`${theme}: not ready is a red dot with the reason in white, even when idle`, red.light === 'red' && red.text === 'Setup needed' && red.bg !== green.bg && red.textColor === 'rgb(255, 255, 255)', JSON.stringify(red));
    check(`${theme}: no microphone turns the dot red`, noMic.light === 'red' && noMic.text === 'No microphone', JSON.stringify(noMic));
    check(`${theme}: the dot is unlit while starting`, off.light === 'off' && off.text === '' && off.bg !== green.bg && off.bg !== red.bg, JSON.stringify(off));
    check(`${theme}: recording shows a waveform, not words`, rec.light === 'green' && rec.text === '' && rec.wave && rec.said === 'Recording', JSON.stringify(rec));
    check(`${theme}: transcribing says so`, busy.light === 'green' && busy.text === 'Transcribing' && !busy.wave, JSON.stringify(busy));
    check(`${theme}: the light and its words fit the bar at 720 px`, [green, red, off, rec, busy, noMic].every((x) => x.fits), '');
    // A drag region swallows the pointer, and with it the tooltip.
    check(`${theme}: the light can be hovered`, green.drag === 'no-drag', green.drag);
    lw.destroy();
  }

  console.log(failed ? `\n${failed} failed` : '\nall passed');
  app.exit(failed ? 1 : 0);
}

app.whenReady().then(run).catch((err) => { console.error(err); app.exit(1); });
