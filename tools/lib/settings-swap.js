'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Temporarily set `languageMode` in the app's settings.json. restore() re-reads
 * the file as it is now and puts back only that key (deleting it when it was
 * absent), so changes the app made meanwhile survive. Safe to call twice.
 */
function swapLanguageMode(file, mode) {
  const read = () => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\ufeff/, '')); } catch { return null; }
  };
  const write = (obj) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(obj, null, 2));
  };
  const before = read();
  const had = !!before && Object.prototype.hasOwnProperty.call(before, 'languageMode');
  const original = had ? before.languageMode : undefined;
  const existed = fs.existsSync(file);
  write({ ...(before || {}), languageMode: mode });
  let done = false;
  return {
    restore() {
      if (done) return;
      done = true;
      const cur = read();
      if (!cur) { if (!existed) fs.rmSync(file, { force: true }); return; }
      if (had) cur.languageMode = original; else delete cur.languageMode;
      if (!existed && !Object.keys(cur).length) fs.rmSync(file, { force: true });
      else write(cur);
    },
  };
}

module.exports = { swapLanguageMode };
