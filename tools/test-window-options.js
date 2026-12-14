'use strict';

// The island, the palette and the meeting panel are shown and hidden all day.
// skipTaskbar alone does not keep them off the taskbar on Windows: Electron
// removes the taskbar tab once, and Windows adds it back the next time the
// window is shown, so they turned up as extra "Yapanese" thumbnails. A toolbar
// window (WS_EX_TOOLWINDOW) is never given a taskbar tab or an Alt+Tab entry.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');

function options(name) {
  const start = main.indexOf(`${name} = new BrowserWindow({`);
  assert.ok(start >= 0, `no BrowserWindow for ${name}`);
  let depth = 0;
  for (let i = main.indexOf('{', start); i < main.length; i++) {
    if (main[i] === '{') depth++;
    else if (main[i] === '}' && --depth === 0) return main.slice(start, i + 1);
  }
  throw new Error(`unclosed options for ${name}`);
}

for (const name of ['hud', 'palette', 'meetingPanel']) {
  const o = options(name);
  assert.ok(/skipTaskbar:\s*true/.test(o), `${name}: skipTaskbar missing`);
  assert.ok(/type:\s*'toolbar'/.test(o), `${name}: not a toolbar window, so Windows can put it back on the taskbar`);
}
console.log('all passed');
