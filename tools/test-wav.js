'use strict';

// The renderer decodes kept meeting segments itself (src/renderer/wav.js) to
// play them through Web Audio. Round trip against the writer in meeting.js.
const assert = require('node:assert');
const { decodePcm16 } = require('../src/renderer/wav');
const { wavBuffer } = require('../src/main/meeting');

const values = [0, 16384, -16384, 32767, -32768, 1];
const pcm = Buffer.alloc(values.length * 2);
values.forEach((v, i) => pcm.writeInt16LE(v, i * 2));
const wav = wavBuffer(pcm, 16000);

// Through IPC the bytes arrive as a Uint8Array that may sit part-way into a
// bigger buffer; the decoder must honour its offset.
const host = new Uint8Array(wav.length + 7);
host.set(wav, 7);
for (const bytes of [wav, new Uint8Array(wav), host.subarray(7)]) {
  const out = decodePcm16(bytes);
  assert.ok(out, 'decodes');
  assert.strictEqual(out.sampleRate, 16000);
  assert.ok(out.samples instanceof Float32Array);
  assert.strictEqual(out.samples.length, values.length);
  const want = [0, 0.5, -0.5, 32767 / 32768, -1, 1 / 32768];
  out.samples.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 1e-6, `${i}: ${v} vs ${want[i]}`));
}

assert.strictEqual(decodePcm16(new Uint8Array([1, 2, 3])), null);
assert.strictEqual(decodePcm16(Buffer.from('RIFF....WAVEnope, not a real wav file at all..')), null);
assert.strictEqual(decodePcm16(null), null);

console.log('all passed');
