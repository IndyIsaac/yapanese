'use strict';

/**
 * Speaker bleed. Without headphones the laptop's microphone hears the call
 * coming out of its own speakers, and those words come back a second time as
 * "Me". Echo cancellation cannot help: the call is played by another app, so
 * Chromium has nothing to cancel against. The text filter (dropEchoes) only
 * catches the copies that come out word for word, and an engine like Parakeet
 * turns faint bleed into fluent, different words.
 *
 * So this looks at the sound instead. Both streams run on one clock, and the
 * loudness of each is kept in 20 ms frames. Bleed is the call, quieter by a
 * fixed amount (the coupling: how loud the speakers are at the mic), so a Me
 * line whose loudness is what the call alone would put on the mic is bleed.
 * The person's own voice adds loudness the call cannot explain — while the
 * call is quiet that is everything they say, and over the call (double-talk)
 * it is the voice standing out above the bleed underneath it.
 *
 * The coupling is measured from the meeting itself, near each line, so it
 * follows the speaker volume, the mic gain and headphones without settings.
 * That needs the mic's level while it is quiet too: the capture window sends
 * the levels of segments too quiet to transcribe (session.addLevels). Until
 * enough of the call has been heard nearby to measure it, nothing is dropped.
 */

const FRAME_MS = 20;
// A frame of call audio this loud (-50 dBFS) means the call is playing.
const LOOP_ON = 1e-5;
// Sound takes a moment to get from the speakers to the mic and rings on in the
// room: each mic frame is compared with the loudest call frame from 160 ms
// before it to 20 ms after.
const LAG_FRAMES = 8;
const LEAD_FRAMES = 1;
// The coupling comes from 2-second blocks in which the call plays at least
// half the time. Around each line it is taken from the blocks within 30 s, so
// a change of speaker volume or headphones plugged in is followed within a
// few blocks. With fewer than five nearby (10 s of call), the whole meeting's
// blocks are used; with fewer than five in the whole meeting nothing is judged.
const BLOCK_FRAMES = 100;
const WINDOW_FRAMES = 1500;
const MIN_BLOCKS = 5;
// A low percentile, not the median: talking over the call only ever raises a
// block's ratio, so the bleed-only blocks are the low ones. But a voice only
// has to TOUCH a 2 s block to lift it: steady back-channelling ("yeah" every
// few seconds) touches nearly all of them, and with headphones that would make
// the user's own voice "the coupling". So each block is also measured as
// 200 ms pieces and their median taken, which a short "yeah" does not move,
// and the coupling is capped at that (25th percentile) plus PIECES_ALLOWANCE_DB.
// The allowance is there because faint bleed near the noise floor reads a few
// dB lower in 200 ms pieces than in whole blocks (up to ~5 dB on LibriSpeech).
// So the cap is not only active under capture: on faint bleed it also lowers
// the coupling by up to ~3 dB with nobody talking (LibriSpeech dumps: 7 of 10
// lines in one run, 4 of 9 in another; fixture dumps unchanged), which lets a
// faint bleed line through to the text filter now and then.
const COUPLING_PERCENTILE = 0.25;
const PIECE_FRAMES = 10;
// The trade-off, measured (recorded dumps / reviewer's speaker model with a
// 1 s "yeah" every 4 s at 15 dB over the bleed; headphones fine at all):
//   allowance 4 dB: 1 faint bleed line leaks (to the text filter); back-channel 26/30 kept
//   allowance 5 dB: no leak;                                         back-channel  2/30 kept
//   allowance 6-7 dB: no leak;                                       back-channel  0/30 kept
// 4 dB was chosen: a stray echo line is visible, a dropped sentence of the
// user's is silent loss.
const PIECES_ALLOWANCE_DB = 4;
// The mic's resting level (room noise), subtracted before comparing.
const NOISE_PERCENTILE = 0.2;
// Lines are judged on their loudest 2 seconds: a line without word timings
// (Qwen) spans a whole segment, and a short reply in it must not be averaged
// away with the bleed around it.
const LOUDEST_FRAMES = 100;
// Measured on this laptop (fixture and LibriSpeech meetings, six runs, ~120
// bleed lines): bleed lines sit up to 8.6 dB above this coupling without the
// pieces cap. The cap (above) lowers the coupling on faint LibriSpeech bleed,
// which puts one line at 11.1 dB (8.1 without the cap) and another at 13.1 in a
// later run: those pass this margin and are left to the text filter. What it
// costs: a voice talking over the call survives only when it is about 11 dB
// louder than the bleed under it (5 dB over adds only ~6 dB of mic energy and
// is dropped); in real recordings 54-90% of lines survive at 10 dB over and
// ~15% (14-50%) at 5 dB over. While the user back-channels steadily the coupling is
// capped by the pieces, which needs ~16 dB over the bleed instead. Level alone
// cannot do better: bleed lines spread over ±7 dB around the coupling.
const MARGIN_DB = 11;
// A line needs this much call audio (100 ms) under it to be bleed at all.
const MIN_LOOP_FRAMES = 5;

const dB = (p) => 10 * Math.log10(p + 1e-15);

/** Loudness of one stream, frame by frame on the meeting's clock. */
function createLevels() {
  let sum = new Float64Array(0);
  let count = new Uint32Array(0);
  let length = 0;

  function grow(n) {
    if (n <= sum.length) return;
    const size = Math.max(n, sum.length * 2, 3000);
    const s = new Float64Array(size); s.set(sum); sum = s;
    const c = new Uint32Array(size); c.set(count); count = c;
  }

  return {
    /** A segment of 16-bit mono PCM starting offsetMs into the meeting. */
    add({ offsetMs, pcm, sampleRate }) {
      const perFrame = (sampleRate * FRAME_MS) / 1000;
      const start = Math.round((offsetMs * sampleRate) / 1000);
      const n = Math.floor(pcm.length / 2);
      if (!n) return;
      const last = Math.floor((start + n - 1) / perFrame);
      grow(last + 1);
      for (let i = 0; i < n; i++) {
        const v = pcm.readInt16LE(i * 2) / 32768;
        const f = Math.floor((start + i) / perFrame);
        sum[f] += v * v;
        count[f]++;
      }
      length = Math.max(length, last + 1);
    },
    get length() { return length; },
    /** Mean power of a frame, or -1 when no audio arrived for it. */
    power(f) { return f >= 0 && f < length && count[f] ? sum[f] / count[f] : -1; },
  };
}

/** The mic's resting level: a low percentile of its frames, in 0.5 dB steps. */
function noiseFloor(mic) {
  const bins = new Uint32Array(300);    // -150 dB .. 0 dB
  let n = 0;
  for (let f = 0; f < mic.length; f++) {
    const p = mic.power(f);
    if (p < 0) continue;
    bins[Math.max(0, Math.min(299, Math.floor((dB(p) + 150) * 2)))]++;
    n++;
  }
  if (!n) return 0;
  let seen = 0;
  for (let b = 0; b < 300; b++) {
    seen += bins[b];
    if (seen > n * NOISE_PERCENTILE) return 10 ** ((b / 2 - 150) / 10);
  }
  return 0;
}

/** Mic loudness above its noise and the call loudness that could explain it,
 *  summed over the frames [f0, f1) that have mic audio. */
function measure(mic, loop, floor, f0, f1) {
  let heard = 0;
  let call = 0;
  let micFrames = 0;
  let loopFrames = 0;
  for (let f = f0; f < f1; f++) {
    const m = mic.power(f);
    if (m < 0) continue;
    let p = 0;
    for (let k = f - LAG_FRAMES; k <= f + LEAD_FRAMES; k++) p = Math.max(p, loop.power(k));
    micFrames++;
    if (p >= LOOP_ON) loopFrames++;
    if (m > floor) heard += m - floor;
    call += p;
  }
  return { ratio: dB(heard) - dB(call), micFrames, loopFrames };
}

/** The mic/call ratio of every 2-second block in which the call plays at
 *  least half the time and the mic level is known: [{ at (frame), ratio }]. */
function blocks(mic, loop, floor) {
  const out = [];
  for (let f = 0; f < mic.length; f += BLOCK_FRAMES) {
    const m = measure(mic, loop, floor, f, f + BLOCK_FRAMES);
    if (m.micFrames < BLOCK_FRAMES / 2 || m.loopFrames < BLOCK_FRAMES / 2) continue;
    // The same block seen as 200 ms pieces: their median ignores a short
    // "yeah" that would lift the whole block's ratio.
    const pieces = [];
    for (let g = f; g < f + BLOCK_FRAMES; g += PIECE_FRAMES) {
      const q = measure(mic, loop, floor, g, g + PIECE_FRAMES);
      if (q.micFrames >= PIECE_FRAMES / 2 && q.loopFrames >= PIECE_FRAMES / 2) pieces.push(q.ratio);
    }
    if (pieces.length < 3) continue;
    pieces.sort((a, b) => a - b);
    out.push({ at: f + BLOCK_FRAMES / 2, ratio: m.ratio, pieces: pieces[pieces.length >> 1] });
  }
  return out;
}

/** The coupling around frame `at`: a low percentile of the nearby blocks'
 *  ratios. With too little call nearby, the whole meeting's blocks are used. */
function localCoupling(all, at) {
  let near = all.filter((b) => Math.abs(b.at - at) <= WINDOW_FRAMES);
  if (near.length < MIN_BLOCKS) near = all;
  const pick = (key) => {
    const r = near.map((b) => b[key]).sort((a, b) => a - b);
    return r[Math.floor((r.length - 1) * COUPLING_PERCENTILE)];
  };
  return Math.min(pick('ratio'), pick('pieces') + PIECES_ALLOWANCE_DB);
}

/** The meeting-wide coupling (for logs and tests), or null. */
function coupling(mic, loop, floor = noiseFloor(mic)) {
  const all = blocks(mic, loop, floor);
  return all.length < MIN_BLOCKS ? null : localCoupling(all, -Infinity);
}

/** The loudest LOUDEST_FRAMES-long stretch of [f0, f1) on the mic. A line
 *  without word timings spans a whole segment; a short reply inside it must
 *  not be averaged away with the bleed around it. */
function loudestStretch(mic, floor, f0, f1) {
  if (f1 - f0 <= LOUDEST_FRAMES) return [f0, f1];
  const heard = (f) => { const m = mic.power(f); return m > floor ? m - floor : 0; };
  let sum = 0;
  for (let f = f0; f < f0 + LOUDEST_FRAMES; f++) sum += heard(f);
  let best = sum;
  let from = f0;
  for (let f = f0 + LOUDEST_FRAMES; f < f1; f++) {
    sum += heard(f) - heard(f - LOUDEST_FRAMES);
    if (sum > best) { best = sum; from = f - LOUDEST_FRAMES + 1; }
  }
  return [from, from + LOUDEST_FRAMES];
}

/** For each line: { bleed, ratio, coupling } — bleed is true only for a Me
 *  line the call alone would explain. */
function judge(lines, mic, loop) {
  const keep = { bleed: false, ratio: null, coupling: null };
  if (!mic || !loop || !mic.length || !loop.length) return lines.map(() => keep);
  const floor = noiseFloor(mic);
  const all = blocks(mic, loop, floor);
  if (all.length < MIN_BLOCKS) return lines.map(() => keep);
  return lines.map((l) => {
    if (l.speaker !== 'Me') return keep;
    const [f0, f1] = loudestStretch(mic, floor, Math.floor(l.startMs / FRAME_MS), Math.ceil(l.endMs / FRAME_MS));
    const c = localCoupling(all, (f0 + f1) / 2);
    const m = measure(mic, loop, floor, f0, f1);
    if (m.loopFrames < MIN_LOOP_FRAMES) return { bleed: false, ratio: m.ratio, coupling: c };
    return { bleed: m.ratio < c + MARGIN_DB, ratio: m.ratio, coupling: c };
  });
}

/** The lines split into those kept and the Me lines that are only the call
 *  heard through the speakers. */
function splitBleed(lines, mic, loop) {
  const verdicts = judge(lines, mic, loop);
  return {
    kept: lines.filter((_, i) => !verdicts[i].bleed),
    dropped: lines.filter((_, i) => verdicts[i].bleed),
  };
}

/** Lines without the Me lines that are only the call heard through the speakers. */
function dropBleed(lines, mic, loop) {
  return splitBleed(lines, mic, loop).kept;
}

module.exports = { createLevels, dropBleed, splitBleed, judge, coupling, noiseFloor, MARGIN_DB };
