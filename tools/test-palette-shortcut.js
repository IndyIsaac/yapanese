'use strict';

// Choosing the palette's global shortcut when the wanted one may be taken.
const assert = require('node:assert');
const { registerFirst, PALETTE_FALLBACKS } = require('../src/main/palette-shortcut');

assert.deepStrictEqual(PALETTE_FALLBACKS, ['Control+Alt+Space', 'Control+Shift+Space', 'Control+Alt+K']);
const taken = new Set(['Control+Alt+Space']);
const tried = [];
const got = registerFirst('Control+Alt+Space', PALETTE_FALLBACKS, (c) => { tried.push(c); return !taken.has(c); });
assert.strictEqual(got, 'Control+Shift+Space');
assert.deepStrictEqual(tried, ['Control+Alt+Space', 'Control+Shift+Space']);
assert.strictEqual(registerFirst('Control+Alt+K', PALETTE_FALLBACKS, () => false), null);
const order = [];
registerFirst('Control+Alt+K', PALETTE_FALLBACKS, (c) => { order.push(c); return false; });
assert.deepStrictEqual(order, ['Control+Alt+K', 'Control+Alt+Space', 'Control+Shift+Space']);
assert.strictEqual(registerFirst(null, PALETTE_FALLBACKS, () => true), 'Control+Alt+Space');

console.log('all passed');

// The palette opens with Ctrl+Alt+Space unless the user picked another.
const { DEFAULT_SETTINGS } = require('../src/main/store');
assert.strictEqual(DEFAULT_SETTINGS.paletteShortcut, 'Control+Alt+Space');
console.log('default passed');

// Review fix: a value Electron rejects (a hand-edited setting) counts as taken
// rather than throwing out of startup.
assert.strictEqual(registerFirst('Bogus+Key', PALETTE_FALLBACKS, (c) => { if (c === 'Bogus+Key') throw new Error('bad accelerator'); return true; }), 'Control+Alt+Space');
console.log('throw passed');
