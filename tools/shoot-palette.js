'use strict';

// Screenshots of the palette from the stub corpus: the recent list, and a
// search. A hidden window cannot show Windows' acrylic, so a flat backdrop
// stands in for whatever would be behind it.
//   npx electron tools/shoot-palette.js [--out <dir>]

const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const outArg = process.argv.indexOf('--out');
const out = outArg > 0 ? process.argv[outArg + 1] : path.join(__dirname, '..', 'dist', 'palette');
app.on('window-all-closed', () => {});

async function shot(name, query) {
  const win = new BrowserWindow({
    width: 640, height: 420, show: false, frame: false, backgroundColor: '#2b3036',
    webPreferences: { preload: path.join(__dirname, 'ui-stub', 'palette-preload.js'), contextIsolation: true },
  });
  await win.loadFile(path.join(__dirname, '..', 'src', 'renderer', 'palette.html'));
  await win.webContents.executeJavaScript(`document.fonts.ready.then(() => new Promise((r) => setTimeout(r, 200))).then(() => {
    const i = document.getElementById('q'); i.value = ${JSON.stringify(query)}; i.dispatchEvent(new Event('input'));
  })`);
  await new Promise((r) => setTimeout(r, 200));
  fs.writeFileSync(path.join(out, `palette-${name}.png`), (await win.webContents.capturePage()).toPNG());
  console.log('wrote', name);
  win.destroy();
}

app.whenReady().then(async () => {
  fs.mkdirSync(out, { recursive: true });
  await shot('recent', '');
  await shot('search', 'deck');
  app.exit(0);
}).catch((err) => { console.error(err); app.exit(1); });
