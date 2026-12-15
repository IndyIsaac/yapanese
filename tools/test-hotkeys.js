'use strict';

// The parent side of the keyboard hook: it has to say when it is listening
// and when it has given up, because the status light believes it.
//   node tools/test-hotkeys.js

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const hotkeys = require('../src/main/hotkeys');

let failed = 0;
async function test(name, fn) {
  try { await fn(); console.log('ok  ', name); }
  catch (err) { failed++; console.log('FAIL', name, '\n     ', err.message); }
}

/** A hook handle whose child processes are plain emitters. */
function rig() {
  const children = [];
  const heard = [];
  const h = hotkeys.create({
    onStart() {}, onFinish() {}, onListening: (ok) => heard.push(ok),
    fork: () => {
      const c = new EventEmitter();
      c.postMessage = () => {}; c.kill = () => {};
      children.push(c);
      return c;
    },
  });
  return { h, heard, children, last: () => children[children.length - 1] };
}

(async () => {
  await test('says it is listening once the hook has started', async () => {
    const r = rig();
    const started = r.h.start('ctrl+win');
    assert.deepEqual(r.heard, []);
    r.last().emit('message', { type: 'ready' });
    assert.equal((await started).ok, true);
    assert.deepEqual(r.heard, [true]);
  });

  await test('says it is not listening when the hook cannot start', async () => {
    const r = rig();
    const started = r.h.start('ctrl+win');
    r.last().emit('message', { type: 'ready', error: 'no hook for you' });
    assert.equal((await started).ok, false);
    assert.deepEqual(r.heard, [false]);
  });

  await test('a crash it recovers from ends up listening; one too many does not', async () => {
    const r = rig();
    const started = r.h.start('ctrl+win');
    r.last().emit('message', { type: 'ready' });
    await started;
    for (let i = 0; i < 3; i++) {
      r.last().emit('exit', 1);
      r.last().emit('message', { type: 'ready' });
      assert.equal(r.heard[r.heard.length - 1], true, `after restart ${i + 1}`);
    }
    r.last().emit('exit', 1);
    assert.equal(r.children.length, 4, 'no fourth restart');
    assert.equal(r.heard[r.heard.length - 1], false);
  });

  await test('stopping on purpose is not reported as a failure', async () => {
    const r = rig();
    const started = r.h.start('ctrl+win');
    r.last().emit('message', { type: 'ready' });
    await started;
    const child = r.last();
    r.h.stop();
    child.emit('exit', 0);
    assert.deepEqual(r.heard, [true]);
  });

  if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
  console.log('\nall passed');
  process.exit(0);
})();
