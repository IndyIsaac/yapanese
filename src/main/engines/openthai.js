'use strict';

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const { freePort, httpJson } = require('./qwen');

const HEALTH_TIMEOUT_MS = 120000;
const REQUEST_TIMEOUT_MS = 120000;

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Arguments for whisper-server. OpenThai2.1 needs: the language fixed to Thai
 * (`auto` is broken for it; it still writes English words in Latin), no `-ac`
 * (the audio-context trim wrecks its English), `-nt` (with timestamp tokens it
 * writes English as Thai letters: en 19% vs 2%), beam 5, flash attention (the
 * default; never `-nfa`). VAD matches what the app does for whisper-cli, when
 * its model is on disk. Pure.
 */
function serverArgs({ model, port, vadModel = null, threads = Math.max(2, Math.min(8, os.cpus().length >> 1)) }) {
  const args = ['-m', model, '-t', String(threads), '-l', 'th', '-bs', '5', '-bo', '5', '-mc', '0', '-nt',
    '--host', '127.0.0.1', '--port', String(port)];
  if (vadModel) args.push('--vad', '-vm', vadModel, '-vt', '0.5', '-vspd', '200', '-vsd', '150', '-vp', '60');
  return args;
}

/** whisper-server's verbose_json -> { text, words }, where `words` are the
 *  timed segments [{ startMs, endMs, text }] the meeting code groups into lines.
 *  The server runs with -nt (see serverArgs), which leaves segments untimed;
 *  then `words` is empty and callers use the plain text, as with Qwen. */
// OpenThai was trained on normalised transcripts, so its English comes out the
// way they were written: "i", "don t", "it s", and Thai run straight into the
// English word before or after it ("inทองหล่อ"). Put back what a reader expects.
const THAI = '฀-๿';
const LATIN = 'A-Za-z0-9';
const CONTRACTIONS = [
  [/\b(don|can|won|isn|aren|wasn|weren|didn|doesn|couldn|shouldn|wouldn|haven|hasn|hadn|ain|mustn|needn) t\b/gi, (m) => m.replace(/ t$/i, "'t")],
  [/\b(I|you|we|they|it|he|she|that|there|what|who|where|here|let) (s|m|re|ll|ve|d)\b/gi, (m, w, end) => (
    (end.toLowerCase() === 'm' && w.toLowerCase() !== 'i') ? m : `${w}'${end}`)],
];
function tidyOpenThaiText(text) {
  let t = String(text || '');
  t = t.replace(new RegExp(`([${LATIN}])([${THAI}])`, 'g'), '$1 $2')
    .replace(new RegExp(`([${THAI}])([${LATIN}])`, 'g'), '$1 $2');
  t = t.replace(/\bi\b(?=(?: |'|$))/g, 'I');
  for (const [re, fix] of CONTRACTIONS) t = t.replace(re, fix);
  return t.replace(/ {2,}/g, ' ').trim();
}

function parseOpenThaiOutput(json) {
  const j = json || {};
  const segs = (Array.isArray(j.segments) ? j.segments : [])
    .map((s) => ({ startMs: Math.round(Number(s.start) * 1000), endMs: Math.round(Number(s.end) * 1000), text: tidyOpenThaiText(String(s.text || '').trim()) }))
    .filter((w) => w.text);
  const timed = segs.length > 0 && segs.every((w) => Number.isFinite(w.startMs) && Number.isFinite(w.endMs)) && segs.some((w) => w.endMs > w.startMs);
  const words = timed ? segs : [];
  return { text: j.text == null ? segs.map((w) => w.text).join(' ') : tidyOpenThaiText(j.text), words };
}

/** multipart/form-data POST of a wav plus fields -> { status, text }. */
function postInference({ port, wav, fields, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const boundary = `----yap${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
    const parts = [];
    for (const [k, v] of Object.entries(fields)) {
      parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
    }
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.wav"\r\nContent-Type: audio/wav\r\n\r\n`));
    parts.push(wav, Buffer.from(`\r\n--${boundary}--\r\n`));
    const body = Buffer.concat(parts);
    const req = http.request({
      host: '127.0.0.1', port, path: '/inference', method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, 'content-length': body.length },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('request timed out')));
    req.on('error', reject);
    req.end(body);
  });
}

/**
 * OpenThai2.1 behind the engine contract, served by a whisper-server child this
 * engine owns (same lifecycle rules as the Qwen engine): started lazily and
 * shared by concurrent callers, restarted once with one retry when it dies or
 * answers 5xx, never restarted for a 4xx, close() kills only its own child and
 * answers later (and in-flight) calls ok:false with closed:true.
 *
 * `serverCommand` ([command, ...leadingArgs]) is a test hook replacing
 * whisper-server.exe; the usual arguments follow it.
 */
function createOpenThaiEngine({
  binDir, model, vadModel = null, log = () => {},
  logPath = path.join(os.tmpdir(), 'whisper-server.log'),
  serverCommand = null,
  healthTimeoutMs = HEALTH_TIMEOUT_MS,
} = {}) {
  let srv = null; // { child, port, ready, alive }
  let startP = null;
  let closed = false;

  function killChild(child) {
    if (!child || child.exitCode !== null || child.signalCode) return;
    try {
      if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      else child.kill('SIGKILL');
    } catch { /* already gone */ }
    try { child.kill(); } catch { /* already gone */ }
  }

  function logTail(fromOffset) {
    try {
      const buf = fs.readFileSync(logPath);
      return buf.subarray(Math.min(fromOffset, buf.length)).toString('utf8').trim().slice(-1500);
    } catch { return ''; }
  }

  async function launch() {
    const port = await freePort();
    let offset = 0;
    try { offset = fs.statSync(logPath).size; } catch { /* new log */ }
    const [cmd, ...lead] = serverCommand || [path.join(binDir, 'whisper-server.exe')];
    const useVad = vadModel && fs.existsSync(vadModel) ? vadModel : null;
    const fd = fs.openSync(logPath, 'a');
    let child;
    try {
      child = spawn(cmd, [...lead, ...serverArgs({ model, port, vadModel: useVad })], { cwd: binDir, stdio: ['ignore', fd, fd], windowsHide: true });
    } finally {
      fs.closeSync(fd);
    }
    const rec = { child, port, ready: false, alive: true, error: null };
    srv = rec;
    child.on('error', (err) => { rec.error = err.message; rec.alive = false; });
    child.on('exit', () => { rec.alive = false; if (rec.ready && srv === rec) { srv = null; startP = null; } });
    log(`[openthai] whisper-server pid ${child.pid} on port ${port}`);

    try {
      await waitHealthy(rec, offset);
    } catch (err) {
      killChild(child);
      if (srv === rec) srv = null;
      throw err;
    }
    rec.ready = true;
    return rec;
  }

  async function waitHealthy(rec, offset) {
    const t0 = Date.now();
    for (;;) {
      if (closed) throw new Error('OpenThai engine is closed');
      if (!rec.alive) {
        const tail = logTail(offset);
        throw new Error(`whisper-server exited during startup${rec.error ? ` (${rec.error})` : ''}${tail ? `: ${tail}` : ''}`);
      }
      let ok = false;
      try { ok = (await httpJson({ port: rec.port, method: 'GET', urlPath: '/', timeoutMs: 2000 })).status === 200; } catch { /* not up yet */ }
      if (ok) return;
      if (Date.now() - t0 > healthTimeoutMs) {
        throw new Error(`whisper-server was not ready after ${Math.round(healthTimeoutMs / 1000)} s: ${logTail(offset)}`);
      }
      await delay(300);
    }
  }

  function start() {
    if (closed) return Promise.reject(new Error('OpenThai engine is closed'));
    if (!startP) {
      const p = launch().then(() => undefined, (err) => {
        if (startP === p) startP = null;
        throw err;
      });
      startP = p;
    }
    return startP;
  }

  const running = () => !!(srv && srv.ready && srv.alive);

  function discard(rec) {
    killChild(rec.child);
    if (srv === rec) { srv = null; startP = null; }
  }

  const closedResult = () => ({ ok: false, error: 'OpenThai engine is closed', closed: true });

  async function infer(wav) {
    await start();
    const rec = srv;
    if (!rec || !rec.alive) throw new Error('whisper-server is not running');
    const res = await postInference({
      port: rec.port, wav, timeoutMs: REQUEST_TIMEOUT_MS,
      fields: { response_format: 'verbose_json', temperature: '0.0', language: 'th' },
    });
    if (res.status !== 200) {
      const err = new Error(`whisper-server answered ${res.status}: ${res.text.slice(0, 200)}`);
      if (res.status >= 400 && res.status < 500) err.requestFault = true;
      throw err;
    }
    let json;
    try { json = JSON.parse(res.text); } catch { throw new Error(`whisper-server sent unreadable output: ${res.text.slice(0, 200)}`); }
    return { rec, json };
  }

  async function transcribe({ wavPath }) {
    const started = Date.now();
    const done = (res) => ({ ...res, elapsedMs: Date.now() - started });
    if (closed) return done(closedResult());
    let wav;
    try { wav = fs.readFileSync(wavPath); } catch (err) { return done({ ok: false, error: err.message }); }
    let lastError = 'unknown error';
    for (let attempt = 0; attempt < 2; attempt++) {
      let rec = null;
      try {
        await start();
        rec = srv;
        const out = await infer(wav);
        rec = out.rec;
        if (out.json.error) throw new Error(JSON.stringify(out.json.error).slice(0, 200));
        return done({ ok: true, ...parseOpenThaiOutput(out.json) });
      } catch (err) {
        lastError = err.message;
        if (closed) return done(closedResult());
        if (err.requestFault) { log(`[openthai] request failed (${err.message})`); return done({ ok: false, error: err.message }); }
        if (rec) discard(rec);
        log(`[openthai] request failed (${err.message})${attempt === 0 ? '; restarting server' : ''}`);
      }
    }
    return done({ ok: false, error: lastError });
  }

  async function close() {
    closed = true;
    const rec = srv;
    srv = null;
    startP = null;
    if (rec) killChild(rec.child);
  }

  return { id: 'openthai', transcribe, close, start, running, pid: () => (srv ? srv.child.pid : null) };
}

module.exports = { createOpenThaiEngine, parseOpenThaiOutput, serverArgs };
