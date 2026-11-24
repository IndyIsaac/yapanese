'use strict';

const { nextModeState, MODES } = require('./index');

const DOWNLOADING = "Thai mode is downloading (2.5 GB). Using the standard model until it's ready.";
const PROGRESS_EVERY_MS = 250;   // at most 4 progress broadcasts a second

/**
 * The language-mode switch. Electron-free: everything it touches is injected.
 *
 *   state() -> { mode, installed, downloading: null | { received, total }, error }
 *   set(mode)  the user's choice (tray, panel, settings, pill)
 *   resume()   at launch: warm Qwen, or pick up a download that never finished
 *
 * `installed` means Thai mode is ready (Qwen model and runtime on disk). A
 * failed download leaves the mode saved and the engine on Whisper, with the
 * reason in `error`; asking for Thai again, or the next launch, tries again.
 * Switching to English mid-download aborts it (it is 3 GB nobody asked for
 * any more): files already verified and moved into place stay, the file in
 * progress restarts next time, and there is no error to show for it. Asking
 * for Thai again before the aborted run has stopped starts a fresh one when
 * it has.
 */
function createLanguageController({
  getMode, saveMode, installed, downloadTotal = () => 0,
  startQwen = () => {}, stopQwen = () => {}, warmEnglish = () => {}, runInstall,
  notify = () => {}, log = () => {}, broadcast = () => {}, onChange = () => {}, now = Date.now,
}) {
  let downloading = null;
  let abortCtl = null;
  let aborted = false;   // the run in flight was aborted by a switch to English
  let error = null;
  let steps = {};
  let lastProgress = -Infinity;

  const mode = () => (getMode() === 'th-en' ? 'th-en' : 'en');
  const ready = () => !!(installed() || {}).qwen;

  function state() {
    return { mode: mode(), installed: ready(), downloading: downloading ? { ...downloading } : null, error };
  }
  /** `tick` is a progress update: it goes to the windows but not to onChange,
   *  which rebuilds the tray menu and must not do that four times a second. */
  function changed({ tick = false } = {}) {
    try { broadcast(state()); } catch (err) { log('language: broadcast failed —', err.message); }
    if (!tick) { try { onChange(); } catch {} }
  }
  const safe = (fn, what) => { try { return fn(); } catch (err) { log(`language: ${what} failed —`, err.message); } };

  function onProgress(p) {
    if (!downloading || !p) return;
    const st = steps[p.id] || (steps[p.id] = { received: 0, total: 0 });
    if (p.total) st.total = p.total;
    if (p.phase === 'download') st.received = p.received;
    else if (p.phase === 'done') st.received = st.total;
    else return;
    const received = Object.values(steps).reduce((n, x) => n + x.received, 0);
    downloading = { received: Math.min(received, downloading.total), total: downloading.total };
    const t = now();
    if (t - lastProgress >= PROGRESS_EVERY_MS) { lastProgress = t; changed({ tick: true }); }
  }

  function finish(res) {
    const wasAborted = aborted;
    downloading = null;
    abortCtl = null;
    aborted = false;
    steps = {};
    if (wasAborted && !(res && res.ok && ready()) && (!res || !res.error || /cancel|abort/i.test(res.error))) {
      log('language: Thai download aborted (switched to English)');
      error = null;
      // Thai was asked for again while the old run was stopping.
      if (mode() === 'th-en') { startDownload({ quiet: true }); changed(); return; }
    } else if (res && res.ok && ready()) {
      error = null;
      log('language: Thai model installed');
      if (mode() === 'th-en') safe(startQwen, 'starting Qwen');
    } else {
      error = (res && res.error) || 'the Thai model files are missing after the download';
      log('language: Thai download failed —', error);
      // A cancel (the Setup screen's button) or a switch back to English is not
      // news; a real failure while Thai is wanted is. The error is recorded either way.
      const cancelled = /cancel|abort/i.test(error);
      if (!cancelled && mode() === 'th-en') notify('error', `Thai mode could not finish downloading (${error}). Using the standard model. Turn Thai mode on again to retry.`);
    }
    changed();
  }

  function startDownload({ quiet = false } = {}) {
    if (downloading) return;
    downloading = { received: 0, total: downloadTotal() };
    abortCtl = new AbortController();
    aborted = false;
    steps = {};
    error = null;
    if (!quiet) notify('warn', DOWNLOADING);
    let run;
    try { run = Promise.resolve(runInstall({ extras: ['qwen'] }, onProgress, abortCtl.signal)); }
    catch (err) { run = Promise.reject(err); }
    run.then(finish, (err) => finish({ ok: false, error: err.message }));
  }

  function set(requested) {
    if (!MODES.includes(requested)) return state();
    const next = nextModeState(mode(), requested, installed(), { downloading: !!downloading });
    if (requested !== mode()) saveMode(next.mode);
    if (next.stopQwen) safe(stopQwen, 'stopping Qwen');
    if (next.stopQwen) safe(warmEnglish, 'warming the English engine');
    if (next.mode === 'en' && downloading && !aborted) {
      aborted = true;
      safe(() => abortCtl.abort(), 'aborting the download');
    }
    if (next.mode === 'th-en') {
      if (next.download) startDownload();
      else if (!downloading && ready()) safe(startQwen, 'starting Qwen');
    }
    changed();
    return state();
  }

  function resume() {
    if (mode() !== 'th-en') return;
    if (ready()) safe(startQwen, 'starting Qwen');
    else if (!error && !downloading) { startDownload({ quiet: true }); changed(); }
  }

  return { state, set, resume };
}

module.exports = { createLanguageController };
