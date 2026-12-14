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

      const amber = await js(hud, `(() => {
        setState('idle'); __stub.emit('readiness', { ready: false });
        return new Promise((r) => setTimeout(r, 300)).then(() => getComputedStyle(document.querySelector('#pill .lamp')).backgroundColor);
      })()`);
      check('island: unfinished setup turns the dot amber', amber === 'rgb(242, 181, 68)', amber);
    }
    hud.destroy();
  }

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

  console.log(failed ? `\n${failed} failed` : '\nall passed');
  app.exit(failed ? 1 : 0);
}

app.whenReady().then(run).catch((err) => { console.error(err); app.exit(1); });
