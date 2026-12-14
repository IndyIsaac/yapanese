'use strict';

// Pure checks for the language-mode gates (tools/lib/gates.js). Plain Node.
const assert = require('node:assert');
const { englishGates, thaiGates, allPass } = require('./lib/gates');

const byName = (gs, n) => gs.find((g) => g.name === n);

// English: clean <= 2.0%, call <= 2.5%, noisy <= 2.5%, invented == 0.
let g = englishGates({ clean: { wer: 0.020 }, call: { wer: 0.025 }, noisy: { wer: 0.025 }, invented: 0 });
assert.strictEqual(g.length, 4);
assert.ok(allPass(g), 'values exactly on the bar pass');

g = englishGates({ clean: { wer: 0.0201 }, call: { wer: 0.01 }, noisy: { wer: 0.01 }, invented: 0 });
assert.strictEqual(byName(g, 'EN WER clean').pass, false);
assert.ok(!allPass(g));

g = englishGates({ clean: { wer: 0.01 }, call: { wer: 0.0251 }, noisy: { wer: 0.01 }, invented: 0 });
assert.strictEqual(byName(g, 'EN WER call').pass, false);

g = englishGates({ clean: { wer: 0.01 }, call: { wer: 0.01 }, noisy: { wer: 0.0251 }, invented: 0 });
assert.strictEqual(byName(g, 'EN WER noisy').pass, false);

g = englishGates({ clean: { wer: 0.01 }, call: { wer: 0.01 }, noisy: { wer: 0.01 }, invented: 1 });
assert.strictEqual(byName(g, 'EN invented words').pass, false);

// A condition that was not run cannot pass.
g = englishGates({ clean: { wer: 0.01 }, invented: 0 });
assert.strictEqual(byName(g, 'EN WER call').pass, false);

// Thai: th CER <= 8%, en WER <= 2.5%.
g = thaiGates({ th: { rate: 0.08 }, en: { rate: 0.025 } });
assert.ok(allPass(g));
g = thaiGates({ th: { rate: 0.0801 }, en: { rate: 0.0 } });
assert.strictEqual(byName(g, 'TH CER (th set)').pass, false);
g = thaiGates({ th: { rate: 0.05 }, en: { rate: 0.0251 } });
assert.strictEqual(byName(g, 'EN WER in th-en (en set)').pass, false);
g = thaiGates({ th: { rate: 0.05 } });
assert.ok(!allPass(g), 'missing en set fails');

console.log('all passed');
