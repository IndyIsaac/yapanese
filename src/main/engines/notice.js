'use strict';

/**
 * Get a notice to the user. The main window is usually hidden (closing it
 * only hides it; the app lives in the tray), and a toast sent to a hidden
 * window is never seen. So: a toast when the window is up, otherwise an OS
 * notification. Returns whether it was actually delivered. Electron-free.
 */
function deliverNotice({ windowVisible, toast, osNotify, osSupported }, kind, message) {
  try {
    if (windowVisible) { toast(kind, message); return true; }
    if (!osSupported) return false;
    osNotify(message);
    return true;
  } catch {
    return false;
  }
}

module.exports = { deliverNotice };
