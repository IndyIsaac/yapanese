'use strict';

const { nextModeState, toggleMode, cycleMode, MODES } = require('./index');

const DOWNLOADING = "Thai mode is downloading (2.5 GB). Using the standard model until it's ready.";
const PROGRESS_EVERY_MS = 250;   // at most 4 progress broadcasts a second

/**
 * The language-mode switch. Electron-free: everything it touches is injected.
 *
 *   state() -> { mode, installed, downloading: null | { received, total }, error }
 *   set(mode)  the user's choice (tray): 'en' | 'th' | 'th-en'
 *   toggle('en'|'th'), cycle()  the EN / TH chips and the HUD badge, both routed through set()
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

  const mode = () => (MODES.includes(getMode()) ? getMode() : 'en');
  const thai = () => mode() !== 'en';
  const ready = () => { const i = installed() || {}; return !!(i.qwen || i.openthai); };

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
      if (thai()) { startDownload({ quiet: true }); changed(); return; }
    } else if (res && res.ok && ready()) {
      error = null;
      log('language: Thai model installed');
      if (thai()) safe(startQwen, 'starting Qwen');
    } else {
      error = (res && res.error) || 'the Thai model files are missing after the download';
      log('language: Thai download failed —', error);
      // A cancel (the Setup screen's button) or a switch back to English is not
      // news; a real failure while Thai is wanted is. The error is recorded either way.
      const cancelled = /cancel|abort/i.test(error);
      if (!cancelled && thai()) notify('error', `Thai mode could not finish downloading (${error}). Using the standard model. Turn Thai mode on again to retry.`);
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

  /**
   * Move to `requested`. Going from English into Thai when that would start
   * the first download asks instead: nothing changes and the answer carries
   * `confirm: { mode, bytes }` until the caller comes back with `confirmed`.
   * Retries from a Thai mode never ask; the user already said yes once.
   */
  function set(requested, { confirmed = false } = {}) {
    if (!MODES.includes(requested)) return state();
    const next = nextModeState(mode(), requested, installed(), { downloading: !!downloading });
    const from = mode();
    if (next.download && from === 'en' && !confirmed) {
      return { ...state(), confirm: { mode: requested, bytes: downloadTotal() } };
    }
    if (requested !== from) saveMode(next.mode);
    if (next.stopQwen) safe(stopQwen, 'stopping Qwen');
    if (next.stopQwen) safe(warmEnglish, 'warming the English engine');
    if (next.mode === 'en' && downloading && !aborted) {
      aborted = true;
      safe(() => abortCtl.abort(), 'aborting the download');
    }
    if (next.mode !== 'en') {
      if (next.download) startDownload();
      // Thai only <-> both share one Qwen server; only coming from English starts it.
      else if (!downloading && ready() && (from === 'en' || requested === from)) safe(startQwen, 'starting Qwen');
    }
    changed();
    return state();
  }

  function resume() {
    if (!thai()) return;
    if (ready()) safe(startQwen, 'starting Qwen');
    else if (!error && !downloading) { startDownload({ quiet: true }); changed(); }
  }

  /** One EN / TH chip clicked. */
  function toggle(which) {
    // After a failed Thai download, clicking TH is the retry (whatever the mode), not a switch.
    if (which === 'th' && error && !downloading && mode() !== 'en') return set(mode());
    return set(toggleMode(mode(), which));
  }
  /** The HUD badge clicked. */
  function cycle() { return set(cycleMode(mode())); }

  return { state, set, toggle, cycle, resume };
}

module.exports = { createLanguageController };
