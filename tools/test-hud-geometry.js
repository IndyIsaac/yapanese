'use strict';

// The HUD window's named sizes and the arithmetic that keeps the island
// centred on where the user left it. Plain Node.
const assert = require('node:assert');
const g = require('../src/main/hud-geometry');

assert.deepStrictEqual(g.FORMS, ['rest', 'active', 'wide']);
assert.strictEqual(g.grow('rest'), 0);
assert.strictEqual(g.grow('active'), 48);
assert.strictEqual(g.grow('wide'), 116);
assert.strictEqual(g.xFor('wide', 500), 384);
assert.strictEqual(g.restXFrom('wide', 384), 500);
for (const f of g.FORMS) assert.strictEqual(g.restXFrom(f, g.xFor(f, 731)), 731);
assert.deepStrictEqual(g.boundsAt(10, 20, 'wide'), { x: 10, y: 20, width: 300, height: 42 });
assert.strictEqual(g.isInflated({ width: 307, height: 42 }, 'wide'), true);
assert.strictEqual(g.isInflated({ width: 301, height: 43 }, 'wide'), false);
assert.strictEqual(g.isInflated({ width: 170, height: 42 }, 'active'), false);
assert.strictEqual(g.isInflated({ width: 171, height: 42 }, 'active'), true);
// A form change mid-drag moves the drag offset by the difference in growth.
assert.strictEqual(g.grow('wide') - g.grow('active'), 68);

console.log('all passed');
