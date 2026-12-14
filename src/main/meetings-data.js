'use strict';

/**
 * What the Meetings view reads from disk: a day's meetings and dictations,
 * loudness envelopes from kept audio, and the one guard on which audio files
 * a renderer may ask for. Tested in tools/test-meetings-data.js.
 *
 * Meeting audio lives beside its transcript in "<name> audio/", listed in
 * manifest.json as { sampleRate, segments: [{ kind, speaker, offsetMs, file }] }.
 * Kept dictations are "YYYY-MM-DD HHMMSS Dictation.wav" in Yapanese Recordings.
 */
const fs = require('node:fs');
const path = require('node:path');
const { parseMeeting, meetingDate } = require('../renderer/palette-logic');

const SIDES = ['Me', 'Them'];
const pad = (n) => String(n).padStart(2, '0');
const localDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const baseName = (p) => String(p || '').split(/[\\/]/).pop();

/** Loudness of a 16-bit mono WAV, `rate` values a second, each 0..1. */
function peaksOf(buf, rate = 10) {
  try {
    if (!Buffer.isBuffer(buf) || buf.length < 44) return null;
    if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
    let pos = 12;
    let sampleRate = 0;
    let channels = 0;
    let bits = 0;
    while (pos + 8 <= buf.length) {
      const id = buf.toString('ascii', pos, pos + 4);
      const size = buf.readUInt32LE(pos + 4);
      const body = pos + 8;
      if (id === 'fmt ') {
        channels = buf.readUInt16LE(body + 2);
        sampleRate = buf.readUInt32LE(body + 4);
        bits = buf.readUInt16LE(body + 14);
      } else if (id === 'data') {
        if (channels !== 1 || bits !== 16 || !sampleRate) return null;
        const end = Math.min(buf.length, body + size);
        const count = Math.floor((end - body) / 2);
        const per = Math.max(1, Math.round(sampleRate / rate));
        const peaks = [];
        for (let start = 0; start < count; start += per) {
          let max = 0;
          const stop = Math.min(count, start + per);
          for (let i = start; i < stop; i++) {
            const v = Math.abs(buf.readInt16LE(body + i * 2));
            if (v > max) max = v;
          }
          peaks.push(Math.round((max / 32768) * 1000) / 1000);
        }
        return { sampleRate, durationMs: Math.round((count / sampleRate) * 1000), peaks };
      }
      pos = body + size + (size % 2);
    }
    return null;
  } catch {
    return null;
  }
}

/** One envelope per side, each segment's loudness placed at its offset. */
function sideEnvelopes(audioDir, manifest, rate = 10) {
  const sides = { Me: [], Them: [] };
  for (const seg of (manifest && manifest.segments) || []) {
    const lane = sides[seg.speaker];
    if (!lane || !seg.file || baseName(seg.file) !== seg.file) continue;
    let p = null;
    try { p = peaksOf(fs.readFileSync(path.join(audioDir, seg.file)), rate); } catch {}
    if (!p) continue;
    const at = Math.round(((Number(seg.offsetMs) || 0) / 1000) * rate);
    while (lane.length < at + p.peaks.length) lane.push(0);
    p.peaks.forEach((v, i) => { lane[at + i] = Math.max(lane[at + i], v); });
  }
  const len = Math.max(...SIDES.map((s) => sides[s].length));
  for (const s of SIDES) while (sides[s].length < len) sides[s].push(0);
  return { rate, startMs: 0, sides };
}

/** The kept copy of a dictation, by its local start time to the second. */
function recordingFor(entry, dir) {
  const d = new Date(entry && entry.startedAt);
  if (Number.isNaN(d.getTime())) return null;
  const name = `${localDate(d)} ${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())} Dictation.wav`;
  const p = path.join(dir, name);
  return fs.existsSync(p) ? p : null;
}

function audioDirFor(meetingsDir, file) {
  return path.join(meetingsDir, `${file.replace(/\.txt$/i, '')} audio`);
}

function readManifest(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')); } catch { return null; }
}

function meetingFiles(meetingsDir) {
  try { return fs.readdirSync(meetingsDir).filter((f) => / Meeting\.txt$/i.test(f) && meetingDate(f)); } catch { return []; }
}

function titleOf(text, file) {
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    return /^\[\d+:\d{2}:\d{2}\]/.test(line) ? file.replace(/\.txt$/i, '') : line;
  }
  return file.replace(/\.txt$/i, '');
}

function loadMeeting(meetingsDir, file, history) {
  let text = '';
  try { text = fs.readFileSync(path.join(meetingsDir, file), 'utf8'); } catch {}
  const [d, t] = meetingDate(file).split('T');
  const [y, mo, da] = d.split('-').map(Number);
  const [h, mi] = t.split(':').map(Number);
  const entry = history.find((e) => e.kind === 'meeting' && baseName(e.filePath) === file);
  const startedAt = entry && !Number.isNaN(Date.parse(entry.startedAt))
    ? Date.parse(entry.startedAt)
    : new Date(y, mo - 1, da, h, mi).getTime();
  const dir = audioDirFor(meetingsDir, file);
  const manifest = readManifest(dir);
  return {
    file,
    title: titleOf(text, file),
    startedAt,
    durationMs: entry && Number.isFinite(entry.durationMs) ? entry.durationMs : null,
    mode: (entry && entry.languageMode) || null,
    lines: parseMeeting(text, file).map(({ clock, speaker, text: said }) => ({ clock, speaker, text: said })),
    audio: manifest ? sideEnvelopes(dir, manifest) : null,
  };
}

/** Everything that happened on one local day, in time order. */
function loadDay({ date, meetingsDir, recordingsDir, history = [] }) {
  const meetings = meetingFiles(meetingsDir)
    .filter((f) => meetingDate(f).slice(0, 10) === date)
    .map((f) => loadMeeting(meetingsDir, f, history))
    .sort((a, b) => a.startedAt - b.startedAt);
  const dictations = history
    .filter((e) => e.kind !== 'meeting' && !Number.isNaN(Date.parse(e.startedAt)) && localDate(new Date(e.startedAt)) === date)
    .map((e) => {
      const kept = recordingsDir ? recordingFor(e, recordingsDir) : null;
      let p = null;
      if (kept) { try { p = peaksOf(fs.readFileSync(kept)); } catch {} }
      return { id: e.id, startedAt: Date.parse(e.startedAt), durationMs: e.durationMs || 0, peaks: p ? p.peaks : null };
    })
    .sort((a, b) => a.startedAt - b.startedAt);
  return { date, meetings, dictations };
}

/** Every day with a meeting or a dictation, newest first. */
function listDays({ meetingsDir, history = [] }) {
  const days = new Set(meetingFiles(meetingsDir).map((f) => meetingDate(f).slice(0, 10)));
  for (const e of history) {
    if (e.kind === 'meeting' || Number.isNaN(Date.parse(e.startedAt))) continue;
    days.add(localDate(new Date(e.startedAt)));
  }
  return [...days].sort().reverse();
}

function isMeetingFile(file) {
  return typeof file === 'string' && baseName(file) === file && file !== '..' && / Meeting\.txt$/i.test(file);
}

/** A meeting transcript to open, only if it is a meeting file that exists there. */
function meetingPath(meetingsDir, file) {
  if (!isMeetingFile(file)) return null;
  const p = path.join(meetingsDir, file);
  return fs.existsSync(p) ? p : null;
}

/** The meeting's kept audio, in manifest order, for playback. */
function segments(meetingsDir, file) {
  if (!isMeetingFile(file)) return [];
  const manifest = readManifest(audioDirFor(meetingsDir, file));
  return ((manifest && manifest.segments) || [])
    .filter((s) => SIDES.includes(s.speaker) && typeof s.file === 'string' && baseName(s.file) === s.file)
    .map((s) => ({ side: s.speaker, offsetMs: Number(s.offsetMs) || 0, segFile: s.file }));
}

/**
 * Where a requested segment lives, or null. Only a file this meeting's own
 * manifest lists, resolved inside this meeting's own audio folder.
 */
function segmentPath(meetingsDir, file, segFile) {
  if (!isMeetingFile(file) || typeof segFile !== 'string' || baseName(segFile) !== segFile) return null;
  if (!segments(meetingsDir, file).some((s) => s.segFile === segFile)) return null;
  const dir = path.resolve(audioDirFor(meetingsDir, file));
  const p = path.resolve(dir, segFile);
  return path.dirname(p) === dir ? p : null;
}

module.exports = { peaksOf, sideEnvelopes, recordingFor, loadDay, listDays, meetingPath, segments, segmentPath };
