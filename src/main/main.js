'use strict';

const {
  app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, shell, nativeImage, screen,
  desktopCapturer, Notification, nativeTheme,
} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

const { store } = require('./store');
const { transcribe, isNonSpeech } = require('./transcriber');
const { createEngineManager } = require('./engines/manager');
const { createLanguageController } = require('./engines/language');
const { parseWordFixes, applyWordFixes, applyWordFixesTracked } = require('./wordfixes');
const { MODES, pickEngine } = require('./engines');
const { deliverNotice } = require('./engines/notice');
const { rotateLog } = require('./engines/qwen');
const { pasteIntoFocusedApp, copyToClipboard } = require('./delivery');
const { locate } = require('./tools');
const setup = require('./setup');
const updater = require('./updater');
const { makeTrayIcon } = require('./icon');
const { planTestCopyShortcuts } = require('./shortcuts');
const { log, redact, reset: resetLog, FILE: LOG_FILE } = require('./log');
const hotkeysModule = require('./hotkeys');
const recorderModule = require('./recorder');
const whisper = require('./whisper');
const meetingModule = require('./meeting');
const meetingsData = require('./meetings-data');
const speakers = require('./speakers');

let mainWindow = null;
let hud = null;
let tray = null;

/** The recording currently being written to disk. Created once app is ready. */
let recording = null;
let recordingsDir = null;

/** idle | recording | transcribing */
let state = 'idle';
let recordingStartedAt = 0;

/**
 * The pill is one fixed size, in every state, forever.
 *
 * It used to be measured by the renderer, with the window resized to wrap
 * whatever was drawn. That is what made it grow. On a fractionally scaled
 * display — 150% here — Electron reports a window's bounds as the *enclosing*
 * DIP rectangle, so a size read back is a pixel larger than the size that was
 * set, and setting that value again rounds up once more. `setPosition` goes
 * through the same read-modify-write, so it inflates the window on every call:
 * measured, a two-second drag at 125 Hz took the window from 170x44 to
 * 469x343. The pill is centred in that window, so it slid away from the cursor
 * as the window ballooned around it, and the resize that ran when the drag
 * ended re-centred against the inflated width and flung the pill into a corner
 * — which is what read as the indicator vanishing.
 *
 * A constant size removes the read-modify-write entirely: nothing ever asks
 * the window how big it is, so nothing can round it up.
 */
// The HUD's sizes are named, never measured: see hud-geometry.js.
const hudGeometry = require('./hud-geometry');
const { registerFirst, PALETTE_FALLBACKS } = require('./palette-shortcut');
const PaletteLogic = require('../renderer/palette-logic');
const { HUD_WIDTH, HUD_HEIGHT } = hudGeometry;

/** rest | active | wide — which form is on screen. */
let hudForm = 'rest';

/**
 * Where the resting island's top-left is.
 *
 * This is the one stored position, and the other forms are derived from it
 * rather than remembered separately. Growing and shrinking is therefore
 * exactly reversible: the island always comes back to the same pixel, however
 * many times it has been through the cycle.
 */
let hudRest = null;

const hudBoundsAt = (x, y, form = hudForm) => hudGeometry.boundsAt(x, y, form);
const hudXFor = hudGeometry.xFor;
const hudRestXFrom = hudGeometry.restXFrom;
const hudIsInflated = (b, form = hudForm) => hudGeometry.isInflated(b, form);

/**
 * Whether whisper.cpp and the models are actually present.
 *
 * Until they are, dictation is refused rather than attempted. Recording first
 * and failing afterwards is the worst version of this: the user has already
 * spoken, the words are stuck in a file, and the error arrives at the moment
 * they expected text. Better to say so before they start talking.
 */
let ready = false;

async function refreshReadiness() {
  const info = { ...(await setup.inspect()), hook: hookOk };
  ready = info.ready;
  mainWindow?.webContents.send('readiness', { ready, hook: hookOk });
  // The pill says what the app can do. An indicator that reads "Ready" on a
  // machine that cannot transcribe a word is worse than no indicator.
  hud?.webContents.send('readiness', { ready });
  updateTray();
  return info;
}

// ---------------------------------------------------------------- windows

/** Window frame colours, matching the renderer's --paper and --dim for the
 *  current Windows light/dark setting. */
const frame = () => (nativeTheme.shouldUseDarkColors
  ? { bg: '#0f1418', sym: '#8b9996' }
  : { bg: '#f4f6f9', sym: '#646b78' });

// The page follows Windows by itself (prefers-color-scheme); the frame does not.
nativeTheme.on('updated', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const f = frame();
  mainWindow.setBackgroundColor(f.bg);
  mainWindow.setTitleBarOverlay({ color: f.bg, symbolColor: f.sym, height: 40 });
});

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 940,
    height: 660,
    minWidth: 720,
    minHeight: 480,
    show: false,
    backgroundColor: frame().bg,
    title: app.isPackaged ? 'Yapanese' : 'Yapanese (test copy)',
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.ico'),
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: frame().bg, symbolColor: frame().sym, height: 40 },
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  // Errors only: the page shows what people said, and the log must not.
  mainWindow.webContents.on('console-message', (details, level, message, line, source) => {
    const lvl = details?.level ?? level;
    if (lvl !== 'error' && lvl !== 3) return;
    const src = details?.sourceId ?? source;
    log('window console error:', details?.message ?? message, `(${String(src).split(/[\\/]/).pop()}:${details?.lineNumber ?? line})`);
  });
  mainWindow.webContents.on('render-process-gone', (_e, d) => log('window: RENDERER GONE', d));

  // Closing the window parks the app in the tray rather than quitting it.
  mainWindow.on('close', (e) => {
    if (!app.isQuitting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });

  // Only ever hand the OS a web URL. shell.openExternal will happily launch
  // `file:` paths and registered Windows protocol handlers, so an unvalidated
  // url here turns any injected link into command execution.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    let scheme = '';
    try { scheme = new URL(url).protocol; } catch { scheme = ''; }
    if (scheme === 'http:' || scheme === 'https:') shell.openExternal(url);
    else log('blocked external open for scheme', JSON.stringify(scheme));
    return { action: 'deny' };
  });
}

/**
 * The overlay that appears while dictating. It hosts the audio capture, so it
 * is created at startup and kept alive hidden — a cold window would add
 * hundreds of milliseconds to the start of every recording.
 *
 * `focusable: false` is what keeps the principle intact: the app must never
 * take focus from the window that is about to receive the text.
 */
/**
 * Keep a saved position on a screen that still exists.
 *
 * The position is remembered across sessions, and between sessions a laptop
 * gets undocked, a monitor gets unplugged, or the resolution changes. A
 * remembered point can easily end up outside every display, which looks
 * exactly like the indicator having vanished.
 */
function clampToDisplay(x, y, w, h) {
  const target = screen.getDisplayNearestPoint({ x, y }) || screen.getPrimaryDisplay();
  const area = target.workArea;
  return {
    x: Math.round(Math.min(Math.max(x, area.x), area.x + area.width - w)),
    y: Math.round(Math.min(Math.max(y, area.y), area.y + area.height - h)),
  };
}

/** Where the pill sits when the user has never moved it: bottom centre of the
 *  primary display, clear of the taskbar. */
function defaultHudPosition(w, h) {
  const area = screen.getPrimaryDisplay().workArea;
  return {
    x: Math.round(area.x + (area.width - w) / 2),
    y: Math.round(area.y + area.height - h - 18),
  };
}

/**
 * Put the window where the given form belongs.
 *
 * Always computed from `hudRest`, never from the window's current bounds —
 * deriving one position from another is how the pill used to walk across the
 * screen a pixel at a time.
 */
function hudPlace(form) {
  if (!hud || hud.isDestroyed() || !hudRest) return;

  if (hudDrag) {
    // Mid-drag — a recording started while the pill was being held. Let the
    // drag keep steering; it will pick up the new width on its next tick. The
    // grab offset shifts with the bloom so the pill does not jump out of the
    // hand as it grows.
    hudDrag.dx += hudGeometry.grow(form) - hudGeometry.grow(hudDrag.form);
    hudDrag.form = form;
    hudForm = form;
    return;
  }

  hudForm = form;
  const at = clampToDisplay(hudXFor(form, hudRest.x), hudRest.y, HUD_WIDTH[form], HUD_HEIGHT);
  hud.setBounds(hudBoundsAt(at.x, at.y, form));
}

function createHud() {
  const w = HUD_WIDTH.rest;
  const h = HUD_HEIGHT;

  // A position saved by an older build was written while the window was
  // inflated, so it can be most of a screen away from where the pill actually
  // looked to be. The clamp keeps it on a display; being a little off is
  // recoverable by dragging, being off-screen is not.
  const saved = store.settings().hudPosition;
  const at = saved
    ? clampToDisplay(saved.x, saved.y, w, h)
    : defaultHudPosition(w, h);
  hudRest = { x: at.x, y: at.y };

  hud = new BrowserWindow({
    width: w,
    height: h,
    x: at.x,
    y: at.y,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    focusable: false,
    skipTaskbar: true,
    // A toolbar window never gets a taskbar tab, however often it is shown
    // (skipTaskbar alone is undone by Windows on the next show).
    type: 'toolbar',
    alwaysOnTop: true,
    show: false,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  hud.setAlwaysOnTop(true, 'screen-saver');
  hud.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  // A transparent always-on-screen window would otherwise swallow every click
  // inside its bounds, including the empty margin the drop shadow needs. The
  // renderer turns this back off while the pointer is actually over the pill,
  // which is the only part there is anything to click.
  hud.setIgnoreMouseEvents(true, { forward: true });
  hud.loadFile(path.join(__dirname, '..', 'renderer', 'hud.html'));

  // A display being added, removed or rescaled can leave the pill outside
  // every screen — indistinguishable, from the user's side, from the bug
  // where it silently stopped appearing.
  const reseat = () => {
    if (!hud || hud.isDestroyed() || !hudRest) return;
    const b = hud.getBounds();
    const at2 = clampToDisplay(b.x, b.y, HUD_WIDTH[hudForm], HUD_HEIGHT);
    // The size is restated as well as the position: this is also the repair
    // path for a window an older build had already inflated.
    if (at2.x !== b.x || at2.y !== b.y || hudIsInflated(b)) {
      hud.setBounds(hudBoundsAt(at2.x, at2.y));
      hudRest = { x: hudRestXFrom(hudForm, at2.x), y: at2.y };
      store.updateSettings({ hudPosition: hudRest });
      log('hud: reseated onto a visible display');
    }
  };
  screen.on('display-metrics-changed', reseat);
  screen.on('display-removed', reseat);
  screen.on('display-added', reseat);

  hud.webContents.on('did-finish-load', () => {
    log('hud: loaded');
    // A fresh renderer always starts in the resting form, so the window is put
    // back into it here rather than waiting to be told. Without this, a
    // renderer that reloaded after a crash while the pill was open would come
    // back as a badge sitting in a window still sized for the full pill — and
    // it would never say so, because from its side nothing had changed.
    hudPlace('rest');
  });
  hud.webContents.on('did-fail-load', (_e, code, desc) => log('hud: FAILED TO LOAD', code, desc));
  // Electron 37 moved these fields onto the event object and deprecated the
  // positional arguments, which still arrive in 43. Prefer the object so this
  // keeps working when they are finally dropped.
  hud.webContents.on('console-message', (details, level, message, line, source) => {
    const lvl = details?.level ?? level;
    const msg = details?.message ?? message;
    const ln = details?.lineNumber ?? line;
    const src = details?.sourceId ?? source;
    log(`hud console[${lvl}]:`, msg, `(${String(src).split(/[\\/]/).pop()}:${ln})`);
  });
  hud.webContents.on('render-process-gone', (_e, details) => log('hud: RENDERER GONE', details));
}

/**
 * A language change that would start the first Thai download comes back with
 * `confirm` instead of happening. The question is asked in the main window,
 * whichever control asked (tray, HUD badge or the Settings chips).
 */
function askThai(st) {
  if (!st || !st.confirm) return st;
  // A tray radio clicked to Thai would otherwise stay ticked while nothing changed.
  updateTray();
  showMainWindow();
  const send = () => mainWindow?.webContents.send('language:confirm', st.confirm);
  if (mainWindow.webContents.isLoading()) mainWindow.webContents.once('did-finish-load', send);
  else send();
  return st;
}

/** Said once, the first time the window opens after an update. */
let updateNews = null;

function showMainWindow(view, { focus = true } = {}) {
  if (!mainWindow) createMainWindow();
  if (updateNews) {
    const news = { kind: 'good', message: updateNews };
    updateNews = null;
    if (mainWindow.webContents.isLoading()) mainWindow.webContents.once('did-finish-load', () => mainWindow?.webContents.send('toast', news));
    else mainWindow.webContents.send('toast', news);
  }
  if (view) {
    // At launch this runs a few milliseconds after the window is created, long
    // before the renderer exists to hear it. Sending anyway would silently
    // drop the one navigation that matters — the first run opening on setup.
    if (mainWindow.webContents.isLoading()) {
      mainWindow.webContents.once('did-finish-load', () =>
        mainWindow?.webContents.send('navigate', view));
    } else {
      mainWindow.webContents.send('navigate', view);
    }
  }
  if (!focus) { mainWindow.showInactive(); return; }
  mainWindow.show();
  mainWindow.focus();
}

// ---------------------------------------------------------------- state

/**
 * Show or hide the pill according to what the user asked for.
 *
 * With the indicator turned on it simply stays up — the renderer swaps
 * between a compact idle form and the recording one. With it off, it is only
 * on screen while there is something to report. Either way the window's
 * visibility is decided in exactly one place: two code paths racing to show
 * and hide it is what used to leave it in the wrong state.
 */
function applyHudVisibility() {
  if (!hud || hud.isDestroyed()) return;
  const wanted = store.settings().showIndicator !== false || state !== 'idle';
  // Showing is the moment to make sure the window is still the size it is
  // supposed to be. Nothing in this build resizes it, but a profile carried
  // over from one that did would otherwise keep an inflated window — and an
  // inflated window is a pill sitting well away from where it appears to be,
  // swallowing clicks across a wide invisible rectangle.
  if (wanted) {
    const b = hud.getBounds();
    if (hudIsInflated(b)) {
      log('hud: corrected an inflated window from', `${b.width}x${b.height}`);
      hudPlace(hudForm);
    }
  }
  if (wanted && !hud.isVisible()) hud.showInactive();
  else if (!wanted && hud.isVisible()) hud.hide();
}

let retranscribing = 0;

/**
 * Tells the updater whether anything is running that restarting into an
 * update would cut off: a dictation, a model install on the setup screen, or
 * a recording being transcribed again from history. Called whenever any of
 * them starts or finishes.
 */
function reportBusy() {
  // A meeting in progress counts too: an automatic update restarting the app
  // would end the recording halfway through the call.
  updater.setBusy(state !== 'idle' || !!installing || retranscribing > 0 || !!meeting);
}

function setState(next, detail = {}) {
  state = next;
  reportBusy();
  hud?.webContents.send('state', { state: next, ...detail });
  mainWindow?.webContents.send('state', { state: next, ...detail });
  updateTray();

  if (next === 'recording') {
    // Via applyHudVisibility rather than showInactive directly, so the size
    // check runs on the one path that must never show a broken pill.
    applyHudVisibility();
  } else if (next === 'idle') {
    // Handing the linger to the renderer rather than hiding the window on a
    // timer here: the renderer owns how long a result stays readable, and it
    // can cancel its own timer when a new recording starts. A timer on this
    // side could not, which is how a stale one used to blank the pill in the
    // middle of the next recording.
    hud?.webContents.send('hud:linger', { ms: detail.linger ?? 1400 });
  }
}

async function startRecording() {
  log('startRecording: state =', state, 'hud =', hud ? 'present' : 'MISSING');
  if (state !== 'idle') return;

  // The single gate. Every way of starting a recording — hotkey, tray, the
  // Record button — arrives here, so refusing once covers all of them.
  if (!ready) {
    log('startRecording: refused — setup is not complete');
    hotkeys?.reset();
    // Short enough to read on the pill. The setup window opens right behind
    // it, which is where the explanation belongs.
    setState('idle', { error: 'Finish setup first', linger: 3600 });
    applyHudVisibility();
    showMainWindow('setup');
    return;
  }
  const settings = store.settings();
  recordingStartedAt = Date.now();

  // Opened before the renderer is told to capture, so the first chunk to
  // arrive already has somewhere to land.
  try {
    const { path: file } = recording.start();
    log('recording ->', file);
  } catch (err) {
    log('recording: could not open a file —', err.message);
    setState('idle', { error: `Could not start recording: ${err.message}`, linger: 4000 });
    return;
  }

  setState('recording');
  hud?.webContents.send('capture:start', {
    deviceLabel: settings.micDevice,
    skipSilence: !!process.env.YAPANESE_FAKE_TRANSCRIPT,
  });
  log('startRecording: sent capture:start, device =', settings.micDevice || '(default)');
}

function stopRecording() {
  log('stopRecording: state =', state);
  if (state !== 'recording') return;
  setState('transcribing');
  hud?.webContents.send('capture:stop');
}

function toggleRecording() {
  log('HOTKEY FIRED: state =', state);
  if (state === 'recording') stopRecording();
  else if (state === 'idle') startRecording();
  else log('toggleRecording: ignored, busy in state', state);
}

// ---------------------------------------------------------------- hotkeys

let hotkeys = null;
/** Whether the shortcut is being listened for; null until the hook answers. */
let hookOk = null;

function setHookOk(ok) {
  if (hookOk === ok) return;
  hookOk = ok;
  mainWindow?.webContents.send('readiness', { ready, hook: hookOk });
}

async function setupHotkeys() {
  hotkeys = hotkeysModule.create({
    onStart: () => startRecording(),
    onFinish: () => stopRecording(),
    onLockChanged: (locked) => {
      hud?.webContents.send('lock', locked);
      log('hotkey: lock =', locked);
    },
    onListening: setHookOk,
    log,
  });

  const res = await hotkeys.start(store.settings().combo);
  setHookOk(res.ok);
  return res;
}

// ---------------------------------------------------------------- tray

/** What the menu was last built for. The menu only depends on `ready`, and
 *  replacing it while the user has it open closes it under their cursor —
 *  which updateTray would otherwise do on every recording start and stop. */
let trayMenuReady = null;

function updateTray() {
  if (!tray) return;
  tray.setImage(makeTrayIcon(meeting && state === 'idle' ? 'recording' : state));
  tray.setToolTip(
    !ready ? 'Yapanese — setup not finished'
      : meeting?.phase === 'recording' ? 'Yapanese — transcribing a meeting'
      : meeting?.phase === 'finishing' ? 'Yapanese — finishing the meeting transcript'
      : state === 'recording' ? 'Yapanese — recording'
      : state === 'transcribing' ? 'Yapanese — transcribing'
      : 'Yapanese'
  );
  const menuKey = `${ready}|${meeting?.phase || 'off'}|${languageMode()}`;
  if (trayMenuReady !== menuKey) {
    trayMenuReady = menuKey;
    tray.setContextMenu(buildTrayMenu());
  }
}

function buildTrayMenu() {
  const update = updateStatus.state === 'ready'
    ? [{ label: `Restart to update to ${updateStatus.version}`, click: () => updater.install() },
       { type: 'separator' }]
    : updateStatus.state === 'available'
      ? [{ label: `Update to ${updateStatus.version}…`, click: () => showMainWindow('history') },
         { type: 'separator' }]
      : [];

  return Menu.buildFromTemplate([
    ...update,
    // Greyed out rather than hidden, so the reason it cannot be used is
    // visible next to it instead of the option simply being absent.
    {
      label: ready ? 'Start / stop dictation' : 'Start / stop dictation (setup not finished)',
      enabled: ready,
      click: toggleRecording,
    },
    ...(ready ? [] : [{ label: 'Finish setup…', click: () => showMainWindow('setup') }]),
    {
      label: meeting?.phase === 'recording' ? 'Stop meeting transcription'
        : meeting?.phase === 'finishing' ? 'Finishing meeting transcript…'
        : 'Start meeting transcription',
      ...(meetingShortcut ? { accelerator: meetingShortcut } : {}),
      enabled: ready && meeting?.phase !== 'finishing',
      click: toggleMeeting,
    },
    { label: 'Show meeting panel', click: showMeetingPanel },
    {
      label: 'Language',
      submenu: [
        { label: 'English', type: 'radio', checked: languageMode() === 'en', click: () => language().set('en') },
        { label: 'Thai', type: 'radio', checked: languageMode() === 'th', click: () => askThai(language().set('th')) },
        { label: 'Thai + English (mixed)', type: 'radio', checked: languageMode() === 'th-en', click: () => askThai(language().set('th-en')) },
      ],
    },
    { label: 'Open meeting transcripts', click: () => {
      fs.mkdirSync(meetingsDir(), { recursive: true });
      shell.openPath(meetingsDir());
    } },
    { type: 'separator' },
    // Always here, so the palette is reachable even if every shortcut is taken.
    {
      label: 'Search everything you said',
      ...(paletteShortcut ? { accelerator: paletteShortcut } : {}),
      click: openPalette,
    },
    { label: 'History', click: () => showMainWindow('history') },
    { label: 'Settings', click: () => showMainWindow('settings') },
    { type: 'separator' },
    { label: 'Quit Yapanese', click: () => { app.isQuitting = true; app.quit(); } },
  ]);
}

function buildTray() {
  tray = new Tray(makeTrayIcon('idle'));
  tray.on('click', () => showMainWindow(ready ? 'history' : 'setup'));
  updateTray();   // builds the menu for the current readiness
}


// --------------------------------------------------------------------- palette
//
// A small window that searches everything you said, opened from anywhere with
// a global shortcut (Ctrl+Alt+Space by default). Created on first use and then
// kept, hidden, so it opens instantly the next time.

const PALETTE_SIZE = { width: 640, height: 420 };
/** How many meeting files are searched, newest first. */
const PALETTE_MEETINGS = 60;
let palette = null;
/** The combo actually registered, which may be a fallback, or null. */
let paletteShortcut = null;

function createPalette() {
  palette = new BrowserWindow({
    ...PALETTE_SIZE,
    show: false,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    // A toolbar window never gets a taskbar tab, however often it is shown
    // (skipTaskbar alone is undone by Windows on the next show).
    type: 'toolbar',
    alwaysOnTop: true,
    // Windows 11 draws blurred glass behind the page; elsewhere the page's own
    // dark ground shows instead.
    backgroundMaterial: 'acrylic',
    backgroundColor: '#00000000',
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  palette.loadFile(path.join(__dirname, '..', 'renderer', 'palette.html'));
  palette.on('blur', () => { log('palette: lost focus, hiding'); hidePalette(); });
  palette.webContents.on('did-finish-load', () => log('palette: loaded'));
  palette.webContents.on('did-fail-load', (_e, code, desc) => log('palette: FAILED TO LOAD', code, desc));
  palette.on('closed', () => { palette = null; });
  palette.webContents.on('render-process-gone', (_e, d) => log('palette: RENDERER GONE', d));
}

function openPalette() {
  if (!palette || palette.isDestroyed()) createPalette();
  // Centred on the display the pointer is on, with the size stated: never
  // setPosition (see hud-geometry.js on why).
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  palette.setBounds({
    x: Math.round(area.x + (area.width - PALETTE_SIZE.width) / 2),
    y: Math.round(area.y + (area.height - PALETTE_SIZE.height) / 3),
    ...PALETTE_SIZE,
  });
  const reveal = () => {
    palette.show();
    palette.focus();
    palette.webContents.send('palette:show');
    log('palette: open, focused =', palette.isFocused(), 'bounds =', JSON.stringify(palette.getBounds()), 'visible =', palette.isVisible(), 'opacity =', palette.getOpacity());
  };
  if (palette.webContents.isLoading()) palette.webContents.once('did-finish-load', reveal);
  else reveal();
}

function hidePalette() {
  if (palette && !palette.isDestroyed() && palette.isVisible()) palette.hide();
}

function registerPaletteShortcut() {
  if (paletteShortcut) globalShortcut.unregister(paletteShortcut);
  paletteShortcut = registerFirst(store.settings().paletteShortcut, PALETTE_FALLBACKS,
    (combo) => globalShortcut.register(combo, openPalette));
  log('palette shortcut', paletteShortcut || 'none: every choice is taken by another app');
}

/** Dictations and the newest meetings, for the palette to search. */
async function paletteCorpus() {
  const dir = meetingsDir();
  let files = [];
  try {
    const names = (await fs.promises.readdir(dir)).filter((n) => n.toLowerCase().endsWith('.txt'));
    const stats = await Promise.all(names.map((n) =>
      fs.promises.stat(path.join(dir, n)).then((st) => ({ n, t: st.mtimeMs }), () => null)));
    files = stats.filter(Boolean).sort((a, b) => b.t - a.t).slice(0, PALETTE_MEETINGS).map((x) => x.n);
  } catch { /* no meetings folder yet */ }
  const meetings = [];
  for (const file of files) {
    try {
      const text = await fs.promises.readFile(path.join(dir, file), 'utf8');
      meetings.push({ file, lines: PaletteLogic.parseMeeting(text, file) });
    } catch { /* unreadable: skip it */ }
  }
  return { entries: store.history(), meetings, meetingOn: !!meeting };
}

ipcMain.handle('palette:corpus', () => paletteCorpus());

// ---------- Meetings view ----------
// Main reads the files; the renderer only names a day, a meeting file and one
// of that meeting's own listed segments (meetings-data.segmentPath guards it).
const keptRecordingsDir = () => path.join(app.getPath('documents'), 'Yapanese Recordings');
ipcMain.handle('meetings:days', () => meetingsData.listDays({ meetingsDir: meetingsDir(), history: store.history() }));
ipcMain.handle('meetings:day', async (_e, date) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) return null;
  const t = Date.now();
  try {
    const day = await meetingsData.loadDay({ date, meetingsDir: meetingsDir(), history: store.history() });
    log(`meetings: ${date} — ${day.meetings.length} meeting(s), ${day.meetings.filter((m) => m.audio).length} with audio, ${day.dictations.length} dictation(s), ${Date.now() - t} ms`);
    return day;
  } catch (err) {
    log('meetings: could not load', date, '—', err.message);
    return null;
  }
});
ipcMain.handle('meetings:segments', (_e, file) => meetingsData.segments(meetingsDir(), file));
ipcMain.handle('meetings:open', (_e, file) => {
  const p = meetingsData.meetingPath(meetingsDir(), file);
  return p ? shell.openPath(p) : null;
});
ipcMain.handle('meetings:segment', async (_e, file, segFile) => {
  const p = meetingsData.segmentPath(meetingsDir(), file, segFile);
  if (!p) return null;
  try { return new Uint8Array(await fs.promises.readFile(p)); } catch { return null; }
});
ipcMain.handle('palette:copy', (_e, text) => { copyToClipboard(text); hidePalette(); return true; });
ipcMain.handle('palette:action', (_e, id) => {
  hidePalette();
  if (id === 'meeting') toggleMeeting();
  else if (id === 'settings') showMainWindow('settings');
  return true;
});
ipcMain.handle('palette:hide', () => { hidePalette(); return true; });

// ---------------------------------------------------------------- meeting mode

/**
 * Meeting mode records the microphone ("Me") and everything the computer plays
 * ("Them") in a hidden window, and transcribes it in segments as the meeting
 * goes. Separate from dictation: the two can run at the same time.
 *
 * meeting = { phase: 'starting' | 'recording' | 'finishing', session, window }
 */
let meeting = null;
/** The last finished meeting, so the panel can keep showing it. */
let lastMeeting = null;   // { session, entryId }

/** The voiceprint model, loaded once. Missing on first use, it is downloaded in
 *  the background and meetings label everyone "Them" until it arrives. */
let voiceEmbedder = null;
let voiceDownload = null;

function voiceModelPath() {
  return path.join(whisper.modelsDir(), setup.MODELS.speakers.file);
}

function ensureVoices() {
  if (voiceEmbedder) return;
  voiceEmbedder = speakers.createEmbedder(voiceModelPath(), log);
  if (voiceEmbedder) { log('speakers: voiceprint model loaded'); return; }
  if (voiceDownload || fs.existsSync(voiceModelPath())) return;
  log('speakers: downloading the voiceprint model');
  voiceDownload = setup.install({ extras: ['speakers'] }, { onLog: log })
    .then((res) => {
      log('speakers: download', res?.ok === false ? `failed — ${res.error}` : 'done');
      voiceEmbedder = speakers.createEmbedder(voiceModelPath(), log);
    })
    .catch((err) => log('speakers: download failed —', err.message))
    .finally(() => { voiceDownload = null; });
}

let meetingPanel = null;
let panelExpandedHeight = 320;

// The first of these that no other app has claimed becomes the shortcut.
const MEETING_SHORTCUTS = ['Control+Alt+M', 'Control+Alt+Shift+M', 'Alt+Shift+M', 'Control+Alt+J'];
let meetingShortcut = null;

function registerMeetingShortcut() {
  for (const combo of MEETING_SHORTCUTS) {
    if (globalShortcut.register(combo, toggleMeeting)) {
      meetingShortcut = combo;
      log('meeting shortcut', combo, 'registered');
      return;
    }
    log('meeting shortcut', combo, 'taken by another app');
  }
}

function meetingSnapshot({ withLines = false } = {}) {
  const phase = meeting?.phase || (lastMeeting ? 'saved' : 'off');
  const snap = {
    phase,
    shortcut: meetingShortcut ? meetingShortcut.replace('Control', 'Ctrl').split('+') : null,
    startedAt: meeting ? meeting.session.startedAt.getTime() : null,
    filePath: (meeting || lastMeeting)?.session.filePath || null,
  };
  if (withLines) snap.lines = (meeting || lastMeeting)?.session.lines() || [];
  return snap;
}

function broadcastMeeting() {
  const snap = meetingSnapshot();
  if (meetingPanel && !meetingPanel.isDestroyed()) meetingPanel.webContents.send('meeting:state', snap);
  mainWindow?.webContents.send('meeting:state', snap);
}

function panelVisible() {
  return !!meetingPanel && !meetingPanel.isDestroyed() && meetingPanel.isVisible();
}

/** Small window that floats over the call: start/stop and the live text.
 *  Shown without taking focus, so the meeting app keeps the keyboard. */
function showMeetingPanel() {
  if (meetingPanel && !meetingPanel.isDestroyed()) {
    meetingPanel.showInactive();
    return;
  }
  const w = 380;
  const h = panelExpandedHeight;
  const wa = screen.getPrimaryDisplay().workArea;
  const saved = store.settings().meetingPanelPosition;
  const at = saved ? clampToDisplay(saved.x, saved.y, w, h) : { x: wa.x + wa.width - w - 16, y: wa.y + 16 };
  meetingPanel = new BrowserWindow({
    width: w, height: h, x: at.x, y: at.y,
    minWidth: 300, minHeight: 50,
    frame: false,
    resizable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    // A toolbar window never gets a taskbar tab, however often it is shown
    // (skipTaskbar alone is undone by Windows on the next show).
    type: 'toolbar',
    show: false,
    backgroundColor: '#0b0b0c',
    title: 'Meeting · Yapanese',
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  meetingPanel.setAlwaysOnTop(true, 'floating');
  meetingPanel.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  meetingPanel.once('ready-to-show', () => meetingPanel?.showInactive());
  meetingPanel.on('moved', () => {
    const [x, y] = meetingPanel.getPosition();
    store.updateSettings({ meetingPanelPosition: { x, y } });
  });
  meetingPanel.on('closed', () => { meetingPanel = null; });
  meetingPanel.loadFile(path.join(__dirname, '..', 'renderer', 'meeting-panel.html'));
}

ipcMain.handle('meeting:get', () => meetingSnapshot({ withLines: true }));
ipcMain.handle('meeting:open-file', () => {
  const file = (meeting || lastMeeting)?.session.filePath;
  return file ? shell.openPath(file) : 'no transcript yet';
});
ipcMain.on('meeting-panel:hide', () => meetingPanel?.hide());

/** "Speaker 2" -> "Sarah", during the meeting or after it. Afterwards the saved
 *  file is rewritten by the session and the history entry follows it. */
ipcMain.handle('meeting:rename', (_e, { voice, name }) => {
  const target = meeting || lastMeeting;
  if (!target) return [];
  const lines = target.session.rename(voice, name);
  if (!meeting && lastMeeting?.entryId) {
    try {
      store.updateEntry(lastMeeting.entryId, { text: fs.readFileSync(lastMeeting.session.filePath, 'utf8') });
      mainWindow?.webContents.send('history:changed');
    } catch (err) { log('meeting: rename could not update history —', err.message); }
  }
  if (meetingPanel && !meetingPanel.isDestroyed()) meetingPanel.webContents.send('meeting:lines', lines);
  return lines;
});
ipcMain.on('meeting-panel:compact', (_e, on) => {
  if (!meetingPanel || meetingPanel.isDestroyed()) return;
  const [w, h] = meetingPanel.getSize();
  if (on) {
    panelExpandedHeight = Math.max(h, 160);
    meetingPanel.setSize(w, 52);
  } else {
    meetingPanel.setSize(w, panelExpandedHeight);
  }
});

function meetingsDir() {
  return path.join(app.getPath('documents'), 'Yapanese Meetings');
}

function setMeeting(next) {
  meeting = next;
  reportBusy();
  updateTray();
  broadcastMeeting();
}

function notify(title, body, onClick) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, silent: true });
  if (onClick) n.on('click', onClick);
  n.show();
}

/** A notice about the speech engines. A toast when the main window is up;
 *  otherwise (the usual case: it lives in the tray) an OS notification.
 *  Returns whether it was delivered. */
function tellUser(kind, message) {
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  return deliverNotice({
    windowVisible: !!win && win.isVisible() && !win.isMinimized(),
    toast: (k, m) => win.webContents.send('toast', { kind: k, message: m }),
    osNotify: (m) => notify('Yapanese', m),
    osSupported: Notification.isSupported(),
  }, kind, message);
}

/** The speech engines (Parakeet / Qwen / Whisper), created on first use. */
let engineManager = null;
function engines() {
  if (!engineManager) {
    engineManager = createEngineManager({
      getSettings: () => store.settings(),
      setup,
      log,
      logPath: path.join(app.getPath('userData'), 'llama-server.log'),
      notify: (message) => tellUser('warn', message),
    });
  }
  return engineManager;
}

/**
 * Dictation through the chosen engine. Whisper's own result already went
 * through transcriber's cleanup; Parakeet's and Qwen's get the same checks
 * here, so silence and noise-only audio come back as the same non-failures.
 */
async function dictate({ wavPath, durationSeconds, settings }) {
  // Test affordance (see transcriber.transcribe): keeps the fake transcript.
  if (process.env.YAPANESE_FAKE_TRANSCRIPT) return transcribe({ wavPath, durationSeconds, settings });
  const res = await engines().currentEngine().transcribe({ wavPath, durationSeconds });
  if (!res.ok || res.engine === 'whisper') return res;
  const text = (res.text || '').trim();
  if (!text) return { ok: false, error: 'No speech detected in that recording.', noSpeech: true, engine: res.engine };
  if (isNonSpeech(text)) {
    return { ok: false, error: 'No speech was found in that recording — only background noise.', engine: res.engine };
  }
  return { ok: true, text, elapsedMs: res.elapsedMs, engine: res.engine };
}

function toggleMeeting() {
  if (!meeting) startMeeting();
  else if (meeting.phase === 'recording' || meeting.phase === 'starting') stopMeeting();
  showMeetingPanel();
}

function startMeeting() {
  if (meeting || !ready) return;
  ensureVoices();
  const session = meetingModule.createSession({
    outDir: meetingsDir(),
    keepAudio: !!store.settings().keepAudio,
    tempDir: path.join(app.getPath('userData'), 'meeting-segments'),
    log,
    onLines: (lines) => {
      if (meetingPanel && !meetingPanel.isDestroyed()) meetingPanel.webContents.send('meeting:lines', lines);
    },
    // Chosen per segment, so a language-mode switch applies from the next one
    // and one segment is never split across two engines.
    transcribeSegment: async ({ wavPath, durationSeconds }) => {
      const res = await engines().currentEngine().transcribe({ wavPath, durationSeconds, words: true });
      log(`meeting: segment transcribed by ${res.engine || 'unknown'}${res.ok ? '' : ' (failed)'} in ${res.elapsedMs ?? '?'}ms`);
      return res;
    },
    // Read each time, so a fix added mid-meeting applies from the next line.
    fixText: (t) => applyWordFixes(t, parseWordFixes(store.settings().wordFixes)),
    // Read at call time, so a model that finishes downloading mid-meeting is
    // used from then on.
    embedVoice: (samples) => (voiceEmbedder ? voiceEmbedder.embed(samples) : null),
  });
  const win = new BrowserWindow({
    show: false,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // Hidden windows are throttled by default, which would stall the audio.
      backgroundThrottling: false,
    },
  });
  lastMeeting = null;
  setMeeting({ phase: 'starting', session, window: win });
  showMeetingPanel();
  log('meeting: starting —', session.filePath);
  win.webContents.once('did-finish-load', () => {
    win.webContents.send('meeting:start', { micDevice: store.settings().micDevice || null });
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'meeting.html'));
}

function stopMeeting() {
  if (!meeting || meeting.phase === 'finishing') return;
  setMeeting({ ...meeting, phase: 'finishing' });
  log('meeting: stopping');
  if (meeting.window && !meeting.window.isDestroyed()) {
    meeting.window.webContents.send('meeting:stop');
    // If the window never answers, finish with what has arrived.
    meeting.stopTimer = setTimeout(() => finishMeeting(), 5000);
  } else {
    finishMeeting();
  }
}

async function finishMeeting() {
  const m = meeting;
  if (!m || m.finished) return;
  m.finished = true;
  clearTimeout(m.stopTimer);
  try { if (!m.window.isDestroyed()) m.window.destroy(); } catch {}

  const result = await m.session.finish();
  const durationMs = Date.now() - m.session.startedAt.getTime();
  log('meeting: finished —', result.lineCount, 'lines,', result.segments, 'segments,',
      result.failures, 'failed ->', result.filePath, result.audioDir ? `(audio kept in ${result.audioDir})` : '');

  // Nothing said: no file, and the panel goes back to "off" rather than
  // claiming something was saved.
  lastMeeting = result.lineCount > 0 ? { session: m.session, entryId: null } : null;
  if (!lastMeeting) {
    try { fs.rmSync(result.filePath, { force: true }); } catch {}
  }
  if (result.lineCount > 0) {
    lastMeeting.entryId = crypto.randomUUID();
    store.addEntry({
      id: lastMeeting.entryId,
      startedAt: m.session.startedAt.toISOString(),
      durationMs,
      text: result.text,
      delivered: 'saved',
      kind: 'meeting',
      filePath: result.filePath,
      languageMode: languageMode(),
    });
    mainWindow?.webContents.send('history:changed');
    // The final pass may have corrected who said what.
    if (meetingPanel && !meetingPanel.isDestroyed()) meetingPanel.webContents.send('meeting:lines', m.session.lines());
    if (!panelVisible()) {
      notify('Meeting transcript saved', path.basename(result.filePath),
        () => shell.openPath(result.filePath));
    }
  } else {
    notify('Meeting transcription stopped', result.failures
      ? 'Nothing could be transcribed — check the log in Settings.'
      : 'No speech was heard.');
  }
  setMeeting(null);
}

ipcMain.on('meeting:started', (_e, info) => {
  if (!meeting) return;
  log('meeting: recording —', JSON.stringify(info));
  setMeeting({ ...meeting, phase: meeting.phase === 'finishing' ? 'finishing' : 'recording' });
  // The panel shows that it is on; a notification is only worth it when one
  // side could not be captured, because that changes what ends up written down.
  if (!info.mic) notify('Meeting: your mic could not be opened', 'Only the call audio is being transcribed.');
  else if (!info.system) notify('Meeting: call audio could not be captured', 'Only your mic is being transcribed.');
});

ipcMain.on('meeting:segment', (_e, { speaker, offsetMs, sampleRate, pcm, quiet }) => {
  if (!meeting || meeting.finished) return;
  const segment = { speaker, offsetMs, sampleRate, pcm: Buffer.from(pcm) };
  // Too quiet to transcribe: kept only as levels for the speaker-bleed check.
  if (quiet) meeting.session.addLevels(segment);
  else meeting.session.addSegment(segment);
});

ipcMain.on('meeting:ended', () => finishMeeting());

ipcMain.on('meeting:error', (_e, { message }) => {
  log('meeting: error —', message);
  notify('Meeting transcription failed', message);
  if (meeting) finishMeeting();
});

ipcMain.handle('meeting:toggle', () => { toggleMeeting(); return meeting?.phase || 'off'; });

// ---------------------------------------------------------------- pipeline

/**
 * Audio arrives roughly once a second and goes straight to disk, so neither
 * process holds more than a second of it however long the recording runs.
 */
ipcMain.on('capture:chunk', (_e, bytes) => {
  if (!recording?.isOpen()) return;
  try {
    recording.append(Buffer.from(bytes));
  } catch (err) {
    log('recording: append failed —', err.message);
  }
});

ipcMain.on('capture:result', async (_e, { sampleRate, sampleCount, peak, rms }) => {
  const durationMs = Date.now() - recordingStartedAt;
  const settings = store.settings();

  const file = recording?.finish();
  if (!file) {
    log('capture:result — no recording was open');
    hotkeys?.reset();
    setState('idle', { error: 'The recording was lost before it could be saved.', linger: 4000 });
    return;
  }
  log('capture:result —', `${(file.bytes / 1048576).toFixed(1)} MB on disk,`,
      `${file.durationSeconds.toFixed(1)}s @`, sampleRate, 'Hz | peak =',
      (peak ?? 0).toFixed(4), '| rms =', (rms ?? 0).toFixed(5));

  const result = await dictate({
    wavPath: file.path,
    durationSeconds: file.durationSeconds,
    settings,
  });
  if (result.command) log('command:', result.command);
  log(`transcribe [${result.engine || 'whisper'}] ->`, result.ok ? `ok in ${result.elapsedMs}ms: ${redact(result.text)}`
                                 : `error: ${result.error}`);

  if (!result.ok) {
    // Silence is a normal outcome and there is nothing in the audio worth
    // keeping. Anything else means the words are still only in this file, so
    // it goes into history as unfinished — visible, and transcribable later,
    // rather than a file the user has no way of knowing about.
    if (result.noSpeech) {
      recorderModule.discard(file.path);
    } else {
      addUnfinished({ startedAt: recordingStartedAt, durationMs, audioPath: file.path });
      log('recording kept as an unfinished history entry:', file.path);
      mainWindow?.webContents.send('history:changed');
    }

    hotkeys?.reset();
    setState('idle', { error: result.error, linger: 4000 });
    mainWindow?.webContents.send('toast', { kind: 'error', message: result.error });

    // The transcript is recoverable and the cause is fixable, so put the fix
    // in front of the user instead of leaving an error they have to research.
    // The audio is already saved as an unfinished entry above, waiting.
    if (result.setupRequired) showMainWindow('setup');
    return;
  }

  const fixedUp = applyWordFixesTracked(result.text, parseWordFixes(settings.wordFixes));
  result.text = fixedUp.text;

  // Written before delivery is attempted: a failed paste must never lose text.
  const entry = store.addEntry({
    id: crypto.randomUUID(),
    startedAt: new Date(recordingStartedAt).toISOString(),
    durationMs,
    text: result.text,
    // The words the word list put there, underlined in the history.
    ...(fixedUp.fixed.length ? { fixed: fixedUp.fixed } : {}),
    delivered: 'saved',
  });

  // The transcript is safely in history now, so the audio has done its job,
  // unless the user keeps recordings for checking a bad transcript later.
  if (settings.keepAudio) {
    const kept = recorderModule.keepCopy(file.path, keptRecordingsDir(), new Date(recordingStartedAt));
    log(kept ? `recording kept: ${kept}` : 'recording could not be kept');
  }
  recorderModule.discard(file.path);

  const delivery = settings.autoPaste
    ? await pasteIntoFocusedApp(result.text, () => hotkeys.paste())
    : copyToClipboard(result.text);

  store.updateEntry(entry.id, { delivered: delivery.mode });

  hotkeys?.reset();
  // Outlasts the HUD's own 1800ms dismissal so the "Pasted · N words"
  // confirmation is readable and gets to fade out rather than being cut off
  // when the window is hidden underneath it.
  setState('idle', {
    text: result.text,
    delivered: delivery.mode,
    elapsedMs: result.elapsedMs,
    linger: 2100,
  });
  mainWindow?.webContents.send('history:changed');
  if (!delivery.ok && delivery.error) {
    mainWindow?.webContents.send('toast', { kind: 'warn', message: delivery.error });
  }
});

ipcMain.on('capture:error', (_e, { message }) => {
  log('capture:error —', message);
  // A failed or silent capture has nothing worth recovering, so the file is
  // thrown away rather than offered back on the next launch.
  recording?.abort();
  hotkeys?.reset();
  setState('idle', { error: message, linger: 4000 });
  mainWindow?.webContents.send('toast', { kind: 'error', message });
});

ipcMain.on('capture:level', (_e, level) => {
  hud?.webContents.send('level', level);
});

// ---------------------------------------------------------------- recovery

function describeLength(seconds) {
  if (seconds < 90) return `${Math.round(seconds)} seconds`;
  const mins = Math.round(seconds / 60);
  return `${mins} minute${mins === 1 ? '' : 's'}`;
}

/**
 * Record audio that has no transcript yet as an ordinary history entry.
 *
 * Everything that was captured should be findable in one place. A recording
 * that failed or was interrupted is still something the user said, so it goes
 * in the list marked unfinished, holding the audio until it is transcribed.
 */
function addUnfinished({ startedAt, durationMs, audioPath }) {
  return store.addEntry({
    id: crypto.randomUUID(),
    startedAt: new Date(startedAt).toISOString(),
    durationMs,
    text: '',
    state: 'unfinished',
    audioPath,
    delivered: 'saved',
  });
}

/** Bring anything a crash or a forced quit left behind into history. */
function importOrphans() {
  const orphans = recorderModule.listOrphans({
    dir: recordingsDir,
    except: recording?.currentPath() ?? null,
  });
  if (orphans.length === 0) return [];

  const known = new Set(store.history().map((e) => e.audioPath).filter(Boolean));
  const added = [];
  for (const o of orphans) {
    if (known.has(o.path)) continue;
    added.push(addUnfinished({
      startedAt: o.startedAt,
      durationMs: Math.round(o.durationSeconds * 1000),
      audioPath: o.path,
    }));
  }
  if (added.length) log('recovery: imported', added.length, 'unfinished recording(s) into history');
  return added;
}

/**
 * Tell the window about it rather than putting a dialog in front of everything.
 * The renderer scrolls to the entry and marks it, so the notice leads somewhere
 * instead of just being dismissed.
 */
function announceRecovered(added) {
  if (!added.length) return;
  const seconds = added.reduce((n, e) => n + (e.durationMs || 0), 0) / 1000;
  const message = added.length === 1
    ? `Recovered ${describeLength(seconds)} of audio from earlier — it is in your history below.`
    : `Recovered ${added.length} unfinished recordings — they are in your history below.`;

  const send = () => {
    mainWindow?.webContents.send('history:changed');
    mainWindow?.webContents.send('recovered', { ids: added.map((e) => e.id), message });
  };
  if (mainWindow && !mainWindow.webContents.isLoading()) send();
  else mainWindow?.webContents.once('did-finish-load', send);
}

// ---------------------------------------------------------------- ipc api

/** Settings, plus which palette combo is actually registered (a fallback, or
 *  null when another app holds every choice), for the Settings note. */
const settingsView = (s = store.settings()) => ({ ...s, paletteShortcutActive: paletteShortcut });
ipcMain.handle('settings:get', () => settingsView());

ipcMain.handle('settings:set', (_e, patch) => {
  // The mode changes through language:set, which also starts or stops the engine.
  if ('languageMode' in patch) { patch = { ...patch }; delete patch.languageMode; }
  const next = store.updateSettings(patch);
  if ('combo' in patch) {
    const name = hotkeys?.setCombo(patch.combo);
    mainWindow?.webContents.send('toast', { kind: 'good', message: `Shortcut set to ${name}.` });
  }
  if ('launchAtLogin' in patch) {
    app.setLoginItemSettings({ openAtLogin: !!patch.launchAtLogin, args: ['--hidden'] });
  }
  if ('showIndicator' in patch) applyHudVisibility();
  // Turned on with an update already waiting: fetch it now rather than at the
  // next check, six hours away.
  if ('autoDownloadUpdates' in patch) updater.settingsChanged();
  // Clearing the saved position has to move the window too, otherwise
  // "Reset position" only forgets where the pill is rather than putting it
  // back somewhere the user can find it.
  if ('hudPosition' in patch && !patch.hudPosition && hud && !hud.isDestroyed()) {
    hudRest = defaultHudPosition(HUD_WIDTH.rest, HUD_HEIGHT);
    hudPlace(hudForm);
  }
  if ('paletteShortcut' in patch) {
    registerPaletteShortcut();
    trayMenuReady = null;
    updateTray();
  }
  return settingsView(next);
});

ipcMain.handle('history:get', () => store.history());
// Any audio held by a deleted entry goes with it. Leaving the file behind
// would bring the entry straight back as a recovery on the next launch.
ipcMain.handle('history:delete', (_e, id) => {
  const entry = store.history().find((x) => x.id === id);
  if (entry?.audioPath) recorderModule.discard(entry.audioPath);
  store.deleteEntry(id);
  return store.history();
});

ipcMain.handle('history:clear', () => {
  for (const e of store.history()) if (e.audioPath) recorderModule.discard(e.audioPath);
  store.clearHistory();
  return [];
});
ipcMain.handle('history:copy', (_e, text) => copyToClipboard(text));

/** Turn an unfinished entry into a real transcript, on demand. */
ipcMain.handle('history:transcribe', async (_e, id) => {
  const entry = store.history().find((x) => x.id === id);
  if (!entry?.audioPath) return { ok: false, error: 'That recording is no longer available.' };
  if (!fs.existsSync(entry.audioPath)) {
    store.updateEntry(id, { state: 'lost', audioPath: null });
    return { ok: false, error: 'The audio for that recording is missing.', history: store.history() };
  }

  retranscribing++;
  reportBusy();
  let result;
  try {
    result = await dictate({
      wavPath: entry.audioPath,
      durationSeconds: (entry.durationMs || 0) / 1000,
      settings: store.settings(),
    });
  } finally {
    retranscribing--;
    reportBusy();
  }
  log(`history:transcribe [${result.engine || 'whisper'}] ->`, result.ok ? `ok: ${redact(result.text)}` : `error: ${result.error}`);

  if (!result.ok) {
    // Left as unfinished on purpose: the audio is still the only copy.
    // Same reasoning as a live recording that cannot be transcribed — if the
    // reason is a missing component, show the screen that installs it.
    if (result.setupRequired) showMainWindow('setup');
    return { ok: false, error: result.error };
  }

  store.updateEntry(id, { text: result.text, state: 'done', audioPath: null });
  recorderModule.discard(entry.audioPath);
  return { ok: true, history: store.history() };
});

ipcMain.handle('record:toggle', () => { toggleRecording(); return state; });
ipcMain.handle('state:get', () => state);

ipcMain.handle('diagnostics', async () => {
  const settings = store.settings();
  const [whisperCli, yap, ffmpeg] = await Promise.all([
    locate('whisper-cli', settings.whisperPath),
    locate('yap', settings.yapPath),
    locate('ffmpeg', settings.ffmpegPath),
  ]);
  return {
    // The one that actually matters. yap is only ever a fallback, so listing
    // it first used to make a working install look broken.
    whisperCli,
    yap,
    ffmpeg,
    dataDir: store.dataDir(),
    hotkeyRegistered: hookOk,
    version: app.getVersion(),
    electron: process.versions.electron,
  };
});

ipcMain.handle('open:dataDir', () => shell.openPath(store.dataDir()));

// -------------------------------------------------------------------- hud

/**
 * Drag the pill.
 *
 * The window follows the real cursor, sampled here, rather than being nudged
 * by mousemove events from the renderer. The window moves out from under the
 * pointer as it goes, so once a drag outran the IPC round trip the cursor was
 * outside the window and no more mousemove arrived.
 *
 * The renderer only says when the drag starts and stops. Measured over a
 * synthetic 2.4-second drag, the offset between cursor and window origin held
 * at exactly its starting value for all 300 samples — the arithmetic here was
 * never the problem. What moved the pill was the window growing around it, so
 * the one thing that matters below is that every move restates the size.
 */
let hudDrag = null;

// ~120 Hz. The cost is one cheap syscall per tick, and anything slower is
// visible as the pill lagging behind the cursor.
const HUD_DRAG_INTERVAL_MS = 8;

/** Hold the pill inside the screen the pointer is on. Clamping against the
 *  display nearest the *window* instead let the reference flip to another
 *  monitor mid-drag and yank the pill across to it. */
function clampToCursorDisplay(cursor, x, y, w, h) {
  const area = (screen.getDisplayNearestPoint(cursor) || screen.getPrimaryDisplay()).workArea;
  return {
    x: Math.round(Math.min(Math.max(x, area.x), area.x + area.width - w)),
    y: Math.round(Math.min(Math.max(y, area.y), area.y + area.height - h)),
  };
}

function stopHudDrag() {
  if (!hudDrag) return;
  clearInterval(hudDrag.timer);
  hudDrag = null;
}

// Nobody drags the pill for a solid minute. This is a dead-man's switch: the
// drag is ended by the renderer, and if the renderer dies mid-drag the window
// would otherwise follow the cursor around the screen forever.
const HUD_DRAG_MAX_MS = 60_000;

function tickHudDrag() {
  if (!hudDrag || !hud || hud.isDestroyed()) return stopHudDrag();
  if (Date.now() - hudDrag.startedAt > HUD_DRAG_MAX_MS) {
    log('hud: drag abandoned after', HUD_DRAG_MAX_MS, 'ms');
    const b = hud.getBounds();
    stopHudDrag();
    store.updateSettings({ hudPosition: { x: b.x, y: b.y } });
    return;
  }

  const cursor = screen.getCursorScreenPoint();
  const at = clampToCursorDisplay(
    cursor,
    cursor.x - hudDrag.dx,
    cursor.y - hudDrag.dy,
    HUD_WIDTH[hudDrag.form],
    HUD_HEIGHT
  );

  if (at.x === hudDrag.last.x && at.y === hudDrag.last.y) return;
  hudDrag.last = at;
  // setBounds with the size stated, never setPosition. setPosition reads the
  // current bounds back and re-applies them, and on a 150% display that read
  // returns a rectangle one pixel larger than the one that was set — so it
  // grew the window a pixel per call, 125 times a second, while dragging.
  hud.setBounds(hudBoundsAt(at.x, at.y, hudDrag.form));

  // Every so often, check the window actually went where it was put. The
  // previous version of this bug was invisible for months because nothing
  // ever compared the two; a drifting pill is a subjective complaint until
  // there is a number in the log saying how far off it was, and by then the
  // user has given up describing it.
  hudDrag.ticks = (hudDrag.ticks || 0) + 1;
  if (!hudDrag.warned && hudDrag.ticks % 32 === 0) {
    const got = hud.getBounds();
    if (Math.abs(got.x - at.x) > 2 || Math.abs(got.y - at.y) > 2 ||
        hudIsInflated(got, hudDrag.form)) {
      hudDrag.warned = true;
      log('hud: DRAG DIVERGENCE — asked',
          `${at.x},${at.y} ${HUD_WIDTH[hudDrag.form]}x${HUD_HEIGHT}`,
          'got', `${got.x},${got.y} ${got.width}x${got.height}`);
    }
  }
}

ipcMain.on('hud:drag-start', () => {
  if (!hud || hud.isDestroyed()) return;
  if (process.env.YAPANESE_HUD_TRACE) log('hud: drag-start');
  stopHudDrag();
  const cursor = screen.getCursorScreenPoint();
  const b = hud.getBounds();
  hudDrag = {
    dx: cursor.x - b.x,
    dy: cursor.y - b.y,
    form: hudForm,
    last: { x: b.x, y: b.y },
    startedAt: Date.now(),
    timer: setInterval(tickHudDrag, HUD_DRAG_INTERVAL_MS),
  };
});

ipcMain.on('hud:drag-end', () => {
  if (!hudDrag) return;
  const form = hudDrag.form;
  stopHudDrag();
  if (!hud || hud.isDestroyed()) return;
  const b = hud.getBounds();
  // Stored as the resting badge's position whatever form was being dragged,
  // so there is only ever one remembered place and the two forms cannot
  // disagree about where the pill lives.
  hudRest = { x: hudRestXFrom(form, b.x), y: b.y };
  store.updateSettings({ hudPosition: hudRest });
  // The size is logged as well as the position. It should never change within
  // a form, and the one time it did, it did so silently for months.
  log('hud: moved to', `${hudRest.x},${hudRest.y}`,
      `(${form} form, window ${b.width}x${b.height})`);
});

/**
 * The renderer selecting one of the two forms.
 *
 * It sends a name, never a measurement. That distinction is the whole reason
 * the width is allowed to change again: the main process maps the name onto a
 * constant, so there is no value here that can be read back, rounded up, and
 * fed in again.
 *
 * Ordering is the renderer's job — it grows the window before widening the
 * pill, and narrows the pill before shrinking the window, so the pill is never
 * drawn wider than the window holding it.
 */
ipcMain.on('hud:form', (_e, form) => {
  if (!hudGeometry.FORMS.includes(form)) return;
  if (form === hudForm) return;
  hudPlace(form);
});

// Click-through everywhere except the pill itself, so an always-on-screen
// indicator does not eat clicks meant for whatever is behind it.
ipcMain.on('hud:interactive', (_e, on) => {
  if (!hud || hud.isDestroyed()) return;
  if (process.env.YAPANESE_HUD_TRACE) log('hud: interactive =', on);
  // Never while dragging. Making the window transparent to the mouse
  // mid-drag hands the pointer to whatever is underneath and abandons the
  // pill wherever it happened to be.
  if (hudDrag && !on) return;
  hud.setIgnoreMouseEvents(!on, { forward: true });
});

/** The renderer has finished showing a result and gone back to idle. */
ipcMain.on('hud:settled', () => applyHudVisibility());

// ----------------------------------------------------------------- updates

/** Tracked so the tray can offer the update and the window can show it even
 *  if it was closed when the news arrived. */
let updateStatus = { state: 'idle' };

function onUpdateStatus(next) {
  const wasOffering = updateStatus.state === 'available' || updateStatus.state === 'ready';
  updateStatus = next;
  mainWindow?.webContents.send('update:status', next);
  const offering = next.state === 'available' || next.state === 'ready';
  // The tray menu only changes shape when there is or is not something to
  // offer, so it is left alone through every download progress event.
  if (offering !== wasOffering) {
    trayMenuReady = null;
    updateTray();
  }
}

ipcMain.handle('update:get', () => updateStatus);
ipcMain.handle('update:check', () => updater.check({ silent: false }));
ipcMain.handle('update:download', () => updater.download({ requested: true }));
ipcMain.handle('update:install', () => updater.install());

/** Clicking the pill opens the transcript it is telling you about. */
// ------------------------------------------------------------ language mode

const languageMode = () => (MODES.includes(store.settings().languageMode) ? store.settings().languageMode : 'en');

// Qwen's model alone is 2.5 GB; the llama runtime is extra. The runtime's size
// depends on the GPU, which is detected once, so until then assume the small one.
let llamaBytes = setup.RUNTIMES.llama.cpu.reduce((n, a) => n + a.bytes, 0);

function qwenDownloadBytes() {
  const p = setup.paths();
  const modelThere = fs.existsSync(p.qwenModel) && fs.existsSync(p.qwenMmproj);
  const runtimeThere = fs.existsSync(path.join(p.llamaDir, 'llama-server.exe'));
  return (modelThere ? 0 : setup.MODELS.qwen.bytes) + (runtimeThere ? 0 : llamaBytes);
}

function sendLanguageState(st) {
  hud?.webContents.send('language:state', st);
  mainWindow?.webContents.send('language:state', st);
  if (meetingPanel && !meetingPanel.isDestroyed()) meetingPanel.webContents.send('language:state', st);
}

let languageController = null;
function language() {
  if (!languageController) {
    setup.runtimeAssets().then((a) => { llamaBytes = a.reduce((n, x) => n + x.bytes, 0); }).catch(() => {});
    languageController = createLanguageController({
      getMode: languageMode,
      saveMode: (mode) => store.updateSettings({ languageMode: mode }),
      installed: () => setup.installed(),
      downloadTotal: qwenDownloadBytes,
      // The Thai engine for the current mode: OpenThai when installed, else Qwen.
      startQwen: () => {
        const id = pickEngine({ languageMode: languageMode(), installed: setup.installed() });
        if (id === 'openthai' || id === 'qwen') engines().warm(id);
      },
      stopQwen: () => Promise.all([engines().release('qwen'), engines().release('openthai')]),
      warmEnglish: () => engines().warm(), // back from Thai: bring Parakeet up before the first dictation
      // A Thai download waits for the slot (e.g. a background Parakeet
      // download) rather than failing the user's switch.
      runInstall: (opts, onProgress, signal) => withInstallSlot((controller) => {
        // Switching back to English aborts this download. It may still be
        // waiting for the slot: then it never starts.
        if (signal?.aborted) return { ok: false, error: 'cancelled' };
        signal?.addEventListener('abort', () => controller.abort(), { once: true });
        return setup.install(opts, { signal: controller.signal, onLog: log, onProgress });
      }),
      notify: (kind, message) => tellUser(kind, message),
      log,
      broadcast: sendLanguageState,
      onChange: () => { trayMenuReady = null; updateTray(); },
    });
  }
  return languageController;
}

ipcMain.handle('language:get', () => language().state());
ipcMain.handle('language:set', (_e, mode, opts) => askThai(language().set(mode, opts)));
ipcMain.handle('language:toggle', (_e, which) => askThai(language().toggle(which)));   // the EN / TH chips
ipcMain.handle('language:cycle', () => askThai(language().cycle()));                   // the HUD badge

ipcMain.on('hud:open', () => showMainWindow('history'));

// ------------------------------------------------------------------ setup

/** The install in flight, so the Cancel button has something to pull. */
let installing = null;
let installingDone = Promise.resolve();

/** Run `fn` holding the one install slot, waiting its turn if another
 *  install (say the background Parakeet download) has it. Setting the slot
 *  straight after the wait, with no await between, is what keeps two waiters
 *  from both getting it. */
async function withInstallSlot(fn) {
  while (installing) await installingDone;
  const controller = new AbortController();
  let release;
  installing = controller;
  installingDone = new Promise((r) => { release = r; });
  reportBusy();
  try { return await fn(controller); }
  finally { installing = null; reportBusy(); release(); }
}

// Goes through refreshReadiness so that prerequisites installed by hand,
// while the app was already running, lift the gate on the next look.
ipcMain.handle('setup:inspect', () => refreshReadiness());

ipcMain.handle('setup:install', async (_e, choice) => {
  if (installing) return { ok: false, error: 'An install is already running.' };

  const out = await withInstallSlot(async (controller) => {
    const res = await setup.install(choice, {
      signal: controller.signal,
      onLog: (line) => log(line),
      onProgress: (p) => mainWindow?.webContents.send('setup:progress', p),
    });
    // The renderer re-reads the truth from disk rather than trusting the
    // result it was just handed: a partial install has to show as partial.
    // This is also what lifts the recording gate, so a finished setup works
    // immediately instead of needing a restart.
    return { ...res, state: await refreshReadiness() };
  });
  // A first-run install used to leave Parakeet and Thai mode until the next
  // launch. The slot is free now, so they can start at once.
  if (out.ok !== false && out.state?.ready) startEngines();
  return out;
});

// Parakeet is the preferred English engine but never a requirement: Whisper
// serves until it arrives. Fetched quietly at launch, never prompting and never
// blocking. It takes the same `installing` slot as a user-run install, so the
// two cannot write the same .partial and the updater sees the app as busy.
function ensureParakeet() {
  if (installing || setup.installed().parakeet) return;
  log('parakeet: downloading the English model in the background');
  withInstallSlot((controller) => setup.install({ extras: ['parakeet'] }, { signal: controller.signal, onLog: log }))
    .then((res) => {
      log('parakeet: download', res?.ok === false ? `failed — ${res.error}` : 'done');
      // Warm it now so the first dictation after a late install is not cold.
      if (res?.ok !== false && languageMode() === 'en') engines().warm();
    })
    .catch((err) => log('parakeet: download failed —', err.message));
}

/** Everything the speech engines need once setup is complete: the background
 *  Parakeet download, Parakeet's model load (English mode only: it is about
 *  1 GB of RAM Thai mode does not use), and Thai mode's Qwen or its
 *  unfinished download. Safe to call again. */
function startEngines() {
  ensureParakeet();
  if (languageMode() === 'en') engines().warm();
  language().resume();
}

ipcMain.handle('setup:cancel', () => {
  installing?.abort();
  return { ok: true };
});

// ---------------------------------------------------------------- lifecycle

// Windows identifies an app by this string rather than by its executable, and
// it is what makes notifications and taskbar grouping say Yapanese.
//
// Claimed only when we are actually the installed app: the id is meant to
// resolve to a Start Menu shortcut, which exists only after installation, and
// a dev instance should not claim the identity of the installed one.
//
// Windows draws the taskbar button and notifications from the Start Menu
// shortcut carrying this id, not from the window icon. The installer writes
// that shortcut for the installed app. Must match build.appId.
if (app.isPackaged) app.setAppUserModelId('dev.yapanese.app');
// Running from source: its own id, so it is not mistaken for the installed
// copy, and its own shortcut with the Yapanese icon. Without that shortcut
// Windows falls back to one pointing at electron.exe and shows the Electron
// logo in the taskbar and on notifications.
else {
  app.setAppUserModelId('dev.yapanese.app.test');
  if (process.platform === 'win32') brandTestCopyShortcut();
}

function brandTestCopyShortcut() {
  try {
    const startMenuDir = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    const existing = [];
    for (const name of fs.readdirSync(startMenuDir)) {
      if (!name.toLowerCase().endsWith('.lnk')) continue;
      const file = path.join(startMenuDir, name);
      try {
        const s = shell.readShortcutLink(file);
        existing.push({ file, target: s.target, icon: s.icon, appUserModelId: s.appUserModelId });
      } catch { /* not a readable shortcut */ }
    }
    const repoDir = path.join(__dirname, '..', '..');
    const ops = planTestCopyShortcuts({
      startMenuDir, existing, electronExe: process.execPath, repoDir,
      icon: path.join(repoDir, 'assets', 'icon.ico'), appId: 'dev.yapanese.app.test',
    });
    for (const o of ops) shell.writeShortcutLink(o.file, o.op, o.options);
  } catch (err) {
    console.error('test copy shortcut:', err.message);
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());

  app.whenReady().then(async () => {
    resetLog();
    log('app ready — log at', LOG_FILE);

    recordingsDir = path.join(app.getPath('userData'), 'recordings');
    recording = recorderModule.create({ dir: recordingsDir });

    // Instrumentation: record every permission the renderers ask for, so a
    // silent denial shows up in the log rather than as "nothing happened".
    const { session } = require('electron');
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
      const granted = permission === 'media' || permission === 'audioCapture';
      log('permission requested:', permission, '->', granted ? 'granted' : 'denied');
      callback(granted);
    });
    // Meeting mode asks for the screen only to get Windows loopback audio —
    // what the computer is playing, i.e. the other people on the call.
    session.defaultSession.setDisplayMediaRequestHandler((_req, callback) => {
      desktopCapturer.getSources({ types: ['screen'] })
        .then((sources) => callback({ video: sources[0], audio: 'loopback' }))
        .catch((err) => { log('meeting: no screen source —', err.message); callback({}); });
    });
    session.defaultSession.setPermissionCheckHandler((wc, permission) =>
      permission === 'media' || permission === 'audioCapture');

    createMainWindow();
    createHud();
    buildTray();

    registerMeetingShortcut();
    registerPaletteShortcut();
    // Test affordance: opens the palette once, without touching the keyboard.
    if (process.env.YAPANESE_PALETTE_SMOKE) setTimeout(openPalette, 3000);
    // Fetch the voiceprint model ahead of the first meeting rather than during it.
    setTimeout(() => { if (ready) ensureVoices(); }, 5000);
    trayMenuReady = null;   // rebuild so the menu shows the shortcut
    updateTray();

    // The pill is meant to be there before the first shortcut is pressed —
    // its job is to tell you the app is alive and listening, which it cannot
    // do if it only appears once you have already started talking.
    hud.webContents.once('did-finish-load', () => {
      applyHudVisibility();
      // Readiness is settled below, possibly before this window exists to
      // hear about it, so it is repeated once there is somebody listening.
      hud.webContents.send('readiness', { ready });
    });

    // Nothing here can transcribe without whisper.cpp and a model, and the
    // installer deliberately does not carry either. Finding that out on the
    // first attempt to dictate — after the user has already spoken — is the
    // worst possible moment, so it is settled at launch instead.
    const state0 = await refreshReadiness();
    log('setup:', state0.ready ? 'ready' : 'incomplete',
        '| engine =', state0.engine.kind || 'missing',
        '| models =', state0.models.filter((m) => m.installed).map((m) => m.id).join(',') || 'none');

    // Launched by Windows at login, or by the user from the Start menu.
    // Shown before the hook is awaited: starting the hook process is quick,
    // but the window must not be held hostage to it if it ever is not.
    //
    // A machine that cannot transcribe yet opens on setup whatever it was
    // asked for — including at login, because starting hidden and silently
    // broken is how a user ends up thinking the app does not work.
    //
    // Coming back from an update leaves the screen as it was: in the tray if
    // nobody asked for it or the window was closed, and without taking focus
    // if the user has moved on to something else.
    const comeBack = updater.consumeQuietRelaunch();
    if (comeBack) log('startup: back from an update,', comeBack);
    if (updater.consumeUpdatedFrom()) updateNews = `Updated to Yapanese ${app.getVersion()}.`;
    rotateLog(path.join(app.getPath('userData'), 'llama-server.log')); // it only ever grew
    if (state0.ready) startEngines();
    if (!state0.ready) showMainWindow('setup');
    else if (!process.argv.includes('--hidden') && comeBack !== 'tray') showMainWindow('history', { focus: comeBack !== 'beside' });

    // Test hook (tools/test-meeting-e2e.js): run a meeting for N seconds.
    const testSeconds = Number(process.env.YAPANESE_MEETING_TEST_SECONDS || 0);
    if (testSeconds > 0 && state0.ready) {
      startMeeting();
      setTimeout(stopMeeting, testSeconds * 1000);
    }

    const res = await setupHotkeys();
    if (!res.ok) {
      // The window may already have finished loading by now, in which case
      // waiting for did-finish-load would swallow the warning entirely.
      const warn = () => mainWindow?.webContents.send('toast', {
        kind: 'error',
        message: `The keyboard hook could not start (${res.error}). Hotkeys are unavailable — use the Record button.`,
      });
      if (mainWindow && !mainWindow.webContents.isLoading()) warn();
      else mainWindow?.webContents.once('did-finish-load', warn);
    }

    // Last, so a leftover recording never delays the app becoming usable.
    try { announceRecovered(importOrphans()); }
    catch (err) { log('recovery: failed —', err.message); }

    updater.start({
      onStatus: onUpdateStatus,
      log,
      autoDownload: () => !!store.settings().autoDownloadUpdates,
      windowState: () => (!mainWindow?.isVisible() || mainWindow.isMinimized() ? 'hidden' : mainWindow.isFocused() ? 'focused' : 'visible'),
    });
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    stopHudDrag();
    updater.stop();
    hotkeys?.stop();
    engineManager?.close().catch(() => {});
    // Quitting mid-recording keeps the audio and closes the file properly, so
    // it comes back as a clean recovery rather than a repaired one.
    if (recording?.isOpen()) {
      const left = recording.finish();
      log('quit while recording —', `${left.durationSeconds.toFixed(0)}s kept at`, left.path);
    }
  });
  app.on('window-all-closed', (e) => e.preventDefault()); // tray app: stay alive
}
