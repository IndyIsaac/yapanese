'use strict';

// The app's icon files: a Windows .ico with every size the shell asks for,
// the PNGs, and the tray images for each state. Made by tools/make-icons.js.
//   node tools/test-icons.js

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { encodeIco, readIco } = require('./icons/ico');

const root = path.join(__dirname, '..');
const assets = path.join(root, 'assets');

let failed = 0;
function test(name, fn) {
  try { fn(); console.log('ok  ', name); }
  catch (err) { failed++; console.log('FAIL', name, '\n     ', err.message); }
}

/** A size x size BGRA image of one colour, for the encoder tests. */
const solid = (size, [b, g, r, a]) => {
  const buf = Buffer.alloc(size * size * 4);
  for (let i = 0; i < buf.length; i += 4) { buf[i] = b; buf[i + 1] = g; buf[i + 2] = r; buf[i + 3] = a; }
  return buf;
};
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

test('encodeIco writes small sizes as 32-bit bitmaps and 256 as PNG, and reads back', () => {
  const png256 = Buffer.concat([PNG_SIG, Buffer.alloc(32)]);
  const ico = encodeIco([
    { size: 16, bgra: solid(16, [1, 2, 3, 255]) },
    { size: 32, bgra: solid(32, [1, 2, 3, 128]) },
    { size: 256, png: png256 },
  ]);
  assert.equal(ico.readUInt16LE(0), 0, 'reserved');
  assert.equal(ico.readUInt16LE(2), 1, 'type 1 = icon');
  const entries = readIco(ico);
  assert.deepEqual(entries.map((e) => [e.size, e.format]), [[16, 'bmp'], [32, 'bmp'], [256, 'png']]);
  const e16 = entries[0];
  // BITMAPINFOHEADER: 40 bytes, height doubled (XOR + AND masks), 32 bpp.
  assert.equal(e16.data.readUInt32LE(0), 40);
  assert.equal(e16.data.readInt32LE(4), 16);
  assert.equal(e16.data.readInt32LE(8), 32);
  assert.equal(e16.data.readUInt16LE(14), 32);
  // 40 header + 16*16*4 pixels + AND mask (16 rows of 4 bytes).
  assert.equal(e16.data.length, 40 + 1024 + 64);
  // Bitmaps are stored bottom-up: the first stored pixel is the bottom-left one.
  assert.deepEqual([...e16.data.subarray(40, 44)], [1, 2, 3, 255]);
  assert.ok(entries[2].data.subarray(0, 8).equals(PNG_SIG));
});

test('assets/icon.ico holds every size Windows asks for, 16 to 256', () => {
  const entries = readIco(fs.readFileSync(path.join(assets, 'icon.ico')));
  assert.deepEqual(entries.map((e) => e.size), [16, 20, 24, 32, 40, 48, 64, 128, 256]);
  for (const e of entries) assert.equal(e.format, e.size === 256 ? 'png' : 'bmp', `size ${e.size}`);
});

test('the PNG icon and the README logo exist', () => {
  const png = fs.readFileSync(path.join(assets, 'icon.png'));
  assert.ok(png.subarray(0, 8).equals(PNG_SIG));
  assert.equal(png.readUInt32BE(16), 256, 'icon.png is 256 wide');
  assert.match(fs.readFileSync(path.join(assets, 'logo.svg'), 'utf8'), /^<svg[\s\S]*<\/svg>\s*$/);
});

test('every tray state has an image at each DPI scale', () => {
  for (const state of ['idle', 'recording', 'transcribing']) {
    for (const px of [16, 20, 24, 32]) {
      const f = path.join(assets, 'tray', `${state}-${px}.png`);
      assert.ok(fs.existsSync(f), `missing ${path.relative(root, f)}`);
      assert.equal(fs.readFileSync(f).readUInt32BE(16), px, `${state}-${px} width`);
    }
  }
});

test('the icon files are packed into the installer', () => {
  const files = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).build.files;
  for (const f of ['assets/icon.ico', 'assets/icon.png', 'assets/tray/*.png']) assert.ok(files.includes(f), `build.files lacks ${f}`);
});

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
