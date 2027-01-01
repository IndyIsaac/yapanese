'use strict';

// Screenshots of the island in every state, at 3x, from stub events.
//   npx electron tools/shoot-island.js [--out <dir>]

const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { HUD_WIDTH, HUD_HEIGHT } = require('../src/main/hud-geometry');

const outArg = process.argv.indexOf('--out');
const out = outArg > 0 ? process.argv[outArg + 1] : path.join(__dirname, '..', 'dist', 'island');
const Z = 3;
app.on('window-all-closed', () => {});

const SHOTS = [
  ['idle', 'rest', 'en', ''],
  ['idle-mixed', 'rest', 'th-en', ''],
  ['held', 'active', 'th-en', `setState('recording'); for (let i = 0; i < 17; i++) renderLevel(0.05 + 0.3 * Math.abs(Math.sin(i * 0.9)));`],
  ['writing', 'active', 'th-en', `setState('transcribing');`],
  ['done', 'wide', 'th-en', `__stub.emit('state', { state: 'idle', delivered: 'pasted', text: 'ช่วย review PR ให้หน่อยครับ เดี๋ยวบ่ายนี้จะ deploy' });`],
  ['done-english', 'wide', 'en', `__stub.emit('state', { state: 'idle', delivered: 'pasted', text: 'Can you push the rehearsal to Thursday? Let me know by tonight.' });`],
  ['copied', 'wide', 'en', `__stub.emit('state', { state: 'idle', delivered: 'copied', text: 'Draft reply: thanks for the deck.' });`],
  ['error', 'active', 'en', `__stub.emit('state', { state: 'idle', error: 'No speech heard' });`],
  ['not-ready', 'rest', 'en', `__stub.emit('readiness', { ready: false });`],
];

async function run() {
  fs.mkdirSync(out, { recursive: true });
  for (const [name, form, mode, code] of SHOTS) {
    process.env.ISLAND_MODE = mode;
    const w = HUD_WIDTH[form];
    const win = new BrowserWindow({
      width: w * Z, height: HUD_HEIGHT * Z, show: false, frame: false, backgroundColor: '#d9dde3',
      webPreferences: { preload: path.join(__dirname, 'ui-stub', 'hud-preload.js'), contextIsolation: true, zoomFactor: Z },
    });
    await win.loadFile(path.join(__dirname, '..', 'src', 'renderer', 'hud.html'));
    await win.webContents.insertCSS('*, *::before, *::after { transition: none !important; animation-play-state: paused !important; }');
    await win.webContents.executeJavaScript(`document.fonts.ready.then(() => { ${code} pill.dataset.form = '${form}'; pill.classList.add('in'); })`);
    await new Promise((r) => setTimeout(r, 250));
    fs.writeFileSync(path.join(out, `island-${name}.png`), (await win.webContents.capturePage()).toPNG());
    console.log('wrote', name);
    win.destroy();
  }
  app.exit(0);
}

app.whenReady().then(run).catch((err) => { console.error(err); app.exit(1); });
