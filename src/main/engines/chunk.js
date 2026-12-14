'use strict';

/**
 * Splitting long recordings for the speech engines. Pure (no Electron, no
 * disk): 16-bit mono PCM in, ranges out.
 *
 * A model sees about 30 s at a time. Longer audio is cut into ~30 s pieces,
 * each cut at the quietest stretch near the boundary so it lands between
 * words rather than through one.
 */

const TARGET_SEC = 30;     // aim for pieces this long
const SEARCH_SEC = 4;      // look this far either side of a boundary for a pause
const WINDOW_SEC = 0.1;    // loudness is measured over windows this long

/** { rate, samples: Int16Array } for 16-bit mono PCM wav bytes, else null. */
function readWav(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WAVE') return null;
  let rate = 0; let bits = 0; let channels = 0;
  let at = 12;
  while (at + 8 <= buf.length) {
    const id = buf.toString('latin1', at, at + 4);
    const size = buf.readUInt32LE(at + 4);
    if (id === 'fmt ') {
      channels = buf.readUInt16LE(at + 10);
      rate = buf.readUInt32LE(at + 12);
      bits = buf.readUInt16LE(at + 22);
    } else if (id === 'data') {
      if (bits !== 16 || channels !== 1 || !rate) return null;
      const end = Math.min(buf.length, at + 8 + size);
      const n = (end - (at + 8)) >> 1;
      const samples = new Int16Array(n);
      for (let i = 0; i < n; i++) samples[i] = buf.readInt16LE(at + 8 + i * 2);
      return { rate, samples };
    }
    at += 8 + size + (size & 1);
  }
  return null;
}

function encodeWav(samples, rate) {
  const data = samples.length * 2;
  const buf = Buffer.alloc(44 + data);
  buf.write('RIFF', 0, 'latin1'); buf.writeUInt32LE(36 + data, 4); buf.write('WAVE', 8, 'latin1');
  buf.write('fmt ', 12, 'latin1'); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'latin1'); buf.writeUInt32LE(data, 40);
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(samples[i], 44 + i * 2);
  return buf;
}

/**
 * [[startSample, endSample), ...] covering all samples in order. Audio up to
 * target + search seconds stays one piece.
 */
function planChunks(samples, rate, { targetSec = TARGET_SEC, searchSec = SEARCH_SEC } = {}) {
  const n = samples.length;
  const target = Math.round(targetSec * rate);
  const search = Math.round(searchSec * rate);
  if (n <= target + search) return [[0, n]];
  // Prefix sums of energy: any window's loudness is two lookups.
  const energy = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) energy[i + 1] = energy[i] + samples[i] * samples[i];
  const win = Math.max(1, Math.round(WINDOW_SEC * rate));
  const half = win >> 1;
  const plan = [];
  let start = 0;
  while (n - start > target + search) {
    const lo = Math.max(start + half + 1, start + target - search);
    const hi = Math.min(n - half - 1, start + target + search);
    let best = start + target; let bestE = Infinity;
    for (let c = lo; c <= hi; c += Math.max(1, rate / 100 | 0)) {
      const e = energy[c + half] - energy[c - half];
      if (e < bestE) { bestE = e; best = c; }
    }
    plan.push([start, best]);
    start = best;
  }
  plan.push([start, n]);
  return plan;
}

function offsetWords(words, ms) {
  return (words || []).map((w) => ({ ...w, startMs: w.startMs + ms, endMs: w.endMs + ms }));
}

/** Output budget for Qwen: generous per second (Thai runs ~6 tokens/s), never under 512. */
function qwenMaxTokens(seconds) {
  return Math.max(512, Math.ceil((Number(seconds) || 0) * 12) + 128);
}

module.exports = { readWav, encodeWav, planChunks, offsetWords, qwenMaxTokens, TARGET_SEC, SEARCH_SEC };
