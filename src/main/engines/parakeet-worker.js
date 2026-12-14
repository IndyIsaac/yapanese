'use strict';

/**
 * Runs Parakeet (sherpa-onnx) off the main thread. Messages in:
 *   { type: 'load', modelDir }  -> { type: 'ready', loadMs } or { type: 'load-error', error }
 *   { id, wavPath }             -> { id, ok, text, tokens, timestamps, error }
 * Word merging happens on the main side (tokensToWords).
 */

const { parentPort } = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');

let recognizer = null;

// 16 kHz mono 16-bit PCM, same reader as tools/bench-asr.js.
function readWav(file) {
  const b = fs.readFileSync(file);
  const dataAt = b.indexOf('data') + 8;
  const n = Math.max(0, (b.length - dataAt) >> 1);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = b.readInt16LE(dataAt + i * 2) / 32768;
  return out;
}

function load(modelDir) {
  for (const f of ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt']) {
    if (!fs.existsSync(path.join(modelDir, f))) throw new Error(`Parakeet model file missing: ${f}`);
  }
  const sherpa = require('sherpa-onnx-node');
  const started = Date.now();
  recognizer = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: path.join(modelDir, 'encoder.int8.onnx'),
        decoder: path.join(modelDir, 'decoder.int8.onnx'),
        joiner: path.join(modelDir, 'joiner.int8.onnx'),
      },
      tokens: path.join(modelDir, 'tokens.txt'),
      modelType: 'nemo_transducer',
      numThreads: 4,
      provider: 'cpu',
      debug: 0,
    },
  });
  return Date.now() - started;
}

parentPort.on('message', (msg) => {
  if (msg.type === 'load') {
    try {
      parentPort.postMessage({ type: 'ready', loadMs: load(msg.modelDir) });
    } catch (err) {
      parentPort.postMessage({ type: 'load-error', error: err.message });
    }
    return;
  }
  const { id, wavPath } = msg;
  try {
    if (!recognizer) throw new Error('Parakeet is not loaded');
    const stream = recognizer.createStream();
    stream.acceptWaveform({ samples: readWav(wavPath), sampleRate: 16000 });
    recognizer.decode(stream);
    const r = recognizer.getResult(stream);
    parentPort.postMessage({
      id, ok: true, text: String(r.text || '').trim(),
      tokens: r.tokens || [], timestamps: Array.from(r.timestamps || []),
      durations: Array.from(r.durations || []),
    });
  } catch (err) {
    parentPort.postMessage({ id, ok: false, error: err.message });
  }
});
