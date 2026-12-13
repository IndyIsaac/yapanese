'use strict';
// Test double for llama-server: serves /health and /v1/chat/completions on --port.
// Optional failure injection through env: FAKE_LLAMA_COUNT (file; one line is
// appended per spawn), FAKE_LLAMA_FAIL_FIRST (this many first spawns answer
// chat requests with FAKE_LLAMA_MODE: '500', '400' or 'drop', while staying
// alive). FAKE_LLAMA_REQLOG (file) gets one JSON line per chat request:
// { maxTokens, bytes, prefill } (prefill: a final assistant message's text, else null). FAKE_LLAMA_LENGTH=1 makes every answer stop on the
// token limit (finish_reason 'length'). FAKE_LLAMA_NUMBER=1 numbers the
// answers: "hello 1", "hello 2", ...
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
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    let seq = 0;
    if (process.env.FAKE_LLAMA_REQLOG) {
      let body = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
      const audio = body.messages?.[0]?.content?.[0]?.input_audio?.data || '';
      const last = (body.messages || []).slice(-1)[0];
      const prefill = last && last.role === 'assistant' ? last.content : null;
      fs.appendFileSync(process.env.FAKE_LLAMA_REQLOG, JSON.stringify({ maxTokens: body.max_tokens, bytes: Buffer.from(audio, 'base64').length, prefill }) + '\n');
      seq = fs.readFileSync(process.env.FAKE_LLAMA_REQLOG, 'utf8').split('\n').filter(Boolean).length;
    }
    if (failing && process.env.FAKE_LLAMA_MODE === 'drop') return req.socket.destroy();
    if (failing && process.env.FAKE_LLAMA_MODE === '400') { res.writeHead(400); return res.end('{"error":"context exceeded"}'); }
    if (failing) { res.writeHead(500); return res.end('{"error":"injected"}'); }
    res.writeHead(200, { 'content-type': 'application/json' });
    const text = process.env.FAKE_LLAMA_NUMBER ? `hello ${seq}` : 'hello';
    res.end(JSON.stringify({ choices: [{ message: { content: `language English<asr_text>${text}` }, finish_reason: process.env.FAKE_LLAMA_LENGTH ? 'length' : 'stop' }] }));
  });
}).listen(port, '127.0.0.1');
