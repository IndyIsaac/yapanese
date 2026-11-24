'use strict';

const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const HEALTH_TIMEOUT_MS = 180000;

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
    if (res.status !== 200) throw new Error(`llama-server answered ${res.status}: ${res.text.slice(0, 200)}`);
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

  async function transcribe({ wavPath }) {
    const started = Date.now();
    const done = (res) => ({ ...res, elapsedMs: Date.now() - started });
    if (closed) return done({ ok: false, error: 'Qwen engine is closed' });
    let audio;
    try { audio = fs.readFileSync(wavPath).toString('base64'); } catch (err) { return done({ ok: false, error: err.message }); }
    const body = {
      messages: [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data: audio, format: 'wav' } }] }],
      temperature: 0, max_tokens: 512,
    };
    let lastError = 'unknown error';
    for (let attempt = 0; attempt < 2; attempt++) {
      let rec = null;
      try {
        await start();
        rec = srv;
        const out = await request(body);
        rec = out.rec;
        const content = out.json.choices?.[0]?.message?.content;
        if (content == null && out.json.error) throw new Error(JSON.stringify(out.json.error).slice(0, 200));
        return done({ ok: true, text: parseQwenOutput(content) });
      } catch (err) {
        lastError = err.message;
        if (closed) break;
        if (rec) discard(rec);
        log(`[qwen] request failed (${err.message})${attempt === 0 ? '; restarting server' : ''}`);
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

  return { id: 'qwen', transcribe, close, start, running, pid: () => (srv ? srv.child.pid : null) };
}

module.exports = { createQwenEngine, parseQwenOutput };
