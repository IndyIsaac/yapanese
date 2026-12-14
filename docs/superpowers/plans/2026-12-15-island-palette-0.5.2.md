# Island and palette (0.5.2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the dictation pill with the island, and add a palette (`Ctrl+Alt+Space`) that searches everything you said.

**Architecture:** The island is a restyle of the existing HUD window (`hud.html`/`hud.js`), which also hosts audio capture, so its window mechanics stay and gain one named size, `wide`, for the done state. The palette is a new frameless window with its own renderer; main sends it a corpus (history entries plus parsed meeting files) and a pure module ranks and highlights. Pure logic lives in UMD modules so Node tests can load them.

**Tech Stack:** Electron 33, plain HTML/CSS/JS, `Intl.Segmenter` for Thai word boundaries, Node `assert` test scripts in `tools/`.

**Spec:** `docs/superpowers/specs/2026-12-14-ui-redesign-design.md`, section "C: the island and the palette" and "Shared rules".

## Global Constraints

- Release is **0.5.2** (0.5.1 shipped the icon).
- Fonts: Geist for controls, Geist Mono for times, counts and keys, Newsreader for what the user said, Noto Serif Thai for Thai inside it. All via `src/renderer/fonts.css`; CSP stays `font-src 'self'`.
- Red means Thai only. Thai text and the `TH`/`E+T` label use `--thai` (dark value `#ff6a4d`, since the island is always dark). Nothing else is red.
- Island: black capsule at the bottom of the screen, same in light and dark mode.
- HUD window sizes are chosen **by name**, never measured. Never `win.setPosition` on the HUD; always `setBounds` with explicit width and height (README "Contributing" explains the 150% scaling inflation).
- Palette shortcut default `Control+Alt+Space`, changeable in Settings.
- Keep every existing HUD behaviour: drag and remembered position, click opens the main window, language badge cycles, amber light while setup is unfinished, "Default mic" flash, lock hint, copied lingers longer than pasted, error messages, the `showIndicator` setting.
- Sample text only in fixtures and screenshots. Never a user's own dictations.
- Unit suites (all must stay green): engines, meeting, speakers, setup, gesture-logic, hook-process, updater, recorder, gates, tinglish, settings-swap, bleed, wordfixes, ui-assets, page-logic, icons, shortcuts, plus the new hud-geometry, island-logic, palette-logic, palette-shortcut.

## Rulings made while planning

- **Held dot is white, not red.** The spec's table says "red-pulsing dot" but its shared rule says red never means recording. The shared rule wins; the held dot is a pulsing white dot. Cost if wrong: one CSS colour.
- **Done keeps the verb for copied.** Pasted shows `✓ first words · N words`; copied shows `Copied · first words · N words` and lingers 7 s, because the user still has to paste. Pasted linger becomes 2500 ms (spec "~2.5 s").
- **Shortcut failure.** The meeting hotkey has no message, only a fallback list. The palette uses the same fallback approach (chosen combo first, then `Control+Shift+Space`, `Control+Alt+K`), and Settings shows "Taken by another app. Pick another." when none register. A tray item "Search everything you said" is always there.
- **Meeting search scope:** the newest 60 `.txt` files in `Documents\Yapanese Meetings` by modified time, lines after the "Removed as speaker echo" heading excluded.

## Review Focus

1. A Thai-only transcript (no spaces) in the done state: the preview must cut at a word boundary, never between a consonant and its vowel or tone mark. Test in Task 2.
2. A 2-minute dictation: the preview is capped and the word count counts Thai words, not spaces. Test in Task 2.
3. A result arrives while the island is being dragged: the island widens around its resting centre and drops where the user lets go. Test in Task 1.
4. The palette shortcut is taken by another app: a fallback registers or Settings says so, and the tray item still opens the palette. Test in Task 4.
5. A meeting file with CRLF line endings, a removed-echo section, or a hand-edited bad line: the parser keeps good lines and skips the rest. Test in Task 3.

---

### Task 1: HUD geometry gets a `wide` form

**Files:**
- Create: `src/main/hud-geometry.js`
- Modify: `src/main/main.js:71-121` (move constants and helpers out), `src/main/main.js:245-262` (`hudPlace`), drag code near `:1266-1300`, `'hud:form'` handler at `:1384`
- Modify: `src/preload/preload.js:41` comment (form is `'rest' | 'active' | 'wide'`)
- Test: `tools/test-hud-geometry.js`

**Interfaces:**
- Produces: `HUD_WIDTH = { rest: 68, active: 164, wide: 300 }`, `HUD_HEIGHT = 42`, `FORMS = ['rest','active','wide']`, `grow(form) -> number` (= `(HUD_WIDTH[form] - HUD_WIDTH.rest) / 2`), `xFor(form, restX) -> number`, `restXFrom(form, x) -> number`, `isInflated(bounds, form) -> boolean` (slack 6 px, as today), `boundsAt(x, y, form) -> {x,y,width,height}`.

- [ ] **Step 1: Write the failing test** `tools/test-hud-geometry.js` (plain `node:assert`, prints `all passed`):

```js
const g = require('../src/main/hud-geometry');
assert.deepStrictEqual(g.FORMS, ['rest', 'active', 'wide']);
assert.strictEqual(g.grow('rest'), 0);
assert.strictEqual(g.grow('active'), 48);
assert.strictEqual(g.grow('wide'), 116);
assert.strictEqual(g.xFor('wide', 500), 384);
assert.strictEqual(g.restXFrom('wide', 384), 500);
for (const f of g.FORMS) assert.strictEqual(g.restXFrom(f, g.xFor(f, 731)), 731);   // round trip, every form
assert.deepStrictEqual(g.boundsAt(10, 20, 'wide'), { x: 10, y: 20, width: 300, height: 42 });
assert.strictEqual(g.isInflated({ width: 307, height: 42 }, 'wide'), true);
assert.strictEqual(g.isInflated({ width: 301, height: 43 }, 'wide'), false);
// Review Focus 3: switching form mid-drag moves the drag offset by the difference in growth
assert.strictEqual(g.grow('wide') - g.grow('active'), 68);
```

- [ ] **Step 2: Run** `node tools/test-hud-geometry.js`. Expected: FAIL, `Cannot find module '../src/main/hud-geometry'`.
- [ ] **Step 3: Create `hud-geometry.js`** and switch `main.js` to it. `hudPlace` and the drag code use `grow(form)`; where the drag code adds `±HUD_GROW` on a form change, it adds `grow(next) - grow(prev)`. The `'hud:form'` handler accepts any name in `FORMS`.
- [ ] **Step 4: Run** `node tools/test-hud-geometry.js` and the gesture-logic, hook-process and shortcuts suites. Expected: `all passed` for each.
- [ ] **Step 5: Commit** `HUD: a third named size for the island's done state`.

### Task 2: Island logic (pure)

**Files:**
- Create: `src/renderer/island-logic.js` (UMD: `window.IslandLogic` and `module.exports`)
- Test: `tools/test-island-logic.js`

**Interfaces:**
- Produces:
  - `countWords(text) -> number`: `Intl.Segmenter('th', { granularity: 'word' })`, counting `isWordLike` segments.
  - `preview(text, maxChars = 34) -> string`: the first words, cut only at a segment boundary, `…` appended when cut; whitespace collapsed.
  - `doneLine({ text, delivered }) -> { verb: 'Pasted'|'Copied', preview, words }`.
  - `formFor(state) -> 'rest'|'active'|'wide'`: `idle`→rest, `done`→wide, everything else→active.
  - `MODE_LABEL = { en: 'EN', th: 'TH', 'th-en': 'E+T' }`.

- [ ] **Step 1: Write the failing test:**

```js
const L = require('../src/renderer/island-logic');
assert.strictEqual(L.countWords('Send the deck ก่อนเที่ยงนะ'), 6);           // Send, the, deck, ก่อน, เที่ยง, นะ
assert.strictEqual(L.countWords('พรุ่งนี้ประชุมสิบโมงนะ') > 1, true);        // Review Focus 2: Thai counts words, not spaces
// Review Focus 1: the kept part is a prefix that ends exactly on a word boundary
const onBoundary = (s, i) => [...new Intl.Segmenter('th', { granularity: 'word' }).segment(s)].some((g) => g.index === i);
const TH = 'พรุ่งนี้ประชุมสิบโมงนะ อย่าลืมเอาแล็ปท็อปมาด้วยนะครับ';
const th = L.preview(TH, 12);
assert.ok(th.endsWith('…'));
const kept = th.slice(0, -1);
assert.ok(kept.length > 0 && TH.startsWith(kept));
assert.ok(onBoundary(TH, kept.length));
assert.strictEqual(L.preview('Short one.'), 'Short one.');
const long = Array(400).fill('word').join(' ');
assert.ok(L.preview(long).length <= 35);                                          // Review Focus 2
assert.deepStrictEqual(L.doneLine({ text: '  Hello   there ', delivered: 'pasted' }), { verb: 'Pasted', preview: 'Hello there', words: 2 });
assert.strictEqual(L.doneLine({ text: 'x', delivered: 'copied' }).verb, 'Copied');
assert.deepStrictEqual(['idle', 'recording', 'transcribing', 'error', 'done'].map(L.formFor), ['rest', 'active', 'active', 'active', 'wide']);
```
- [ ] **Step 2: Run** `node tools/test-island-logic.js`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** `island-logic.js` with the signatures above.
- [ ] **Step 4: Run** it. Expected: `all passed`.
- [ ] **Step 5: Commit** `Island logic: Thai-safe preview and word count`.

### Task 3: The island

**Files:**
- Modify: `src/renderer/hud.html` (markup and CSS), `src/renderer/hud.js` (`setState`, `setForm`, the `state` handler at `:623`, linger constants at `:618`)
- Create: `tools/shoot-island.js` (Electron), `tools/ui-stub/hud-preload.js`
- Modify: `tools/check-ui.js` (island probes)

**Interfaces:**
- Consumes: `IslandLogic` (Task 2), forms `rest|active|wide` via `api.hudForm` (Task 1), `PageLogic.renderWords(text)` for Thai spans in the preview.
- Produces: `tools/shoot-island.js [--out dir]` writing `island-{idle,held,processing,done,copied,error,amber}.png`.

- [ ] **Step 1: Write the failing probes** in `tools/check-ui.js`, loading `hud.html` with `tools/ui-stub/hud-preload.js` (a stub `window.yapanese` whose `on(channel, fn)` registers handlers, and a `window.__emit(channel, payload)` exposed through `contextBridge` so the tool can drive states):
  - idle: `#pill` computed background is `rgb(11, 13, 16)` in both `prefers-color-scheme` modes; the lamp is grey; the label reads `EN`.
  - after `__emit('state', { state: 'idle', delivered: 'pasted', text: 'ส่ง deck ก่อนเที่ยงนะ' })`: last `hudForm` sent is `wide`; `#msg` contains a `span.th`; text contains `✓` and `` `${IslandLogic.countWords(text)} words` `` (5 for this sentence).
  - recording: the dot is white (`rgb(255, 255, 255)` or the ink token) and is never the `--thai` colour.
  - `__emit('readiness', { ready: false })`: the lamp is amber.
- [ ] **Step 2: Run** `npx electron tools/check-ui.js`. Expected: the new island probes FAIL, existing probes pass.
- [ ] **Step 3: Restyle.**
  - Capsule `#0b0d10`, 1 px inner line `rgba(255,255,255,.08)`, radius = height/2. Text `#e6ece9`, labels Geist 500 12 px, timer and count Geist Mono.
  - idle: grey dot `#8b9996` (amber when not ready, as today) + mode label (`TH`/`E+T` in `#ff6a4d`). The microphone glyph goes.
  - held: pulsing white dot, the 17 level bars, timer, mode label.
  - processing: `writing…`.
  - done: `✓` + preview (Newsreader, Thai via `renderWords` so it gets `span.th`) + `· N words` (mono, dim). Copied: verb `Copied` before the preview.
  - `LINGER_PASTED = 2500`.
  - Keep the drag, click-to-open, language click, lock hint and error paths as they are.
- [ ] **Step 4: Run** `npx electron tools/check-ui.js`, then `npx electron tools/shoot-island.js --out "$TEMP/island"` and look at every PNG. Expected: all probes pass; no clipped text at 100%; Thai sits on the same baseline as English.
- [ ] **Step 5: Run the installed-style check:** `npm start`, dictate once with the real shortcut, and confirm the island goes idle → held → writing… → done → idle, and that dragging still works. Expected: as described, no `hud: corrected an inflated window` lines in the log.
- [ ] **Step 6: Commit** `The island replaces the pill`.

### Task 4: Palette logic and shortcut choice (pure)

**Files:**
- Create: `src/renderer/palette-logic.js` (UMD: `window.PaletteLogic`, `module.exports`), `src/main/palette-shortcut.js`
- Test: `tools/test-palette-logic.js`, `tools/test-palette-shortcut.js`

**Interfaces:**
- Produces (palette-logic):
  - `parseMeeting(text, file) -> Array<{ kind: 'meeting', file, clock, speaker, text }>`: matches `^\[(\d+:\d{2}:\d{2})\] ([^:]+): (.+)$`, CRLF-tolerant, stops at the line `Removed as speaker echo (check if any of these were you):`.
  - `meetingDate(file) -> string|null`: ISO date from `YYYY-MM-DD HHMM Meeting.txt`.
  - `search(corpus, query, limit = 8) -> Item[]`. `corpus = { entries: [{id, startedAt, text}], meetings: [{file, lines}] }`. Every whitespace-separated term must appear (case-insensitive substring; works for Thai). Rank: whole query as a phrase first, then newest first (dictation `startedAt`, meeting `meetingDate(file)` plus line clock). Empty query: the newest `limit` dictations. Item: `{ kind: 'dictation'|'meeting', text, when, id?|file?, speaker? }`.
  - `actions(query, { meetingOn }) -> [{ id: 'meeting', label: 'Start a meeting'|'Stop the meeting' }, { id: 'settings', label: 'Open Settings' }]`, filtered to labels containing every query term; all of them when the query is empty.
- Produces (palette-shortcut): `registerFirst(wanted, fallbacks, tryRegister) -> string|null`, trying `wanted` first, then each fallback not equal to it; `PALETTE_FALLBACKS = ['Control+Alt+Space', 'Control+Shift+Space', 'Control+Alt+K']`.

- [ ] **Step 1: Write the failing tests:**

```js
const P = require('../src/renderer/palette-logic');
const file = '2026-12-14 1030 Meeting.txt';
const txt = 'Standup\r\n\r\n[0:00:04] Me: send the deck ก่อนเที่ยง\r\n[0:01:10] Speaker 2: ok\r\nnot a line\r\n\r\nRemoved as speaker echo (check if any of these were you):\r\n[0:02:00] Me: echo';
const lines = P.parseMeeting(txt, file);                                            // Review Focus 5
assert.deepStrictEqual(lines.map((l) => l.speaker), ['Me', 'Speaker 2']);
assert.strictEqual(lines[0].text, 'send the deck ก่อนเที่ยง');
assert.strictEqual(P.meetingDate(file), '2026-12-14T10:30');
const corpus = {
  entries: [
    { id: 'a', startedAt: '2026-12-15T09:00:00Z', text: 'Draft reply about the deck' },
    { id: 'b', startedAt: '2026-12-15T11:00:00Z', text: 'the deck is late' },
  ],
  meetings: [{ file, lines }],
};
assert.deepStrictEqual(P.search(corpus, 'deck').map((i) => i.id || i.file), ['b', 'a', file]);
assert.deepStrictEqual(P.search(corpus, 'the deck is').map((i) => i.id), ['b']);
assert.strictEqual(P.search(corpus, 'ก่อนเที่ยง')[0].kind, 'meeting');
assert.deepStrictEqual(P.search({ entries: [], meetings: [] }, ''), []);
assert.deepStrictEqual(P.actions('', { meetingOn: false }).map((a) => a.label), ['Start a meeting', 'Open Settings']);
assert.deepStrictEqual(P.actions('meet', { meetingOn: true }).map((a) => a.label), ['Stop the meeting']);
```

```js
const { registerFirst, PALETTE_FALLBACKS } = require('../src/main/palette-shortcut');
const taken = new Set(['Control+Alt+Space']);
const tried = [];
const got = registerFirst('Control+Alt+Space', PALETTE_FALLBACKS, (c) => { tried.push(c); return !taken.has(c); });
assert.strictEqual(got, 'Control+Shift+Space');                                       // Review Focus 4
assert.deepStrictEqual(tried, ['Control+Alt+Space', 'Control+Shift+Space']);
assert.strictEqual(registerFirst('Control+Alt+K', PALETTE_FALLBACKS, () => false), null);
```

- [ ] **Step 2: Run** both. Expected: FAIL, modules not found.
- [ ] **Step 3: Implement** both modules.
- [ ] **Step 4: Run** both. Expected: `all passed`.
- [ ] **Step 5: Commit** `Palette logic: meeting parsing, search, shortcut fallbacks`.

### Task 5: Palette window, shortcut, IPC and Settings

**Files:**
- Modify: `src/main/main.js` (palette window, shortcut, tray item, IPC), `src/main/store.js` (default `paletteShortcut: 'Control+Alt+Space'`), `src/preload/preload.js`, `src/renderer/index.html` and `src/renderer/app.js` (Settings row)
- Test: `tools/test-settings-swap.js` or a new assertion in the store test that the default exists

**Interfaces:**
- Consumes: `registerFirst`, `PALETTE_FALLBACKS` (Task 4), `PaletteLogic.parseMeeting` (Task 4, loaded in main through `require('../renderer/palette-logic')`).
- Produces:
  - IPC `palette:corpus` → `{ entries, meetings: [{file, lines}], meetingOn: boolean }` (meetings: newest 60 by mtime, read with `fs.promises`, unreadable files skipped).
  - IPC `palette:copy (text)` → copies, hides the palette, resolves `true`.
  - IPC `palette:action (id)` → `'meeting'` calls `toggleMeeting()`, `'settings'` calls `showMainWindow('settings')`; both hide the palette.
  - IPC `palette:hide`.
  - Event `palette:show` to the palette renderer (add to the preload `allowed` list).
  - Preload methods `getPaletteCorpus`, `paletteCopy`, `paletteAction`, `paletteHide`.
  - `paletteShortcutState() -> { wanted, registered }` for Settings, sent in `settings:get` as `paletteShortcutRegistered`.
- Window: `frame: false`, `width: 640`, `height: 420`, centred on the display under the cursor, `alwaysOnTop`, `skipTaskbar`, `show: false`, `backgroundMaterial: 'acrylic'` with a `#0b0d10cc` fallback colour, hides on `blur` and Escape, created lazily on first open and then reused.

- [ ] **Step 1: Write the failing test:** assert `require('../src/main/store').DEFAULTS.paletteShortcut === 'Control+Alt+Space'` (or the store's equivalent export; read `store.js` for its name).
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement** the default, the window, the IPC, the tray item "Search everything you said", and the Settings row:
  - Under Shortcut: a `<select id="palette-combo">` with the three combos, shown as `Ctrl + Alt + Space` etc.
  - Under it, a note `#palette-combo-note` reading "Taken by another app. Pick another." when not registered.
  - Changing the select re-registers through `registerFirst`.
- [ ] **Step 4: Run** the store test, `npx electron tools/check-ui.js`, and all unit suites. Expected: all pass.
- [ ] **Step 5: Commit** `Palette window, shortcut and Settings`.

### Task 6: Palette renderer

**Files:**
- Create: `src/renderer/palette.html` (markup and CSS, same CSP as `hud.html`), `src/renderer/palette.js`
- Modify: `tools/shoot-ui.js` (adds `palette-{light,dark}.png` from a stub corpus in `tools/ui-stub/fixture.js`), `tools/check-ui.js`

**Interfaces:**
- Consumes: Task 5 preload methods and `palette:show`; `PaletteLogic.search`, `PaletteLogic.actions`; `PageLogic.renderWords(text, { query })` for highlights and Thai.

- [ ] **Step 1: Write the failing probes** in `check-ui.js`:
  - typing `deck` shows rows with `<mark>`.
  - a Thai match row contains `span.th`.
  - ArrowDown moves `aria-selected`; Enter calls `paletteCopy` with that row's text; Tab calls `paletteAction('settings')`.
  - an empty corpus shows only the two actions.
- [ ] **Step 2: Run** `npx electron tools/check-ui.js`. Expected: palette probes FAIL.
- [ ] **Step 3: Build it:**
  - A big input in Newsreader ("Search everything you said"), then actions as rows, then results.
  - Each result row: when (mono, dim), text (Newsreader, Thai red), and for meetings the speaker.
  - Up/Down move, Enter copies (or runs an action), Tab opens Settings, Escape hides.
  - On `palette:show`: refetch the corpus, clear the input, focus it.
  - Glass: dark translucent ground over the acrylic, white text, same in both themes.
- [ ] **Step 4: Run** `check-ui` and `shoot-ui`, then look at both palette PNGs. Expected: probes pass; nothing clipped.
- [ ] **Step 5: Run the real thing:** `npm start`, press `Ctrl+Alt+Space`, search a word, Enter, paste into Notepad. Expected: the text pastes, and the palette is gone.
- [ ] **Step 6: Commit** `The palette`.

### Task 7: Docs, packaging check, release 0.5.2

**Files:**
- Modify: `README.md` (the "Usage" table gains `Ctrl + Alt + Space`; "The indicator" section describes the island; "Honest limitations" unchanged), `tools/test-ui-assets.js` (new renderer files referenced, fonts linked in `palette.html`)

- [ ] **Step 1: Run** every unit suite listed in Global Constraints, `check-ui`, and `npm run pack`; then check the asar lists `src/renderer/palette.html`, `palette.js`, `palette-logic.js` and `island-logic.js`. Expected: all pass, all four files present.
- [ ] **Step 2: Build and install locally** (`npx electron-builder --win nsis --x64 --publish never -c.extraMetadata.version=0.5.2-beta.1` from Bash, settings backed up to `%TEMP%`, silent install, relaunch). Dictate once and open the palette once. Expected: both work in the installed app.
- [ ] **Step 3: Final review** by a fresh reviewer on the branch diff. Fix Critical and Important findings test-first.
- [ ] **Step 4: Release:** feature PR → CI → board check → merge → `release/0.5.2` bump PR → merge → tag `v0.5.2` → release notes.
- [ ] **Step 5: Then** record the README demo GIF with the island (`tools/record-demo.ps1` with a synthesized mixed Thai/English sample, captioned as a synthetic voice), and make the social card from `tools/social-card.html`.
