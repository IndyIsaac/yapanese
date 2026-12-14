'use strict';

// Renders the README demo off screen: nothing is captured from the desktop and
// no window takes focus. The island is the real hud.html and hud.js, driven
// through the same events the app sends; its level bars follow the sample's
// actual loudness; the text and timings come from a real run of the app's
// engine on that sample (pass them in, see below).
//
//   npx electron tools/make-demo.js --wav <16k mono sample.wav> --text <transcript>
//        [--record-ms 6900] [--write-ms 1450] [--out assets/demo.gif]

const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const WAV = arg('--wav');
const TEXT = arg('--text');
const RECORD_MS = Number(arg('--record-ms', 6900));
const WRITE_MS = Number(arg('--write-ms', 1450));
const OUT = path.resolve(arg('--out', path.join(__dirname, '..', 'assets', 'demo.gif')));
const W = 1140;
const H = 450;
const FPS = 15;
const ZOOM = 1.5;   // the page is W/ZOOM by H/ZOOM CSS pixels
const STEP_MS = 50;

app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

/** Peak level per 50 ms of a 16-bit mono WAV, scaled like the app's meter. */
function envelope(file) {
  const buf = fs.readFileSync(file);
  const data = buf.indexOf('data') + 8;
  const rate = buf.readUInt32LE(24);
  const per = Math.round((rate * STEP_MS) / 1000);
  const out = [];
  for (let i = data; i + 2 <= buf.length; i += per * 2) {
    let peak = 0;
    for (let j = i; j < Math.min(i + per * 2, buf.length - 1); j += 2) peak = Math.max(peak, Math.abs(buf.readInt16LE(j)) / 32768);
    out.push(peak);
  }
  return out;
}

const DOC_CSS = `
  body { background: #fff !important; display: block !important; }
  #doc { position: absolute; inset: 0; font-family: 'Segoe UI', 'Leelawadee UI', sans-serif; }
  #doc .bar { padding: 14px 28px; border-bottom: 1px solid #e6e8ec; color: #646b78; font-size: 14px; }
  #doc .text { padding: 24px 28px; font: 22px/1.55 'Segoe UI', 'Leelawadee UI', sans-serif; color: #16181d; max-width: 700px; }
  #doc .caret { display: inline-block; width: 2px; height: 26px; background: #16181d; vertical-align: -5px; margin-left: 1px; animation: blink 1s steps(1) infinite; }
  @keyframes blink { 50% { opacity: 0; } }
  #wrap { position: absolute !important; left: 0; right: 0; bottom: 18px; height: 42px !important; z-index: 2; }
`;

async function run() {
  if (!WAV || !TEXT) throw new Error('need --wav and --text');
  const levels = envelope(WAV);
  process.env.ISLAND_MODE = 'th-en';
  const win = new BrowserWindow({
    width: W, height: H, show: false, frame: false, backgroundColor: '#ffffff',
    webPreferences: { offscreen: true, preload: path.join(__dirname, 'ui-stub', 'hud-preload.js'), contextIsolation: true },
  });
  win.webContents.setFrameRate(30);
  await win.loadFile(path.join(__dirname, '..', 'src', 'renderer', 'hud.html'));
  // Chromium remembers zoom per page, and tools/shoot-island.js draws this
  // same page at 3x; set it explicitly. 1.5x keeps text sharp in the GIF.
  win.webContents.setZoomFactor(ZOOM);
  await win.webContents.insertCSS(DOC_CSS);
  await win.webContents.executeJavaScript(`document.fonts.ready.then(() => {
    const doc = document.createElement('div'); doc.id = 'doc';
    doc.innerHTML = '<div class="bar">Message</div><div class="text"><span id="typed"></span><span class="caret"></span></div>';
    document.body.prepend(doc);
  })`);

  // The timeline runs in the page in real time; frames are sampled from here.
  const IDLE_MS = 1200;
  const AFTER_MS = 4300;
  const total = IDLE_MS + RECORD_MS + WRITE_MS + AFTER_MS;
  await win.webContents.executeJavaScript(`(() => {
    const levels = ${JSON.stringify(levels)};
    const at = (ms, fn) => setTimeout(fn, ms);
    at(${IDLE_MS}, () => {
      setState('recording');
      const t0 = Date.now();
      let i = 0;
      const timer = setInterval(() => {
        const s = Math.floor((Date.now() - t0) / 1000);
        timeEl.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
        renderLevel(levels[Math.min(i++, levels.length - 1)] || 0);
      }, ${STEP_MS});
      at(${RECORD_MS}, () => { clearInterval(timer); resetMeter(); setState('transcribing'); });
    });
    at(${IDLE_MS + RECORD_MS + WRITE_MS}, () => {
      document.getElementById('typed').textContent = ${JSON.stringify(TEXT)};
      __stub.emit('state', { state: 'idle', delivered: 'pasted', text: ${JSON.stringify(TEXT)} });
    });
  })()`);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yap-demo-'));
  let n = 0;
  const started = Date.now();
  // Whole frames from capturePage: 'paint' can hand over just the changed
  // region, which ffmpeg would then stretch to the full size.
  while (Date.now() - started < total) {
    const due = started + n * (1000 / FPS);
    if (Date.now() < due) await new Promise((r) => setTimeout(r, due - Date.now()));
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(dir, `f${String(n++).padStart(4, '0')}.png`), img.toPNG());
  }
  win.destroy();
  console.log('frames', n);

  const pal = path.join(dir, 'palette.png');
  const input = ['-framerate', String(FPS), '-i', path.join(dir, 'f%04d.png')];
  const scale = `fps=${FPS},scale=820:-1:flags=lanczos`;
  spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...input, '-vf', `${scale},palettegen=stats_mode=diff`, pal], { stdio: 'inherit' });
  spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...input, '-i', pal, '-lavfi',
    `${scale}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=3`, OUT], { stdio: 'inherit' });
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('wrote', OUT, `${(fs.statSync(OUT).size / 1048576).toFixed(2)} MB`);
  app.exit(0);
}

app.whenReady().then(run).catch((err) => { console.error(err); app.exit(1); });
