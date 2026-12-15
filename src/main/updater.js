'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const restartScheduler = require('./restart-scheduler');
const quietRelaunch = require('./quiet-relaunch');

/**
 * Updates.
 *
 * Most people using this will never visit the repository, will not find out
 * that a bug they hit was fixed a week ago, and should not have to. So the app
 * asks GitHub whether there is a newer release, tells the user in one
 * sentence, and does the rest on one click.
 *
 * Nothing is downloaded without being asked for, unless the user has turned
 * on background downloads in Settings. An app that quietly pulls a hundred
 * megabytes over somebody's tethered connection has made a decision that was
 * not its to make — and this one is otherwise scrupulous about not touching
 * the network. Off by default for that reason.
 *
 * Pressing Update is the only click there is: it downloads, then restarts as
 * soon as nothing is being said. One downloaded in the background waits for
 * half a minute of not being used instead. Neither ever cuts off a dictation.
 *
 * Every state change is reported through `onStatus`, and the shape is always
 * the same: `{ state, version?, percent?, soon?, error? }`.
 *
 *   idle          nothing known yet
 *   checking      asking GitHub
 *   none          this is the newest release
 *   available     a newer release exists, waiting for the user to say yes
 *   downloading   fetching it, `percent` is 0-100
 *   ready         downloaded and verified, needs a restart to apply; `soon`
 *                 when that restart was asked for and is seconds away
 *   error         the check or the download failed, `error` says how
 */

// Long enough that a machine left running for a week still notices, short
// enough to be pointless to think about. The check is a single small request.
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

// Not at the instant of launch: the first seconds belong to the window
// appearing and the keyboard hook starting.
const FIRST_CHECK_DELAY_MS = 12_000;

let updater = null;
let status = { state: 'idle' };
let report = () => {};
let logLine = () => {};
let timer = null;
let autoDownload = () => false;
let restarter = null;
let relaunch = null;
let windowState = () => 'hidden';

// The user pressed Update for the download in hand, rather than it having
// started in the background.
let requested = false;

// An installer that will not start is not retried forever in the background;
// "Restart now" still works after this many.
const MAX_AUTO_ATTEMPTS = 3;
let autoAttempts = 0;

function set(next) {
  status = next;
  report(status);
}

/**
 * electron-updater only makes sense against an installed build. Run from
 * source there is no installer to replace, and asking it to try produces a
 * confusing error about a missing app-update.yml rather than a no-op.
 */
function supported() {
  return app.isPackaged;
}

function attach() {
  if (updater) return updater;
  const { autoUpdater } = require('electron-updater');
  updater = autoUpdater;

  // Both off: electron-updater's own versions of these would download
  // regardless of the setting and install on quit mid-whatever. Downloading
  // is decided by maybeAutoDownload() and installing by the restart
  // scheduler, which waits for the app to be idle.
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  // Only what explains a slow update: the size, and why a small one turned
  // into the whole installer. That fallback used to be silent.
  const firstLine = (m) => String(m?.message || m).split(/\r?\n/)[0];
  updater.logger = {
    info: (m) => { if (/^Full: /.test(String(m))) logLine('update:', firstLine(m)); },
    warn: () => {},
    error: (m) => logLine('update: problem —', firstLine(m)),
  };

  updater.on('error', (err) => {
    // A failed check is not worth interrupting anyone over — no network, a
    // rate limit, GitHub having a bad afternoon. It is recorded and the next
    // check tries again.
    logLine('update: error —', err?.message || String(err));
    requested = false;
    set({ state: 'error', error: err?.message || 'Could not reach the update server.' });
  });

  updater.on('checking-for-update', () => set({ state: 'checking' }));

  updater.on('update-available', (info) => {
    logLine('update: available —', info.version);
    set({ state: 'available', version: info.version, notes: releaseNotes(info) });
    maybeAutoDownload();
  });

  updater.on('update-not-available', () => set({ state: 'none' }));

  updater.on('download-progress', (p) => {
    set({ state: 'downloading', version: status.version, percent: Math.round(p.percent) });
  });

  updater.on('update-downloaded', (info) => {
    logLine('update: downloaded —', info.version);
    const wait = requested ? restartScheduler.SOON_MS : restartScheduler.IDLE_MS;
    set({ state: 'ready', version: info.version, notes: releaseNotes(info), soon: requested });
    logLine('update: will restart after', wait / 1000, 's idle');
    autoAttempts = 0;
    restarter?.arm(wait);
  });

  return updater;
}

/**
 * GitHub release bodies are markdown and can be pages long. The prompt wants
 * a sentence, so this takes the first real line and leaves the rest to the
 * "what changed" link.
 */
function releaseNotes(info) {
  const raw = typeof info?.releaseNotes === 'string' ? info.releaseNotes : '';
  if (!raw) return '';
  const firstLine = raw
    .replace(/<[^>]+>/g, ' ')
    .split(/\r?\n/)
    .map((l) => l.replace(/^[\s*#>-]+/, '').trim())
    .find((l) => l.length > 0) || '';
  return firstLine.length > 160 ? `${firstLine.slice(0, 158)}…` : firstLine;
}

/**
 * The one place the background-download setting is applied. Read at the
 * moment it matters, so switching it takes effect without a restart.
 */
function maybeAutoDownload() {
  if (status.state !== 'available' || !autoDownload()) return;
  logLine('update: downloading in the background');
  download();
}

async function check({ silent = true } = {}) {
  if (!supported()) {
    set({ state: 'none', unsupported: true });
    return status;
  }
  // Asking again with one already fetched moves the status off "ready", and
  // the waiting restart would then refuse to run.
  if (status.state === 'ready' || status.state === 'downloading') return status;
  try {
    await attach().checkForUpdates();
  } catch (err) {
    logLine('update: check failed —', err?.message || String(err));
    if (!silent) set({ state: 'error', error: err?.message || 'Could not check for updates.' });
  }
  return status;
}

/**
 * Makes sure an update is compared against the version actually installed.
 *
 * electron-updater fetches only what changed by comparing two block maps, and
 * takes the old one from its cache. That one describes the last installer
 * DOWNLOADED, while the installer it patches is the last one INSTALLED. Skip a
 * version, or install one by hand, and they differ: the patch fails its
 * checksum and the whole installer is fetched, 106 MB instead of 1.5. With the
 * cached map gone it gets the right one from the release of this version.
 */
async function dropCachedBlockMap() {
  try {
    const { cacheDir } = await attach().getOrCreateDownloadHelper();
    fs.rmSync(path.join(cacheDir, 'current.blockmap'), { force: true });
  } catch (err) {
    logLine('update: could not clear the old block map —', err?.message || String(err));
  }
}

/** `requested`: the user pressed Update, so restart once it is here. */
async function download({ requested: asked = false } = {}) {
  if (!supported()) return { ok: false, error: 'Updates only apply to an installed copy.' };
  if (asked) requested = true;
  // A background download may already be under way when the button is
  // pressed, or be done.
  if (status.state === 'downloading' || status.state === 'ready') return { ok: true };
  try {
    set({ state: 'downloading', version: status.version, percent: 0 });
    await dropCachedBlockMap();
    await attach().downloadUpdate();
    return { ok: true };
  } catch (err) {
    const message = err?.message || 'The update could not be downloaded.';
    logLine('update: download failed —', message);
    requested = false;
    set({ state: 'error', error: message });
    return { ok: false, error: message };
  }
}

/**
 * Restart into the new version.
 *
 * `isSilent: true` skips the installer's wizard: either the user pressed
 * Update or "Restart now", or they left the app idle with an update waiting,
 * which the update bar says will install it. The second argument reopens the
 * app afterwards. `comeBack` is how: 'front', or one of quiet-relaunch's, so
 * that a restart nobody is watching does not open a window over their work.
 */
function install({ comeBack = 'front', automatic = false } = {}) {
  if (!supported() || status.state !== 'ready') return { ok: false };
  logLine('update: installing', status.version, automatic ? '(automatic)' : '');
  restarter?.disarm();
  if (comeBack !== 'front') relaunch?.mark(comeBack);
  app.isQuitting = true;
  setImmediate(() => {
    try {
      attach().quitAndInstall(true, true);
    } catch (err) {
      // Still running, so nothing about quitting may linger: the window's
      // close button would quit the app instead of hiding it to the tray.
      logLine('update: install failed —', err?.message || String(err));
      app.isQuitting = false;
      relaunch?.clear();
      // Whoever is waiting gets the button back rather than a promise.
      requested = false;
      set({ ...status, soon: false });
      if (automatic && autoAttempts < MAX_AUTO_ATTEMPTS) restarter?.arm();
    }
  });
  return { ok: true };
}

/**
 * `autoDownload` reads the setting. `windowState` says whether the main window
 * is 'focused', 'visible' or 'hidden'. `setTimer`/`clearTimer` exist for tests.
 * Busy and idle are reported separately, through setBusy(), as they change.
 */
function start({ onStatus, log, autoDownload: shouldAutoDownload, windowState: readWindow, setTimer, clearTimer }) {
  report = onStatus || (() => {});
  logLine = log || (() => {});
  if (shouldAutoDownload) autoDownload = shouldAutoDownload;
  if (readWindow) windowState = readWindow;

  if (!supported()) {
    logLine('update: skipped — not a packaged build');
    return;
  }

  relaunch = quietRelaunch.create({ file: quietRelaunchFile() });
  restarter = restartScheduler.create({
    restart: () => {
      autoAttempts++;
      logLine('update: idle, restarting into', status.version);
      // Asked for: leave the screen as it was. Otherwise nobody is expecting it.
      const view = requested ? windowState() : 'hidden';
      install({ automatic: true, comeBack: view === 'focused' ? 'front' : view === 'visible' ? 'beside' : 'tray' });
    },
    ...(setTimer && { setTimer }),
    ...(clearTimer && { clearTimer }),
  });
  setTimeout(() => check(), FIRST_CHECK_DELAY_MS);
  timer = setInterval(() => {
    // Nothing to look for once one is already downloaded and waiting.
    if (status.state === 'ready' || status.state === 'downloading') return;
    check();
  }, CHECK_INTERVAL_MS);
}

function quietRelaunchFile() {
  return path.join(app.getPath('userData'), 'relaunch-quietly');
}

/**
 * How this launch should come back from an update: 'tray', 'beside' (shown
 * without focus), or false for an ordinary launch. Read once, at startup;
 * works before start() has run.
 */
function consumeQuietRelaunch() {
  return quietRelaunch.create({ file: quietRelaunchFile() }).consume();
}

/** The version that ran before this one, the first time a new one runs; else
 *  null. Read once, at startup. */
function consumeUpdatedFrom() {
  if (!supported()) return null;
  const file = path.join(app.getPath('userData'), 'last-version');
  let before = null;
  try { before = fs.readFileSync(file, 'utf8').trim() || null; } catch {}
  if (before === app.getVersion()) return null;
  try { fs.writeFileSync(file, app.getVersion()); } catch {}
  return before;
}

/** Called by main whenever a dictation, a model install or a
 *  re-transcription starts or finishes. */
function setBusy(busy) {
  restarter?.setBusy(busy);
}

function stop() {
  clearInterval(timer);
  timer = null;
  restarter?.disarm();
}

module.exports = {
  start, stop, check, download, install, setBusy, consumeQuietRelaunch, consumeUpdatedFrom,
  settingsChanged: maybeAutoDownload,
  current: () => status,
};
