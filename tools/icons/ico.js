'use strict';

/**
 * A Windows .ico writer and reader, just enough for the app icon.
 *
 * Sizes up to 128 are stored as 32-bit bitmaps (BITMAPINFOHEADER, bottom-up
 * BGRA plus a 1-bit AND mask), which every part of Windows and NSIS reads.
 * 256 is stored as PNG, which Windows has read since Vista and which keeps the
 * file small.
 */

/** One image as a bitmap entry: header, bottom-up BGRA rows, AND mask. */
function bitmapEntry(size, bgra) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);          // header size
  header.writeInt32LE(size, 4);         // width
  header.writeInt32LE(size * 2, 8);     // height: colour + mask
  header.writeUInt16LE(1, 12);          // planes
  header.writeUInt16LE(32, 14);         // bits per pixel
  header.writeUInt32LE(0, 16);          // BI_RGB
  header.writeUInt32LE(size * size * 4, 20);

  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    bgra.copy(pixels, (size - 1 - y) * size * 4, y * size * 4, (y + 1) * size * 4);
  }
  // The AND mask is ignored when there is an alpha channel, but must be there.
  const rowBytes = Math.ceil(size / 32) * 4;
  const mask = Buffer.alloc(rowBytes * size);
  return Buffer.concat([header, pixels, mask]);
}

/**
 * images: [{ size, bgra }] for bitmap entries, or [{ size, png }] for PNG.
 * Returns the .ico file as a Buffer, entries in the order given.
 */
function encodeIco(images) {
  const datas = images.map((im) => (im.png ? im.png : bitmapEntry(im.size, im.bgra)));
  const dir = Buffer.alloc(6 + 16 * images.length);
  dir.writeUInt16LE(0, 0);
  dir.writeUInt16LE(1, 2);
  dir.writeUInt16LE(images.length, 4);
  let offset = dir.length;
  images.forEach((im, i) => {
    const e = 6 + 16 * i;
    dir.writeUInt8(im.size >= 256 ? 0 : im.size, e);       // 0 means 256
    dir.writeUInt8(im.size >= 256 ? 0 : im.size, e + 1);
    dir.writeUInt8(0, e + 2);                               // palette
    dir.writeUInt8(0, e + 3);
    dir.writeUInt16LE(1, e + 4);                            // planes
    dir.writeUInt16LE(32, e + 6);                           // bpp
    dir.writeUInt32LE(datas[i].length, e + 8);
    dir.writeUInt32LE(offset, e + 12);
    offset += datas[i].length;
  });
  return Buffer.concat([dir, ...datas]);
}

/** The entries of an .ico: [{ size, format: 'png' | 'bmp', data }]. */
function readIco(buf) {
  if (buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 1) throw new Error('not an icon file');
  const count = buf.readUInt16LE(4);
  const out = [];
  for (let i = 0; i < count; i++) {
    const e = 6 + 16 * i;
    const size = buf.readUInt8(e) || 256;
    const len = buf.readUInt32LE(e + 8);
    const at = buf.readUInt32LE(e + 12);
    const data = buf.subarray(at, at + len);
    const png = data.readUInt32BE(0) === 0x89504e47;
    out.push({ size, format: png ? 'png' : 'bmp', data });
  }
  return out;
}

module.exports = { encodeIco, readIco };
