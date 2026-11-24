'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { swapLanguageMode } = require('./lib/settings-swap');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swap-'));
const f = path.join(dir, 'sub', 'settings.json');
const get = () => JSON.parse(fs.readFileSync(f, 'utf8'));

// Key absent originally: swapped, app changes another key meanwhile, restore removes only languageMode.
fs.mkdirSync(path.dirname(f));
fs.writeFileSync(f, JSON.stringify({ a: 1 }));
let s = swapLanguageMode(f, 'th-en');
assert.strictEqual(get().languageMode, 'th-en');
fs.writeFileSync(f, JSON.stringify({ ...get(), hudPosition: { x: 5 } }));
s.restore();
assert.deepStrictEqual(get(), { a: 1, hudPosition: { x: 5 } });
s.restore();   // twice is harmless
assert.deepStrictEqual(get(), { a: 1, hudPosition: { x: 5 } });

// Key present originally: put back.
fs.writeFileSync(f, JSON.stringify({ languageMode: 'en', b: 2 }));
s = swapLanguageMode(f, 'th-en');
fs.writeFileSync(f, JSON.stringify({ ...get(), b: 3 }));
s.restore();
assert.deepStrictEqual(get(), { languageMode: 'en', b: 3 });

// No file originally: removed again when nothing else was written.
fs.rmSync(f);
s = swapLanguageMode(f, 'en');
assert.strictEqual(get().languageMode, 'en');
s.restore();
assert.ok(!fs.existsSync(f));

fs.rmSync(dir, { recursive: true, force: true });
console.log('all passed');
