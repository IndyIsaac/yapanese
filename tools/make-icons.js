'use strict';

// Makes every icon file from the one mark in tools/icons/mark.js:
//   assets/icon.ico   16-256, the small sizes with the bolder small mark
//   assets/icon.png   256
//   assets/logo.svg   the mark as SVG, for the README and anywhere else
//   assets/tray/<state>-<px>.png   idle, recording, transcribing at 16-32
//   npx electron tools/make-icons.js
//
// Each variant is rendered once at 1024 px in an offscreen window and scaled
// down, so every size comes from the same drawing.

const { app, BrowserWindow, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { iconSvg } = require('./icons/mark');
const { encodeIco } = require('./icons/ico');

const assets = path.join(__dirname, '..', 'assets');
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const TRAY_SIZES = [16, 20, 24, 32];
const SMALL_MAX = 24;   // at and below this the bolder small mark is used
const BIG = 1024;

app.disableHardwareAcceleration();
// Each render opens and closes a window; closing the last one must not quit.
app.on('window-all-closed', () => {});

async function render(svg) {
  const win = new BrowserWindow({
    // A margin past the drawing: the capture's last row and column pick up the
    // window edge, so they are cropped away rather than drawn on.
    width: BIG + 16, height: BIG + 16, show: false, frame: false, transparent: true, useContentSize: true,
    webPreferences: { offscreen: true },
  });
  const html = `<!doctype html><html><body style="margin:0;background:transparent">
    <div style="width:${BIG}px;height:${BIG}px">${svg.replace('<svg ', `<svg width="${BIG}" height="${BIG}" `)}</div></body></html>`;
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  await new Promise((r) => setTimeout(r, 300));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: BIG, height: BIG });
  win.destroy();
  if (img.getSize().width !== BIG) throw new Error(`capture came back ${img.getSize().width}px wide`);
  return img;
}

const at = (img, px) => img.resize({ width: px, height: px, quality: 'best' });

async function run() {
  const big = await render(iconSvg({ small: false, variant: 'brand' }));
  const small = await render(iconSvg({ small: true, variant: 'brand' }));

  // The corners must be see-through, or every size gets a square behind it.
  const corner = big.toBitmap().readUInt8(3);
  if (corner !== 0) throw new Error(`the render is not transparent (corner alpha ${corner})`);

  const images = ICO_SIZES.map((px) => {
    const img = at(px <= SMALL_MAX ? small : big, px);
    return px === 256 ? { size: px, png: img.toPNG() } : { size: px, bgra: img.toBitmap() };
  });
  fs.writeFileSync(path.join(assets, 'icon.ico'), encodeIco(images));
  fs.writeFileSync(path.join(assets, 'icon.png'), at(big, 256).toPNG());
  fs.writeFileSync(path.join(assets, 'logo.svg'), iconSvg({ small: false, variant: 'brand' }) + '\n');

  fs.mkdirSync(path.join(assets, 'tray'), { recursive: true });
  for (const variant of ['brand', 'recording', 'transcribing']) {
    const src = variant === 'brand' ? small : await render(iconSvg({ small: true, variant }));
    const state = variant === 'brand' ? 'idle' : variant;
    for (const px of TRAY_SIZES) fs.writeFileSync(path.join(assets, 'tray', `${state}-${px}.png`), at(src, px).toPNG());
  }
  console.log('icons written to', path.relative(process.cwd(), assets));
}

app.whenReady().then(run).then(() => app.exit(0), (err) => { console.error(err); app.exit(1); });
