'use strict';

const path = require('node:path');
const { Worker } = require('node:worker_threads');

/**
 * Merge sherpa tokens + timestamps (seconds) into words. A token starting with
 * the SentencePiece mark or a space begins a new word. With durations (TDT
 * gives one per token) a word ends where its last token's sound ends, so a
 * pause after it stays a pause: meeting mode needs that to split lines and to
 * take a voiceprint of the word rather than the silence after it. Without
 * durations a word ends where the next one starts, the last 0.2 s after its
 * final token.
 */
function tokensToWords(tokens, timestamps, durations) {
  if (!Array.isArray(tokens) || !timestamps || tokens.length === 0 || timestamps.length < tokens.length) return [];
  const hasDur = durations && durations.length >= tokens.length;
  const raw = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = String(tokens[i]);
    const startsWord = t.startsWith('\u2581') || t.startsWith(' ') || raw.length === 0;
    const piece = t.replace(/^[\u2581 ]+/, '');
    const soundEnd = hasDur ? timestamps[i] + Math.max(0, durations[i]) : null;
    if (startsWord) raw.push({ start: timestamps[i], last: timestamps[i], soundEnd, text: piece });
    else {
      const w = raw[raw.length - 1];
      w.text += piece;
      w.last = timestamps[i];
      if (hasDur) w.soundEnd = soundEnd;
    }
  }
  const words = [];
  raw.forEach((w, i) => {
    if (!w.text) return;
    const next = i + 1 < raw.length ? raw[i + 1].start : null;
    let endSec;
    if (hasDur) endSec = next != null ? Math.min(w.soundEnd, next) : w.soundEnd;
    else endSec = next != null ? next : w.last + 0.2;
    if (endSec <= w.start) endSec = w.start + 0.04;
    words.push({ startMs: Math.round(w.start * 1000), endMs: Math.round(endSec * 1000), text: w.text });
  });
  return words;
}

/**
 * Parakeet behind the engine contract, running in a worker thread so the
 * model's load and decode never block the main process. The model loads once;
 * requests are answered by id. If the worker dies, pending requests fail and
 * the next transcribe starts a fresh worker.
 */
function createParakeetEngine(modelDir, { workerPath = path.join(__dirname, 'parakeet-worker.js') } = {}) {
  // One record per worker life: its own pending requests, so a stale worker's
  // late exit can never fail a newer worker's requests.
  let cur = null; // { w, pending, ready }
  let nextId = 1;
  let closed = false;

  function failAll(rec, error, extra = {}) {
    for (const [, p] of rec.pending) p.resolve({ ok: false, error, ...extra });
    rec.pending.clear();
  }

  function retire(rec) {
    if (cur === rec) cur = null;
  }

  function spawn() {
    const w = new Worker(workerPath);
    const rec = { w, pending: new Map(), ready: null };
    cur = rec;
    rec.ready = new Promise((resolve) => {
      w.on('message', (msg) => {
        if (msg.type === 'ready') resolve({ ok: true });
        else if (msg.type === 'load-error') resolve({ ok: false, error: msg.error });
        else if (rec.pending.has(msg.id)) {
          const p = rec.pending.get(msg.id);
          rec.pending.delete(msg.id);
          p.resolve(msg);
        }
      });
      const die = (error) => {
        retire(rec);
        resolve({ ok: false, error });
        failAll(rec, error);
      };
      w.on('error', (err) => die(`Parakeet worker failed: ${err.message}`));
      w.on('exit', (code) => die(`Parakeet worker exited (${code})`));
      w.postMessage({ type: 'load', modelDir });
    });
    return rec;
  }

  async function transcribe({ wavPath }) {
    const started = Date.now();
    const done = (res) => ({ ...res, elapsedMs: Date.now() - started });
    if (closed) return done({ ok: false, error: 'Parakeet engine is closed', closed: true });
    try {
      const rec = cur || spawn();
      const loaded = await rec.ready;
      if (!loaded.ok) {
        // A failed load leaves the worker useless; drop it so the next call retries.
        retire(rec);
        rec.w.terminate();
        return done({ ok: false, error: loaded.error });
      }
      const id = nextId++;
      const reply = await new Promise((resolve) => {
        rec.pending.set(id, { resolve });
        try { rec.w.postMessage({ id, wavPath }); } catch (err) { rec.pending.delete(id); resolve({ ok: false, error: err.message }); }
      });
      if (!reply.ok) return done({ ok: false, error: reply.error, ...(reply.closed ? { closed: true } : {}) });
      const words = tokensToWords(reply.tokens, reply.timestamps, reply.durations);
      return done({ ok: true, text: reply.text, ...(words.length ? { words } : {}) });
    } catch (err) {
      return done({ ok: false, error: err.message });
    }
  }

  async function close() {
    closed = true;
    const rec = cur;
    cur = null;
    if (rec) {
      failAll(rec, 'Parakeet engine is closed', { closed: true });
      await rec.w.terminate();
    }
  }

  return { id: 'parakeet', transcribe, close };
}

module.exports = { createParakeetEngine, tokensToWords };
