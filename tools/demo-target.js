'use strict';

// The window the README demo dictates into: a plain, empty document, so a
// recording can never show anything from the desktop or a reopened Notepad
// tab. The paste into it is real (clipboard and Ctrl+V from Yapanese).
//   npx electron tools/demo-target.js <x> <y> <width> <height>

const { app, BrowserWindow } = require('electron');

const [x, y, width, height] = process.argv.slice(-4).map(Number);
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Yapanese demo</title><style>
  html, body { margin: 0; height: 100%; background: #fff; }
  body { display: flex; flex-direction: column; font-family: 'Segoe UI', 'Leelawadee UI', sans-serif; }
  .bar { padding: 14px 28px; border-bottom: 1px solid #e6e8ec; color: #646b78; font-size: 14px; }
  textarea { flex: 1; border: 0; outline: 0; resize: none; padding: 26px 28px; font: 26px/1.5 'Segoe UI', 'Leelawadee UI', sans-serif; color: #16181d; }
</style></head><body><div class="bar">Message</div><textarea autofocus spellcheck="false"></textarea></body></html>`;

app.whenReady().then(() => {
  const win = new BrowserWindow({ x, y, width, height, frame: false, backgroundColor: '#ffffff', title: 'Yapanese demo' });
  win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`);
  win.on('page-title-updated', (e) => e.preventDefault());
});
