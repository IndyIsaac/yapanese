'use strict';

/**
 * Telling the people on the other end of a call apart.
 *
 * Each sentence the call audio produces is turned into a voiceprint (a speaker
 * embedding, from a small local model). Live, every voiceprint is matched
 * against the voices heard so far: close enough to one of them and it is that
 * person, otherwise it is someone new. When the meeting ends every voiceprint is
 * grouped again with all of them in view, which fixes the early guesses made
 * when a voice had only said one sentence.
 *
 * Voices are numbered 1, 2, 3... in the order they first speak. Names the user
 * gives are keyed by that number, so the final pass tries hard to keep numbers
 * stable (carryIds).
 */

// Measured with tools/test-speakers-accuracy.js on TitaNet-small: the same voice
// scores 0.47-0.52 at worst, two different voices 0.42 at best.
const VOICE_THRESHOLD = 0.45;
// Below this a sentence is too short for a reliable voiceprint ("Okay.").
const MIN_VOICEPRINT_MS = 700;
// Under this a voiceprint is "weak": measured on real voices over a call codec,
// 1-2 s clips score only 0.35-0.39 against their own speaker. A weak print
// always joins the closest voice heard so far rather than inventing a new
// person, and does not shift that voice's average.
const WEAK_VOICEPRINT_MS = 2000;
// One-word replies ("Great.", "Okay.") are 0.25-0.7 s. Too short to introduce a
// new person, but picking among voices already heard from a window padded to
// TINY_WINDOW_MS was 96-100% right in tools measurements, where guessing from
// the neighbouring line is close to a coin flip in a quick exchange.
const TINY_VOICEPRINT_MS = 250;
const TINY_WINDOW_MS = 500;
// The end-of-meeting pass compares groups by their average pairwise score,
// which runs lower than live matching against a running average. Measured on
// 10 calls (3-6 people, clean and Opus-24k): 0.35-0.40 all 100%, 0.30 merges
// people, 0.45 splits one. The env var is for tools/test-speakers-accuracy.js.
const LINK_THRESHOLD = Number(process.env.YAPANESE_LINK_THRESHOLD) || 0.38;
// At the end of a meeting a voice counts as a person only with this much
// evidence: two full sentences, or one long one. On a 3-person call (Dec 6)
// the saved transcript had six "speakers"; every extra one had only ever said
// one to four words. A voice with less is folded into the closest real one.
const MIN_VOICE_LINES = 2;
const MIN_VOICE_MS = 8000;

function normalize(v) {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  s = Math.sqrt(s) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / s;
  return out;
}

function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/** Live matching. assign() returns the voice number for one voiceprint. */
function createVoiceTracker({ threshold = VOICE_THRESHOLD } = {}) {
  const voices = [];   // { sum: Float32Array }
  return {
    assign(embedding, { weak = false } = {}) {
      const e = normalize(embedding);
      let best = -1;
      let bestSim = -2;
      voices.forEach((v, i) => {
        const sim = dot(e, normalize(v.sum));
        if (sim > bestSim) { bestSim = sim; best = i; }
      });
      // One short line is not enough to introduce a new person.
      if (weak && best >= 0) return best + 1;
      if (best >= 0 && bestSim >= threshold) {
        const sum = voices[best].sum;
        for (let i = 0; i < sum.length; i++) sum[i] += e[i];
        return best + 1;
      }
      voices.push({ sum: Float32Array.from(e) });
      return voices.length;
    },
    /** Closest known voice, or null if none yet. Never adds or changes one. */
    nearest(embedding) {
      const e = normalize(embedding);
      let best = null;
      let bestSim = -2;
      voices.forEach((v, i) => {
        const sim = dot(e, normalize(v.sum));
        if (sim > bestSim) { bestSim = sim; best = i + 1; }
      });
      return best;
    },
    count: () => voices.length,
  };
}

/**
 * Group every voiceprint at once (agglomerative, centroid linkage): keep
 * merging the two most alike groups until no two are alike enough. Returns a
 * group index per voiceprint, numbered in order of first appearance.
 */
function clusterAll(embeddings, threshold = LINK_THRESHOLD) {
  const n = embeddings.length;
  if (!n) return [];
  const unit = embeddings.map(normalize);
  const members = embeddings.map((_, i) => [i]);
  const alive = new Array(n).fill(true);
  // Average linkage: how alike two groups are is the mean over every pair of
  // lines between them. Comparing group averages instead (centroid linkage)
  // flatters big groups and merged two real people on a 6-person call.
  const sim = new Float64Array(n * n);
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) sim[i * n + j] = dot(unit[i], unit[j]);
  const at = (i, j) => (i < j ? sim[i * n + j] : sim[j * n + i]);

  for (;;) {
    let bi = -1;
    let bj = -1;
    let best = -2;
    for (let i = 0; i < n; i++) {
      if (!alive[i]) continue;
      for (let j = i + 1; j < n; j++) {
        if (alive[j] && sim[i * n + j] > best) { best = sim[i * n + j]; bi = i; bj = j; }
      }
    }
    if (bi < 0 || best < threshold) break;
    const ni = members[bi].length;
    const nj = members[bj].length;
    for (let k = 0; k < n; k++) {
      if (!alive[k] || k === bi || k === bj) continue;
      const s = (ni * at(bi, k) + nj * at(bj, k)) / (ni + nj);
      if (k < bi) sim[k * n + bi] = s; else sim[bi * n + k] = s;
    }
    members[bi].push(...members[bj]);
    alive[bj] = false;
  }

  const raw = new Array(n);
  members.forEach((m, c) => { if (alive[c]) for (const i of m) raw[i] = c; });
  const order = new Map();
  return raw.map((c) => {
    if (!order.has(c)) order.set(c, order.size);
    return order.get(c);
  });
}

/**
 * Turn final-pass groups back into voice numbers, reusing the live number that
 * most of each group's lines already had, so a name given during the meeting
 * stays on the right person. Groups no live number fits get a fresh one.
 */
function carryIds(liveIds, groups) {
  const counts = new Map();   // "group|id" -> n
  groups.forEach((g, i) => {
    const k = `${g}|${liveIds[i]}`;
    counts.set(k, (counts.get(k) || 0) + 1);
  });
  const pairs = [...counts.entries()]
    .map(([k, n]) => { const [g, id] = k.split('|').map(Number); return { g, id, n }; })
    .sort((x, y) => y.n - x.n || x.g - y.g || x.id - y.id);
  const groupId = new Map();
  const used = new Set();
  for (const { g, id } of pairs) {
    if (groupId.has(g) || used.has(id)) continue;
    groupId.set(g, id);
    used.add(id);
  }
  let next = Math.max(0, ...liveIds, ...used) + 1;
  return groups.map((g) => {
    if (!groupId.has(g)) { groupId.set(g, next); used.add(next); next++; }
    return groupId.get(g);
  });
}

/**
 * The end-of-meeting pass. items: [{ print, voice, weak }] in time order.
 * Strong prints are regrouped together (keeping live numbers where they agree);
 * weak ones then join the closest resulting group. Returns a voice per item
 * (null where there was no print).
 */
function finalVoices(items, threshold = LINK_THRESHOLD) {
  const strong = items.map((it, i) => (it.print && !it.weak && !it.tiny ? i : -1)).filter((i) => i >= 0);
  if (!strong.length) return items.map((it) => it.voice ?? null);
  const out = items.map((it) => (it.print ? it.voice ?? null : it.voice ?? null));
  const groups = clusterAll(strong.map((i) => items[i].print), threshold);
  const ids = carryIds(strong.map((i) => items[i].voice), groups);
  foldThinVoices(strong.map((i) => items[i]), ids);
  const sums = new Map();
  strong.forEach((i, k) => {
    out[i] = ids[k];
    const e = normalize(items[i].print);
    const sum = sums.get(ids[k]) || new Float32Array(e.length);
    for (let d = 0; d < e.length; d++) sum[d] += e[d];
    sums.set(ids[k], sum);
  });
  const centroids = [...sums.entries()].map(([id, sum]) => ({ id, c: normalize(sum) }));
  // Weak and tiny lines join the closest voice: one short line is not enough
  // to introduce a new person.
  items.forEach((it, i) => {
    if (!it.print || !(it.weak || it.tiny)) return;
    out[i] = closest(normalize(it.print), centroids);
  });
  return out;
}

function closest(e, centroids) {
  let best = null;
  let bestSim = -2;
  for (const { id, c } of centroids) {
    const s = dot(e, c);
    if (s > bestSim) { bestSim = s; best = id; }
  }
  return best;
}

/**
 * The evidence rule, in place on ids: a voice with fewer than MIN_VOICE_LINES
 * strong lines and under MIN_VOICE_MS of them is not a person; each of its
 * lines moves to the closest voice that is. When no voice has enough yet (a
 * short meeting) nothing moves.
 */
function foldThinVoices(strongItems, ids) {
  const evidence = new Map();   // id -> { lines, ms }
  strongItems.forEach((it, k) => {
    const e = evidence.get(ids[k]) || { lines: 0, ms: 0 };
    e.lines++;
    const ms = (it.endMs ?? 0) - (it.startMs ?? 0);
    if (ms > 0) e.ms += ms;
    evidence.set(ids[k], e);
  });
  const real = new Set([...evidence].filter(([, e]) => e.lines >= MIN_VOICE_LINES || e.ms >= MIN_VOICE_MS).map(([id]) => id));
  if (!real.size || real.size === evidence.size) return;
  const sums = new Map();
  strongItems.forEach((it, k) => {
    if (!real.has(ids[k])) return;
    const e = normalize(it.print);
    const sum = sums.get(ids[k]) || new Float32Array(e.length);
    for (let d = 0; d < e.length; d++) sum[d] += e[d];
    sums.set(ids[k], sum);
  });
  const centroids = [...sums.entries()].map(([id, sum]) => ({ id, c: normalize(sum) }));
  strongItems.forEach((it, k) => {
    if (!real.has(ids[k])) ids[k] = closest(normalize(it.print), centroids);
  });
}

/** Lines too short for a voiceprint take the voice of the nearest Them line. */
function fillShortLines(lines) {
  const known = lines.filter((l) => l.speaker === 'Them' && l.voice != null);
  return lines.map((l) => {
    if (l.speaker !== 'Them' || l.voice != null || !known.length) return l;
    const mid = (l.startMs + l.endMs) / 2;
    let best = known[0];
    let gap = Infinity;
    for (const k of known) {
      const d = mid < k.startMs ? k.startMs - mid : mid > k.endMs ? mid - k.endMs : 0;
      if (d < gap) { gap = d; best = k; }
    }
    return { ...l, voice: best.voice };
  });
}

/** What the transcript calls a line's speaker. */
function displayLabel(line, { voices, names }) {
  if (line.speaker !== 'Them') return line.speaker;
  if (line.voice != null && names[line.voice]) return names[line.voice];
  if (voices < 2 || line.voice == null) return 'Them';
  return `Speaker ${line.voice}`;
}

/**
 * The voiceprint model, loaded from the native addon. Returns null when the
 * addon or the model is missing, and meeting mode carries on with "Them".
 */
function createEmbedder(modelPath, log = () => {}) {
  try {
    const fs = require('node:fs');
    if (!modelPath || !fs.existsSync(modelPath)) return null;
    const sherpa = require('sherpa-onnx-node');
    const extractor = new sherpa.SpeakerEmbeddingExtractor({
      model: modelPath, numThreads: 2, debug: 0, provider: 'cpu',
    });
    return {
      embed(samples, sampleRate = 16000) {
        const stream = extractor.createStream();
        stream.acceptWaveform({ samples, sampleRate });
        stream.inputFinished();
        if (!extractor.isReady(stream)) return null;
        // false: copy the result out. Electron forbids the addon's default of
        // handing back memory it still owns ("External buffers are not allowed").
        return Float32Array.from(extractor.compute(stream, false));
      },
    };
  } catch (err) {
    log('speakers: voiceprint model unavailable —', err.message);
    return null;
  }
}

module.exports = {
  VOICE_THRESHOLD, LINK_THRESHOLD, MIN_VOICE_LINES, MIN_VOICE_MS, MIN_VOICEPRINT_MS, WEAK_VOICEPRINT_MS,
  TINY_VOICEPRINT_MS, TINY_WINDOW_MS,
  createVoiceTracker, clusterAll, carryIds, finalVoices, fillShortLines, displayLabel, createEmbedder, normalize,
};
