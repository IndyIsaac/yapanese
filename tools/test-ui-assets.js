'use strict';

// The renderer's fonts are bundled, not fetched: every face in fonts.css must
// exist on disk and be packed into the installer, or the app silently falls
// back to a system font for every user.
//   node tools/test-ui-assets.js

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const renderer = path.join(root, 'src', 'renderer');
const css = fs.readFileSync(path.join(renderer, 'fonts.css'), 'utf8');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

let failed = 0;
function test(name, fn) {
  try { fn(); console.log('ok  ', name); }
  catch (err) { failed++; console.log('FAIL', name, '\n     ', err.message); }
}

// fonts.css sits in src/renderer, so its urls are relative to that folder.
const urls = [...css.matchAll(/url\('([^']+)'\)/g)].map((m) =>
  path.relative(root, path.resolve(renderer, m[1])).split(path.sep).join('/'));

/** A build.files entry covers a path when it names it or is a glob over it. */
function packed(rel) {
  return pkg.build.files.some((f) => {
    if (typeof f !== 'string') return false;
    if (f === rel) return true;
    const re = new RegExp('^' + f.replace(/[.+^$()|[\]\\]/g, '\\$&')
      .replace(/\{([^}]+)\}/g, (_, alts) => `(${alts.split(',').join('|')})`)
      .replace(/\*\*\/?/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*') + '$');
    return re.test(rel);
  });
}

test('fonts.css declares exactly the four families of the design', () => {
  const families = [...new Set([...css.matchAll(/font-family:\s*'([^']+)'/g)].map((m) => m[1]))].sort();
  assert.deepEqual(families, ['Geist', 'Geist Mono', 'Newsreader', 'Noto Serif Thai']);
});

test('every font file in fonts.css exists on disk', () => {
  assert.ok(urls.length > 0, 'no url() in fonts.css');
  for (const u of urls) assert.ok(fs.existsSync(path.join(root, u)), `missing: ${u}`);
});

test('every font file in fonts.css is packed into the installer', () => {
  for (const u of urls) assert.ok(packed(u), `not in build.files: ${u}`);
});

test('Inter is gone from the renderer', () => {
  for (const f of fs.readdirSync(renderer)) {
    const text = fs.readFileSync(path.join(renderer, f), 'utf8');
    assert.ok(!/\bInter\b/.test(text), `${f} still names Inter`);
  }
});

test('every page loads scripts and styles that exist and get packed', () => {
  for (const page of ['index.html', 'hud.html', 'palette.html']) {
    const html = fs.readFileSync(path.join(renderer, page), 'utf8');
    const refs = [...html.matchAll(/(?:src|href)="\.\/([^"]+\.(?:js|css))"/g)].map((m) => m[1]);
    assert.ok(refs.length > 0, `${page} references nothing`);
    for (const r of refs) {
      assert.ok(fs.existsSync(path.join(renderer, r)), `${page} loads missing ${r}`);
      assert.ok(packed(`src/renderer/${r}`), `${page} loads unpacked ${r}`);
    }
  }
  for (const page of ['hud.html', 'palette.html']) {
    const html = fs.readFileSync(path.join(renderer, page), 'utf8');
    assert.ok(html.includes('./fonts.css'), `${page} does not load the bundled fonts`);
    assert.ok(/font-src 'self'/.test(html), `${page} lost its font CSP`);
  }
});

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
