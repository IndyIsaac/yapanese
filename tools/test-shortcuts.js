'use strict';

// The Start Menu shortcut Windows reads the test copy's icon from. Without
// one carrying the Yapanese icon, Windows falls back to a shortcut that
// points at electron.exe and shows the Electron logo in the taskbar and on
// notifications.
//   node tools/test-shortcuts.js

const assert = require('node:assert/strict');
const { planTestCopyShortcuts, TEST_NAME } = require('../src/main/shortcuts');

let failed = 0;
function test(name, fn) {
  try { fn(); console.log('ok  ', name); }
  catch (err) { failed++; console.log('FAIL', name, '\n     ', err.message); }
}

const base = {
  startMenuDir: 'C:\\Start',
  electronExe: 'C:\\repo\\node_modules\\electron\\dist\\electron.exe',
  repoDir: 'C:\\repo',
  icon: 'C:\\repo\\assets\\icon.ico',
  appId: 'dev.yapanese.app.test',
};

test('no shortcut carries the test id: one is created with the Yapanese icon', () => {
  const ops = planTestCopyShortcuts({ ...base, existing: [] });
  assert.deepEqual(ops, [{
    op: 'create', file: `C:\\Start\\${TEST_NAME}.lnk`,
    options: { target: base.electronExe, args: '.', cwd: 'C:\\repo', icon: base.icon, iconIndex: 0, appUserModelId: base.appId, description: 'Yapanese, run from source' },
  }]);
});

test('an Electron shortcut carrying the test id gets the Yapanese icon, and no second one is made', () => {
  const ops = planTestCopyShortcuts({ ...base, existing: [
    { file: 'C:\\Start\\Electron.lnk', target: base.electronExe, icon: '', appUserModelId: base.appId },
  ] });
  assert.deepEqual(ops, [{ op: 'update', file: 'C:\\Start\\Electron.lnk', options: { icon: base.icon, iconIndex: 0 } }]);
});

test('a shortcut already showing the Yapanese icon is left alone', () => {
  const ops = planTestCopyShortcuts({ ...base, existing: [
    { file: `C:\\Start\\${TEST_NAME}.lnk`, target: base.electronExe, icon: base.icon, appUserModelId: base.appId },
  ] });
  assert.deepEqual(ops, []);
});

test('shortcuts of other apps, and the installed app, are never touched', () => {
  const ops = planTestCopyShortcuts({ ...base, existing: [
    { file: 'C:\\Start\\Yapanese.lnk', target: 'C:\\Programs\\Yapanese\\Yapanese.exe', icon: '', appUserModelId: 'dev.yapanese.app' },
    { file: 'C:\\Start\\Other.lnk', target: 'C:\\other.exe', icon: '', appUserModelId: 'other.app' },
  ] });
  assert.deepEqual(ops.map((o) => o.op), ['create']);
});

test('icon paths are compared without regard to case', () => {
  const ops = planTestCopyShortcuts({ ...base, existing: [
    { file: 'C:\\Start\\Electron.lnk', target: base.electronExe, icon: base.icon.toUpperCase(), appUserModelId: base.appId },
  ] });
  assert.deepEqual(ops, []);
});

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
