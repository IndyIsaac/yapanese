'use strict';

const path = require('node:path');
const { nativeImage } = require('electron');

/**
 * Tray icons: the app's mark (a white quotation mark on vermilion) in three
 * states, drawn by tools/make-icons.js into assets/tray/<state>-<px>.png.
 *
 *   idle          the app icon itself
 *   recording     inverted, white with a vermilion mark, so a live
 *                 microphone stands out in the tray at a glance
 *   transcribing  dark, still working but no longer listening
 *
 * Each state carries 16, 20, 24 and 32 px images for 100-200% display
 * scaling, so Windows never has to stretch one and blur it.
 */
const STATES = ['idle', 'recording', 'transcribing'];
const SIZES = [16, 20, 24, 32];
const dir = path.join(__dirname, '..', '..', 'assets', 'tray');
const cache = new Map();

function makeTrayIcon(state = 'idle') {
  const name = STATES.includes(state) ? state : 'idle';
  if (cache.has(name)) return cache.get(name);

  const img = nativeImage.createEmpty();
  for (const px of SIZES) {
    const one = nativeImage.createFromPath(path.join(dir, `${name}-${px}.png`));
    if (one.isEmpty()) continue;
    img.addRepresentation({ scaleFactor: px / 16, width: px, height: px, dataURL: one.toDataURL() });
  }

  cache.set(name, img);
  return img;
}

module.exports = { makeTrayIcon, STATES, SIZES };
