'use strict';

// The palette's global shortcut. Like the meeting shortcut, a combo another
// app already holds is skipped rather than fought over: the one the user
// chose is tried first, then the fallbacks in order.

const PALETTE_FALLBACKS = ['Control+Alt+Space', 'Control+Shift+Space', 'Control+Alt+K'];

/** The first combo `tryRegister` accepts, or null when every one is taken. */
function registerFirst(wanted, fallbacks, tryRegister) {
  const order = [wanted, ...fallbacks.filter((c) => c !== wanted)].filter(Boolean);
  for (const combo of order) {
    // A value Electron rejects (a hand-edited setting) counts as taken.
    try { if (tryRegister(combo)) return combo; } catch { /* try the next */ }
  }
  return null;
}

module.exports = { PALETTE_FALLBACKS, registerFirst };
