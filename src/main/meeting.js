'use strict';

/**
 * Meeting mode: the parts that do not need Electron.
 *
 * The capture window sends audio in segments, one stream for the microphone
 * ("Me") and one for whatever the computer is playing ("Them"). Each segment is
 * transcribed with timestamps, shifted to its place in the meeting, and the two
 * speakers are merged by time into one transcript.
 */

const fs = require('node:fs');
const path = require('node:path');
const { isNonSpeech } = require('./transcriber');
const voices = require('./speakers');
const bleed = require('./bleed');

const STAMP = /^\s*\[(\d+):(\d\d):(\d\d)[.,](\d{3})\s*-->\s*(\d+):(\d\d):(\d\d)[.,](\d{3})\]\s*(.*)$/;

function toMs(h, m, s, ms) {
  return ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1000 + Number(ms);
}

/** whisper-cli stdout without `-nt` -> [{ startMs, endMs, text }] */
function parseTimestamped(stdout) {
  const out = [];
  for (const raw of String(stdout || '').split(/\r?\n/)) {
    const m = STAMP.exec(raw);
    if (!m) continue;
    const text = m[9].trim();
    if (!text || isNonSpeech(text)) continue;
    out.push({ startMs: toMs(m[1], m[2], m[3], m[4]), endMs: toMs(m[5], m[6], m[7], m[8]), text });
  }
  return out;
}

// A pause this long between words ends a sentence even without punctuation.
const SENTENCE_GAP_MS = 700;

/**
 * Whisper's own lines can glue two people together ("Okay. Let us keep an eye
 * on that" — the "Okay." was someone else). Asked for word timestamps instead,
 * the sentences are rebuilt here, ending at every . ? ! or long pause, so a
 * one-word reply keeps its own timing and gets its own voice.
 */
function groupSentences(words) {
  const out = [];
  let cur = null;
  for (const w of words) {
    if (cur && w.startMs - cur.endMs > SENTENCE_GAP_MS) { out.push(cur); cur = null; }
    if (!cur) cur = { startMs: w.startMs, endMs: w.endMs, text: w.text };
    else { cur.endMs = w.endMs; cur.text += ` ${w.text}`; }
    if (/[.?!]["')\]]?$/.test(w.text)) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Whisper sometimes loops on a short word at the start of a clip and writes
 * "Okay. Okay. Okay. ..." A sentence identical to the one just before it is
 * folded into it (a real "okay, okay" loses one word, which is harmless).
 */
function dropRepeats(sentences) {
  const out = [];
  let lastKey = null;
  for (const s of sentences) {
    const key = words(s.text).join(' ');
    if (key && key === lastKey) { out[out.length - 1] = { ...out[out.length - 1], endMs: s.endMs }; continue; }
    out.push(s);
    lastKey = key;
  }
  return out;
}

function shiftLines(lines, offsetMs, speaker) {
  return lines.map((l) => ({
    startMs: l.startMs + offsetMs, endMs: l.endMs + offsetMs, text: l.text, speaker,
  }));
}

function mergeLines(lines) {
  return [...lines].sort((a, b) => a.startMs - b.startMs);
}

const ECHO_WINDOW_MS = 4000;
// A one- or two-word echo has to overlap the Them line it came from, give or take this.
const SHORT_ECHO_MS = 500;

// Whisper spells the same spoken word more than one way.
const SAME_WORD = { ok: 'okay', yeah: 'yes', yep: 'yes' };

function words(text) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').split(/\s+/).filter(Boolean)
    .map((w) => SAME_WORD[w] || w);
}

/**
 * Without headphones the microphone hears the call through the speakers, so
 * the other side's words come back a second time as "Me". Echo cancellation
 * catches some of it, not all. A Me line is an echo when most of its words were
 * just said by Them, within a few seconds. Short lines ("Yes.") are only dropped
 * when they match a Them line exactly, or every word of them is inside a Them
 * line playing at that same moment, so a real one-word reply survives.
 */
function dropEchoes(lines) {
  const them = lines.filter((l) => l.speaker === 'Them');
  if (!them.length) return lines;
  return lines.filter((l) => {
    if (l.speaker !== 'Me') return true;
    const near = them.filter((t) => t.startMs <= l.endMs + ECHO_WINDOW_MS
                                 && t.endMs >= l.startMs - ECHO_WINDOW_MS);
    if (!near.length) return true;
    const mine = words(l.text);
    if (mine.length < 3) {
      const key = mine.join(' ');
      if (near.some((t) => words(t.text).join(' ') === key)) return false;
      const during = near.filter((t) => t.startMs <= l.endMs + SHORT_ECHO_MS && t.endMs >= l.startMs - SHORT_ECHO_MS);
      return !during.some((t) => { const w = new Set(words(t.text)); return mine.every((x) => w.has(x)); });
    }
    const heard = new Set(near.flatMap((t) => words(t.text)));
    const shared = mine.filter((w) => heard.has(w)).length;
    if (shared / mine.length >= 0.7) return false;
    // Playing at the very same moment, a mangled echo ("signed it off" heard as
    // "side of off") is caught at half its words: someone talking over the
    // other person does not repeat half of what they are saying.
    const during = near.filter((t) => t.startMs <= l.endMs + SHORT_ECHO_MS && t.endMs >= l.startMs - SHORT_ECHO_MS);
    const now = new Set(during.flatMap((t) => words(t.text)));
    return mine.filter((w) => now.has(w)).length / mine.length < 0.5;
  });
}

function formatClock(ms) {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** Consecutive lines from one speaker read as one turn. A line's `label`
 *  (Speaker 2, a name) wins over its side of the call (Me / Them). */
const REMOVED_HEADING = 'Removed as speaker echo (check if any of these were you):';

function formatTranscript({ title, lines, removed = [] }) {
  const turns = [];
  for (const l of mergeLines(dropEchoes(lines))) {
    const who = l.label || l.speaker;
    const last = turns[turns.length - 1];
    if (last && last.speaker === who) last.text += ` ${l.text}`;
    else turns.push({ speaker: who, startMs: l.startMs, text: l.text });
  }
  const body = turns.map((t) => `[${formatClock(t.startMs)}] ${t.speaker}: ${t.text}`);
  // Lines dropped as speaker echo stay recoverable: a real sentence of the
  // user's wrongly judged as echo must not vanish from the saved transcript.
  const tail = removed.length
    ? ['', REMOVED_HEADING, ...removed.map((l) => `[${formatClock(l.startMs)}] ${l.speaker}: ${l.text}`)]
    : [];
  return [title, '', ...body, ...tail, ''].join('\n');
}

const pad = (n) => String(n).padStart(2, '0');

function meetingFileName(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())} Meeting.txt`;
}

function meetingTitle(d) {
  return `Meeting ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** A complete 16-bit mono WAV in one buffer. Segments are under a minute. */
function wavBuffer(pcm, sampleRate) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/**
 * One meeting. Segments are transcribed one at a time, in arrival order, so
 * whisper never competes with itself for the CPU or GPU. The transcript file is
 * rewritten after every segment: a crash or a forced quit loses at most the
 * segment in flight.
 *
 * transcribeSegment({ wavPath, durationSeconds }) -> { ok, text, error }
 */
function createSession({
  outDir, tempDir, transcribeSegment, onLines = () => {}, now = () => new Date(), log = () => {},
  // (Float32Array samples at 16 kHz) -> voiceprint, or null. Without it every
  // remote line is simply "Them".
  embedVoice = null,
  // Opt-in (Settings ▸ Meetings): keep every piece of audio in "<name> audio/"
  // beside the transcript, with a manifest, so tools/replay-meeting.js can run
  // the meeting again through newer code.
  keepAudio = false,
  // The user's word fixes, run on each finished line (not on single engine
  // words, so a fix for a two-word phrase still applies).
  fixText = (t) => t,
}) {
  const startedAt = now();
  const title = meetingTitle(startedAt);
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(tempDir, { recursive: true });
  const filePath = path.join(outDir, meetingFileName(startedAt));
  const audioDir = keepAudio ? filePath.replace(/\.txt$/, ' audio') : null;
  const kept = { sampleRate: null, segments: [] };
  /** Saves one piece of audio for replay; never stops the meeting if it fails. */
  function keep(kind, { speaker, offsetMs, pcm, sampleRate }) {
    if (!audioDir) return;
    try {
      fs.mkdirSync(audioDir, { recursive: true });
      const file = `${String(kept.segments.length + 1).padStart(4, '0')}-${kind}-${speaker}-${offsetMs}.wav`;
      fs.writeFileSync(path.join(audioDir, file), wavBuffer(pcm, sampleRate));
      kept.sampleRate = sampleRate;
      kept.segments.push({ kind, speaker, offsetMs, file });
      fs.writeFileSync(path.join(audioDir, 'manifest.json'), JSON.stringify(kept, null, 1), 'utf8');
    } catch (err) {
      log('meeting: keeping audio failed —', err.message);
    }
  }

  const lines = [];
  // Loudness of each side, for telling speaker bleed from the person's voice.
  const levels = { Me: bleed.createLevels(), Them: bleed.createLevels() };
  const tracker = voices.createVoiceTracker();
  const names = {};
  let queue = Promise.resolve();
  let segments = 0;
  let failures = 0;
  let seq = 0;
  let quietSegments = 0;

  /** The transcript as people see it: echoes dropped, short lines given the
   *  voice around them, every line labelled. Voiceprints are left out. */
  const view = () => {
    const heardOnly = bleed.dropBleed(lines, levels.Me, levels.Them);
    const shown = mergeLines(dropEchoes(voices.fillShortLines(heardOnly)));
    const heard = new Set(shown.filter((l) => l.speaker === 'Them' && l.voice != null).map((l) => l.voice)).size;
    return shown.map((l) => ({
      startMs: l.startMs,
      endMs: l.endMs,
      text: l.text,
      speaker: l.speaker,
      voice: l.voice ?? null,
      label: voices.displayLabel(l, { voices: heard, names }),
    }));
  };
  /** Me lines judged to be the call heard through the speakers: hidden from
   *  the live view, listed at the end of the saved transcript. */
  const removedAsEcho = () => bleed.splitBleed(lines, levels.Me, levels.Them).dropped;
  const text = () => formatTranscript({ title, lines: view(), removed: removedAsEcho() });
  const write = () => {
    try { fs.writeFileSync(filePath, text(), 'utf8'); }
    catch (err) { log('meeting: write failed —', err.message); }
  };
  write();

  /** Live: a voiceprint per line long enough to have one, matched to the
   *  voices heard so far. */
  function labelVoices(parsed, fresh, pcm, sampleRate) {
    const total = pcm.length / 2;
    parsed.forEach((p, i) => {
      fresh[i].voice = null;
      const length = p.endMs - p.startMs;
      if (length < voices.TINY_VOICEPRINT_MS) return;
      const tiny = length < voices.MIN_VOICEPRINT_MS;
      // A one-word reply is padded out to a usable window around its middle.
      const pad = tiny ? Math.max(0, (voices.TINY_WINDOW_MS - length) / 2) : 0;
      const from = Math.max(0, Math.floor(((p.startMs - pad) / 1000) * sampleRate));
      const to = Math.min(total, Math.ceil(((p.endMs + pad) / 1000) * sampleRate));
      if (to - from < (voices.TINY_VOICEPRINT_MS / 1000) * sampleRate) return;
      const samples = new Float32Array(to - from);
      for (let k = 0; k < samples.length; k++) samples[k] = pcm.readInt16LE((from + k) * 2) / 32768;
      try {
        const print = embedVoice(samples);
        if (!print) return;
        const weak = length < voices.WEAK_VOICEPRINT_MS;
        Object.defineProperty(fresh[i], 'print', { value: print, enumerable: false });
        Object.defineProperty(fresh[i], 'weak', { value: weak, enumerable: false });
        Object.defineProperty(fresh[i], 'tiny', { value: tiny, enumerable: false });
        fresh[i].voice = tiny ? tracker.nearest(print) : tracker.assign(print, { weak });
      } catch (err) {
        log('meeting: voiceprint failed —', err.message);
      }
    });
  }

  /** At the end: group every voiceprint again with all of them in view, keeping
   *  the live numbers (and so the names) wherever the two agree. */
  function regroupVoices() {
    const printed = lines.filter((l) => l.print);
    if (printed.length < 2 || printed.length > 3000) return;
    try {
      const ids = voices.finalVoices(printed);
      printed.forEach((l, i) => { l.voice = ids[i]; });
    } catch (err) {
      log('meeting: final voice pass failed —', err.message);
    }
  }

  return {
    filePath,
    startedAt,
    lines: view,
    names: () => ({ ...names }),

    /** Name a voice ("Speaker 2" -> "Sarah"); an empty name clears it. */
    rename(voice, name) {
      const clean = String(name || '').trim().slice(0, 60);
      if (clean) names[voice] = clean; else delete names[voice];
      write();
      return view();
    },

    /** A stretch too quiet to transcribe: only its loudness is kept, so the
     *  quiet mic is part of the picture (with headphones it is most of it). */
    addLevels({ speaker, offsetMs, pcm, sampleRate }) {
      levels[speaker]?.add({ offsetMs, pcm, sampleRate });
      quietSegments++;
      keep('levels', { speaker, offsetMs, pcm, sampleRate });
    },

    addSegment({ speaker, offsetMs, pcm, sampleRate }) {
      const wavPath = path.join(tempDir, `seg-${startedAt.getTime()}-${++seq}-${speaker}.wav`);
      const durationSeconds = pcm.length / 2 / sampleRate;
      // On arrival, not after transcribing: a Me line is judged against all
      // the call audio received so far, whatever is still in the queue.
      levels[speaker]?.add({ offsetMs, pcm, sampleRate });
      keep('segment', { speaker, offsetMs, pcm, sampleRate });
      queue = queue.then(async () => {
        try {
          fs.writeFileSync(wavPath, wavBuffer(pcm, sampleRate));
          const res = await transcribeSegment({ wavPath, durationSeconds });
          segments++;
          if (!res.ok) {
            failures++;
            log('meeting: segment failed —', speaker, res.error);
            return;
          }
          // Three shapes of result: engine words (Parakeet, Whisper), Whisper
          // text with timestamps, or plain text from an engine that gives no
          // timings (Qwen), which becomes one line spanning the segment.
          let parsed;
          if (Array.isArray(res.words) && res.words.length) {
            parsed = dropRepeats(groupSentences(res.words)).filter((l) => !isNonSpeech(l.text));
          } else if (/-->/.test(res.text || '')) {
            parsed = dropRepeats(groupSentences(parseTimestamped(res.text)));
          } else {
            const plain = String(res.text || '').trim();
            parsed = plain && !isNonSpeech(plain)
              ? [{ startMs: 0, endMs: Math.round(durationSeconds * 1000), text: plain }]
              : [];
          }
          parsed = parsed.map((l) => ({ ...l, text: fixText(l.text) })).filter((l) => l.text);
          const fresh = shiftLines(parsed, offsetMs, speaker);
          if (!fresh.length) return;
          if (speaker === 'Them' && embedVoice) labelVoices(parsed, fresh, pcm, sampleRate);
          lines.push(...fresh);
          write();
          // The whole cleaned list, not just the new lines: a Them segment
          // arriving late can turn an earlier Me line into a known echo.
          try { onLines(view()); } catch (err) { log('meeting: onLines failed —', err.message); }
        } catch (err) {
          failures++;
          log('meeting: segment error —', err.message);
        } finally {
          try { fs.rmSync(wavPath, { force: true }); } catch {}
        }
      });
      return queue;
    },

    async finish() {
      await queue;
      const bledLines = removedAsEcho();
      const bled = bledLines.length;
      const c = bleed.coupling(levels.Me, levels.Them);
      log(`meeting: speaker bleed — dropped ${bled} Me lines; coupling ${c == null ? 'n/a' : `${c.toFixed(1)} dB`};`,
        `${quietSegments} quiet segments kept as levels`);
      if (bled) log(`meeting: lines removed as speaker echo (listed at the end of the transcript) at ${bledLines.map((l) => formatClock(l.startMs)).join(', ')}`);
      regroupVoices();
      write();
      return { filePath, audioDir: kept.segments.length ? audioDir : null, text: text(), lineCount: lines.length, segments, failures };
    },
  };
}

module.exports = {
  REMOVED_HEADING,
  parseTimestamped, shiftLines, mergeLines, formatClock, formatTranscript,
  meetingFileName, meetingTitle, wavBuffer, createSession, dropEchoes, groupSentences, dropRepeats,
};
