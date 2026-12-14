'use strict';

const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const { readWav, encodeWav, planChunks, qwenMaxTokens } = require('./chunk');

const HEALTH_TIMEOUT_MS = 180000;
// Audio longer than this goes to the model in ~30 s pieces rather than whole.
const LONG_AUDIO_SEC = 45;

/** Text after `<asr_text>` ("language Thai<asr_text>..."), trimmed; the whole content if the tag is absent. */
function parseQwenOutput(content) {
  if (content == null) return '';
  const s = String(content);
  const i = s.indexOf('<asr_text>');
  return (i >= 0 ? s.slice(i + '<asr_text>'.length) : s).trim();
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function httpJson({ port, method, urlPath, body, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({
      host: '127.0.0.1', port, path: urlPath, method,
      headers: data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('request timed out')));
    req.on('error', reject);
    req.end(data);
  });
}

/** Start a fresh log: the previous one becomes <log>.old (and replaces an older .old). */
function rotateLog(logPath) {
  try { fs.renameSync(logPath, `${logPath}.old`); } catch { /* none yet, or in use: carry on appending */ }
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Qwen3-ASR behind the engine contract, served by a llama-server child this
 * engine owns. The server starts lazily, is shared by concurrent callers, and
 * is restarted once (with one retry of the request) if it dies. close() kills
 * only the child this engine spawned.
 *
 * `serverCommand` ([command, ...leadingArgs]) is a test hook replacing
 * llama-server.exe; the usual server arguments are appended after it.
 */
function createQwenEngine({
  runtimeDir, model, mmproj, log = () => {},
  logPath = path.join(os.tmpdir(), 'llama-server.log'),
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
    const serverArgs = ['-m', model, '--mmproj', mmproj, '-ngl', '99', '--host', '127.0.0.1', '--port', String(port), '-c', '8192', '--no-webui'];
    const [cmd, ...lead] = serverCommand || [path.join(runtimeDir, 'llama-server.exe')];
    const fd = fs.openSync(logPath, 'a');
    let child;
    try {
      child = spawn(cmd, [...lead, ...serverArgs], { cwd: runtimeDir, stdio: ['ignore', fd, fd], windowsHide: true });
    } finally {
      fs.closeSync(fd);
    }
    const rec = { child, port, ready: false, alive: true, error: null };
    srv = rec;
    child.on('error', (err) => { rec.error = err.message; rec.alive = false; });
    // During startup launch() sees the death itself and cleans up; only a ready
    // server's exit resets shared state here.
    child.on('exit', () => { rec.alive = false; if (rec.ready && srv === rec) { srv = null; startP = null; } });
    log(`[qwen] llama-server pid ${child.pid} on port ${port}`);

    try {
      await waitHealthy(rec, offset);
    } catch (err) {
      // Clean up only this launch's own server.
      killChild(child);
      if (srv === rec) srv = null;
      throw err;
    }
    rec.ready = true;
    return rec;
  }

  async function waitHealthy(rec, offset) {
    const { port } = rec;
    const t0 = Date.now();
    for (;;) {
      if (closed) throw new Error('Qwen engine is closed');
      if (!rec.alive) {
        const tail = logTail(offset);
        throw new Error(`llama-server exited during startup${rec.error ? ` (${rec.error})` : ''}${tail ? `: ${tail}` : ''}`);
      }
      let ok = false;
      try { ok = (await httpJson({ port, method: 'GET', urlPath: '/health', timeoutMs: 2000 })).status === 200; } catch { /* not up yet */ }
      if (ok) break;
      if (Date.now() - t0 > healthTimeoutMs) {
        throw new Error(`llama-server was not ready after ${Math.round(healthTimeoutMs / 1000)} s: ${logTail(offset)}`);
      }
      await delay(500);
    }
  }

  function start() {
    if (closed) return Promise.reject(new Error('Qwen engine is closed'));
    if (!startP) {
      const p = launch().then(() => undefined, (err) => {
        if (startP === p) startP = null;
        throw err;
      });
      startP = p;
    }
    return startP;
  }

  function running() {
    return !!(srv && srv.ready && srv.alive);
  }

  async function request(body) {
    await start();
    const rec = srv;
    if (!rec || !rec.alive) throw new Error('llama-server is not running');
    const res = await httpJson({ port: rec.port, method: 'POST', urlPath: '/v1/chat/completions', body, timeoutMs: 120000 });
    if (res.status !== 200) {
      const err = new Error(`llama-server answered ${res.status}: ${res.text.slice(0, 200)}`);
      // A 4xx is about this request (too long, malformed); the server is fine.
      if (res.status >= 400 && res.status < 500) err.requestFault = true;
      throw err;
    }
    let json;
    try { json = JSON.parse(res.text); } catch { throw new Error(`llama-server sent unreadable output: ${res.text.slice(0, 200)}`); }
    return { rec, json };
  }

  // Drop a server that failed a request, but only if it is still the current one
  // (a concurrent caller may already have replaced it).
  function discard(rec) {
    killChild(rec.child);
    if (srv === rec) { srv = null; startP = null; }
  }

  const closedResult = () => ({ ok: false, error: 'Qwen engine is closed', closed: true });

  /** One piece of audio -> { ok, text } | { ok:false, error, closed? }. A dead
   *  or hung server is replaced and the piece retried once; a fault of the
   *  request itself (HTTP 4xx, output cut by the token limit) is reported
   *  as-is, leaving the healthy server alone. */
  async function transcribePiece(audioB64, seconds, forceLanguage = null) {
    const messages = [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data: audioB64, format: 'wav' } }] }];
    // Qwen3-ASR answers "language X<asr_text>TEXT". A final assistant message
    // is continued by llama-server, so starting it with the language header
    // makes the model decode in that language instead of detecting one.
    if (forceLanguage) messages.push({ role: 'assistant', content: `language ${forceLanguage}<asr_text>` });
    const body = { messages, temperature: 0, max_tokens: qwenMaxTokens(seconds) };
    let lastError = 'unknown error';
    for (let attempt = 0; attempt < 2; attempt++) {
      let rec = null;
      try {
        await start();
        rec = srv;
        const out = await request(body);
        rec = out.rec;
        const choice = out.json.choices?.[0];
        const content = choice?.message?.content;
        if (content == null && out.json.error) throw new Error(JSON.stringify(out.json.error).slice(0, 200));
        if (choice?.finish_reason === 'length') {
          const err = new Error('the transcript hit the token limit and was cut off');
          err.requestFault = true;
          throw err;
        }
        return { ok: true, text: parseQwenOutput(content) };
      } catch (err) {
        lastError = err.message;
        if (closed) return closedResult();
        if (err.requestFault) { log(`[qwen] request failed (${err.message})`); return { ok: false, error: err.message }; }
        if (rec) discard(rec);
        log(`[qwen] request failed (${err.message})${attempt === 0 ? '; restarting server' : ''}`);
      }
    }
    return { ok: false, error: lastError };
  }

  async function transcribe({ wavPath, durationSeconds, forceLanguage = null }) {
    const started = Date.now();
    const done = (res) => ({ ...res, elapsedMs: Date.now() - started });
    if (closed) return done(closedResult());
    let buf;
    try { buf = fs.readFileSync(wavPath); } catch (err) { return done({ ok: false, error: err.message }); }
    const wav = readWav(buf);
    const seconds = wav ? wav.samples.length / wav.rate : (Number(durationSeconds) || 0);
    let pieces;
    if (wav && seconds > LONG_AUDIO_SEC) {
      pieces = planChunks(wav.samples, wav.rate).map(([a, b]) => ({
        audio: encodeWav(wav.samples.subarray(a, b), wav.rate).toString('base64'), seconds: (b - a) / wav.rate,
      }));
    } else {
      pieces = [{ audio: buf.toString('base64'), seconds }];
    }
    const texts = [];
    for (const piece of pieces) {
      const r = await transcribePiece(piece.audio, piece.seconds, forceLanguage);
      if (!r.ok) return done(r);
      texts.push(r.text);
    }
    return done({ ok: true, text: texts.filter(Boolean).join(' ') });
  }

  async function close() {
    closed = true;
    const rec = srv;
    srv = null;
    startP = null;
    if (rec) killChild(rec.child);
  }

  return { id: 'qwen', transcribe, close, start, running, pid: () => (srv ? srv.child.pid : null) };
}

module.exports = { createQwenEngine, parseQwenOutput, rotateLog, freePort, httpJson };
