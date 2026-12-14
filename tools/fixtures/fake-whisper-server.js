'use strict';
// Test double for whisper-server: GET / answers 200, POST /inference answers a
// verbose_json body. Failure injection through env, like fake-llama-server.js:
// FAKE_WHISPER_COUNT (file; one line appended per spawn), FAKE_WHISPER_FAIL_FIRST
// (this many first spawns fail inference requests with FAKE_WHISPER_MODE: '500',
// '400' or 'drop', staying alive). FAKE_WHISPER_ARGLOG (file) gets one JSON line
// per spawn { args } and one per request { fields, bytes }.
const fs = require('node:fs');
const http = require('node:http');
const args = process.argv.slice(2);
const port = Number(args[args.indexOf('--port') + 1]);
let life = 1;
if (process.env.FAKE_WHISPER_COUNT) {
  fs.appendFileSync(process.env.FAKE_WHISPER_COUNT, 'x\n');
  life = fs.readFileSync(process.env.FAKE_WHISPER_COUNT, 'utf8').split('\n').filter(Boolean).length;
}
if (process.env.FAKE_WHISPER_ARGLOG) fs.appendFileSync(process.env.FAKE_WHISPER_ARGLOG, JSON.stringify({ args }) + '\n');
const failing = life <= Number(process.env.FAKE_WHISPER_FAIL_FIRST || 0);
http.createServer((req, res) => {
  if (req.method === 'GET') { res.writeHead(200); return res.end('<html>ok</html>'); }
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('latin1');
    const fields = {};
    for (const m of body.matchAll(/name="([^"]+)"(?:; filename="[^"]*")?\r\n(?:Content-Type:[^\r\n]*\r\n)?\r\n([\s\S]*?)\r\n--/g)) {
      fields[m[1]] = m[1] === 'file' ? `<${m[2].length} bytes>` : m[2];
    }
    if (process.env.FAKE_WHISPER_ARGLOG) fs.appendFileSync(process.env.FAKE_WHISPER_ARGLOG, JSON.stringify({ fields, url: req.url }) + '\n');
    if (failing && process.env.FAKE_WHISPER_MODE === 'drop') return req.socket.destroy();
    if (failing && process.env.FAKE_WHISPER_MODE === '400') { res.writeHead(400); return res.end('{"error":"bad"}'); }
    if (failing) { res.writeHead(500); return res.end('{"error":"injected"}'); }
    if (process.env.FAKE_WHISPER_DELAY) return setTimeout(() => done(), Number(process.env.FAKE_WHISPER_DELAY));
    done();
    function done() {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        text: ' สวัสดี hello\n',
        segments: [{ start: 0, end: 1.5, text: ' สวัสดี' }, { start: 2, end: 3.25, text: ' hello' }],
      }));
    }
  });
}).listen(port, '127.0.0.1');
