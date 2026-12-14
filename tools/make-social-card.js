'use strict';

// Renders tools/social-card.html to assets/social-card.png (1280x640), the
// image GitHub shows when the repository is shared.
//   npx electron tools/make-social-card.js

const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1280, height: 640, show: false, frame: false, webPreferences: { offscreen: true } });
  await win.loadFile(path.join(__dirname, 'social-card.html'));
  win.webContents.setZoomFactor(1);
  await win.webContents.executeJavaScript('document.fonts.ready.then(() => new Promise((r) => setTimeout(r, 300)))');
  const img = await win.webContents.capturePage();
  const out = path.join(__dirname, '..', 'assets', 'social-card.png');
  fs.writeFileSync(out, img.toPNG());
  console.log('wrote', out, JSON.stringify(img.getSize()));
  app.exit(0);
}).catch((err) => { console.error(err); app.exit(1); });
