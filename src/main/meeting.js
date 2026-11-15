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

function shiftLines(lines, offsetMs, speaker) {
  return lines.map((l) => ({
    startMs: l.startMs + offsetMs, endMs: l.endMs + offsetMs, text: l.text, speaker,
  }));
}

function mergeLines(lines) {
  return [...lines].sort((a, b) => a.startMs - b.startMs);
}

function formatClock(ms) {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** Consecutive lines from one speaker read as one turn. */
function formatTranscript({ title, lines }) {
  const turns = [];
  for (const l of mergeLines(lines)) {
    const last = turns[turns.length - 1];
    if (last && last.speaker === l.speaker) last.text += ` ${l.text}`;
    else turns.push({ speaker: l.speaker, startMs: l.startMs, text: l.text });
  }
  const body = turns.map((t) => `[${formatClock(t.startMs)}] ${t.speaker}: ${t.text}`);
  return [title, '', ...body, ''].join('\n');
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
function createSession({ outDir, tempDir, transcribeSegment, now = () => new Date(), log = () => {} }) {
  const startedAt = now();
  const title = meetingTitle(startedAt);
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(tempDir, { recursive: true });
  const filePath = path.join(outDir, meetingFileName(startedAt));

  const lines = [];
  let queue = Promise.resolve();
  let segments = 0;
  let failures = 0;
  let seq = 0;

  const text = () => formatTranscript({ title, lines });
  const write = () => {
    try { fs.writeFileSync(filePath, text(), 'utf8'); }
    catch (err) { log('meeting: write failed —', err.message); }
  };
  write();

  return {
    filePath,
    startedAt,

    addSegment({ speaker, offsetMs, pcm, sampleRate }) {
      const wavPath = path.join(tempDir, `seg-${startedAt.getTime()}-${++seq}-${speaker}.wav`);
      const durationSeconds = pcm.length / 2 / sampleRate;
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
          lines.push(...shiftLines(parseTimestamped(res.text), offsetMs, speaker));
          write();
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
      write();
      return { filePath, text: text(), lineCount: lines.length, segments, failures };
    },
  };
}

module.exports = {
  parseTimestamped, shiftLines, mergeLines, formatClock, formatTranscript,
  meetingFileName, meetingTitle, wavBuffer, createSession,
};
