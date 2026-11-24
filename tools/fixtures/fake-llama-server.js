'use strict';
// Test double for llama-server: serves /health and /v1/chat/completions on --port.
const http = require('node:http');
const i = process.argv.indexOf('--port');
const port = Number(process.argv[i + 1]);
http.createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(200); return res.end('{"status":"ok"}'); }
  req.resume();
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'language English<asr_text>hello' } }] }));
  });
}).listen(port, '127.0.0.1');
