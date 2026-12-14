'use strict';

const path = require('node:path');

/**
 * Windows draws a running app's taskbar button and its notifications from
 * the Start Menu shortcut that carries the app's AppUserModelID. The
 * installed app gets one from the installer. The test copy (run from source,
 * as electron.exe, under 'dev.yapanese.app.test') does not, and Windows then
 * falls back to a shortcut that points at electron.exe and shows the Electron
 * logo. This works out what to write so the test copy shows Yapanese's icon.
 */
const TEST_NAME = 'Yapanese (test copy)';

const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();

/**
 * existing: [{ file, target, icon, appUserModelId }] read from the Start Menu.
 * Returns [{ op: 'create' | 'update', file, options }] for shell.writeShortcutLink.
 * Only shortcuts carrying `appId` are ever touched.
 */
function planTestCopyShortcuts({ startMenuDir, existing = [], electronExe, repoDir, icon, appId }) {
  const ours = existing.filter((s) => s.appUserModelId === appId);
  if (ours.length === 0) {
    return [{
      op: 'create',
      file: path.win32.join(startMenuDir, `${TEST_NAME}.lnk`),
      options: { target: electronExe, args: '.', cwd: repoDir, icon, iconIndex: 0, appUserModelId: appId, description: 'Yapanese, run from source' },
    }];
  }
  return ours.filter((s) => !same(s.icon, icon))
    .map((s) => ({ op: 'update', file: s.file, options: { icon, iconIndex: 0 } }));
}

module.exports = { planTestCopyShortcuts, TEST_NAME };
