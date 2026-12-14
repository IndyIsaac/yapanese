'use strict';
// Test double for parakeet-worker.js: answers 'ready', then dies on the first
// request it ever sees (marker file), and answers normally on the next life.
const { parentPort } = require('node:worker_threads');
const fs = require('node:fs');

parentPort.on('message', (msg) => {
  if (msg.type === 'load') return parentPort.postMessage({ type: 'ready', loadMs: 0 });
  if (!fs.existsSync(msg.wavPath)) {
    fs.writeFileSync(msg.wavPath, 'x');
    process.exit(3);
  }
  parentPort.postMessage({ id: msg.id, ok: true, text: 'hello there friend', tokens: ['\u2581hello'], timestamps: [0] });
});
