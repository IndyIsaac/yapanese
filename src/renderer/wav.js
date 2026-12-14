'use strict';

/**
 * Reads the 16-bit mono WAVs meetings keep (written by wavBuffer in
 * src/main/meeting.js) into samples Web Audio can play. Plain script in the
 * page (window.Wav); tested in Node by tools/test-wav.js.
 */
(function (root) {
  /** bytes: Uint8Array (or Buffer). Returns { sampleRate, samples } or null. */
  function decodePcm16(bytes) {
    try {
      if (!bytes || typeof bytes.byteLength !== 'number' || bytes.byteLength < 44) return null;
      const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const tag = (at) => String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));
      if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
      let pos = 12;
      let sampleRate = 0;
      let channels = 0;
      let bits = 0;
      while (pos + 8 <= v.byteLength) {
        const id = tag(pos);
        const size = v.getUint32(pos + 4, true);
        const body = pos + 8;
        if (id === 'fmt ') {
          channels = v.getUint16(body + 2, true);
          sampleRate = v.getUint32(body + 4, true);
          bits = v.getUint16(body + 14, true);
        } else if (id === 'data') {
          if (channels !== 1 || bits !== 16 || !sampleRate) return null;
          const count = Math.floor((Math.min(v.byteLength, body + size) - body) / 2);
          const samples = new Float32Array(count);
          for (let i = 0; i < count; i++) samples[i] = v.getInt16(body + i * 2, true) / 32768;
          return { sampleRate, samples };
        }
        pos = body + size + (size % 2);
      }
      return null;
    } catch {
      return null;
    }
  }

  const api = { decodePcm16 };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Wav = api;
})(typeof self !== 'undefined' ? self : this);
