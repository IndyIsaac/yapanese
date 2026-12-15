'use strict';

const fs = require('node:fs');

/**
 * Tells the next launch that it is the app coming back from an update, and how:
 *
 *   tray     stay in the tray, no window
 *   beside   show the window without taking focus from what is being used
 *
 * No marker means the usual: open the window in front.
 *
 * electron-updater relaunches the app with no arguments, so there is no way
 * to pass `--hidden` through the installer. A timestamp file does the job,
 * and the timestamp is what keeps it honest: if the install fails and the app
 * never restarts, a marker left lying around must not hide the window the next
 * time the user opens Yapanese themselves, possibly days later.
 */

// The installer runs in seconds. Anything older did not come from it.
const MAX_AGE_MS = 2 * 60 * 1000;

function create({ file, now = Date.now }) {
  function clear() {
    try { fs.rmSync(file, { force: true }); } catch {}
  }

  return {
    mark(how = 'tray') {
      try { fs.writeFileSync(file, `${now()} ${how}`); } catch {}
    },

    clear,

    /** How this launch should come back, or false if it is an ordinary one.
     *  Only ever says so once. Versions before 0.6.2 wrote the time alone,
     *  meaning the tray. */
    consume() {
      let text;
      try { text = fs.readFileSync(file, 'utf8'); } catch { return false; }
      clear();
      const [written, how = 'tray'] = text.trim().split(' ');
      const age = now() - Number(written);
      if (!(age >= 0 && age < MAX_AGE_MS)) return false;
      return how === 'beside' ? 'beside' : 'tray';
    },
  };
}

module.exports = { create, MAX_AGE_MS };
