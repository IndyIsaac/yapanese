'use strict';
// Test double for llama-server: serves /health and /v1/chat/completions on --port.
// Optional failure injection through env: FAKE_LLAMA_COUNT (file; one line is
// appended per spawn), FAKE_LLAMA_FAIL_FIRST (this many first spawns answer
// chat requests with FAKE_LLAMA_MODE: '500' or 'drop', while staying alive).
const fs = require('node:fs');
const http = require('node:http');
const i = process.argv.indexOf('--port');
const port = Number(process.argv[i + 1]);
let life = 1;
if (process.env.FAKE_LLAMA_COUNT) {
  fs.appendFileSync(process.env.FAKE_LLAMA_COUNT, 'x\n');
  life = fs.readFileSync(process.env.FAKE_LLAMA_COUNT, 'utf8').split('\n').filter(Boolean).length;
}
const failing = life <= Number(process.env.FAKE_LLAMA_FAIL_FIRST || 0);
http.createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(200); return res.end('{"status":"ok"}'); }
  req.resume();
  req.on('end', () => {
    if (failing && process.env.FAKE_LLAMA_MODE === 'drop') return req.socket.destroy();
    if (failing) { res.writeHead(500); return res.end('{"error":"injected"}'); }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'language English<asr_text>hello' } }] }));
  });
}).listen(port, '127.0.0.1');
