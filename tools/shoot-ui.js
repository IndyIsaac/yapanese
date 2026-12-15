'use strict';

// Screenshots of the main window, from fixture data, in both themes and at the
// default and minimum window sizes. For checking the look, and for the README.
//   npx electron tools/shoot-ui.js [--out <dir>] [--fixture <module>]
// Writes <theme>-<w>x<h>-<view>.png. Default out: ~/yapanese-bench/ui-shots.

const { app, BrowserWindow, nativeTheme, ipcMain } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const arg = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};
const outDir = path.resolve(arg('--out', path.join(os.homedir(), 'yapanese-bench', 'ui-shots')));
const fixture = require(path.resolve(arg('--fixture', path.join(__dirname, 'ui-stub', 'fixture.js'))));

const THEMES = ['light', 'dark'];
const SIZES = [[940, 660], [720, 480]];
const VIEWS = ['today', 'all', 'meetings', 'settings', 'setup'];
/** Extra states: a name and the script that puts the window in it. */
const STATES = [
  // The meeting with kept audio selected, its waveforms and play button showing.
  ['meetings-kept', "(showView('meetings'), Meetings.show()).then(() => { const m = Meetings.state.day.meetings.find((x) => x.audio); if (m) Meetings.select(m.file); return !!m; })"],
  // Last: the sheet stays open and makes the page beneath it inert.
  ['confirm', "typeof showThaiConfirm === 'function' ? (showThaiConfirm({ mode: 'th-en', bytes: 2.5e9 }), true) : false"],
];

// Each size gets a fresh window; closing the last one must not end the run.
app.on('window-all-closed', () => {});
ipcMain.on('stub:fixture', (e) => { e.returnValue = JSON.stringify(fixture); });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function shoot(win, name) {
  await wait(250);
  const img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(outDir, `${name}.png`), img.toPNG());
  console.log('wrote', name);
}

app.whenReady().then(run).catch((err) => { console.error(err); app.exit(1); });

async function run() {
  fs.mkdirSync(outDir, { recursive: true });
  for (const theme of THEMES) {
    nativeTheme.themeSource = theme;
    for (const [w, h] of SIZES) {
      const win = new BrowserWindow({
        width: w, height: h, show: false, useContentSize: true,
        webPreferences: { preload: path.join(__dirname, 'ui-stub', 'preload.js'), contextIsolation: true },
      });
      // A hidden window paints no frames of its own, so a colour fade never
      // gets past its first colour in the picture. Pictures show end states.
      await win.loadFile(path.join(__dirname, '..', 'src', 'renderer', 'index.html'));
      await win.webContents.insertCSS('*, *::before, *::after { transition: none !important; }');
      await win.webContents.executeJavaScript('document.fonts.ready.then(() => true)');
      await wait(400);
      const base = `${theme}-${w}x${h}`;
      for (const view of VIEWS) {
        const shown = await win.webContents.executeJavaScript(
          `(() => { try { showView(${JSON.stringify(view)}); return true; } catch { return false; } })()`);
        if (shown) await shoot(win, `${base}-${view}`);
        else console.log('skip', `${base}-${view}`, '(no such view yet)');
      }
      for (const [name, script] of STATES) {
        const shown = await win.webContents.executeJavaScript(`(() => { try { return ${script}; } catch { return false; } })()`);
        if (shown) await shoot(win, `${base}-${name}`);
      }
      win.destroy();
    }
  }
  app.quit();
}
