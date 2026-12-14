# Language Modes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dictation and meeting mode transcribe with Parakeet in English mode and Qwen3-ASR in Thai + English mode, switchable in one click, falling back to Whisper.

**Architecture:** A small engine layer (`src/main/engines/`) gives Whisper, Parakeet and Qwen one `transcribe()` contract; `pickEngine()` chooses by `languageMode` and what is installed. Parakeet decodes in a worker thread; Qwen runs as a managed `llama-server` child. Setup downloads gain multi-file models and the llama.cpp runtime.

**Tech Stack:** Electron 43 (Node), sherpa-onnx-node 2.0.2 (already a dependency), llama.cpp `llama-server` (pinned release, bundled by download), whisper.cpp (existing).

**Spec:** `docs/superpowers/specs/2026-11-21-language-modes-design.md`

## Global Constraints

- Branch: `feat/meeting-mode` (unmerged; holds meeting mode + speakers). Build on it.
- Tests are plain Node scripts in `tools/test-*.js` (no framework); each prints `all passed` or exits 1.
- `languageMode` values exactly `'en'` | `'th-en'`; default `'en'`.
- Qwen server binds `127.0.0.1` on a port from `net` listen(0), never a fixed port.
- Every download is sha256-verified through `src/main/download.js`; hosts limited to its existing `HUGGINGFACE` / `GITHUB` allowlists.
- English words in English letters, Thai words in Thai script (scoring rule and product rule).
- Electron forbids external buffers: any sherpa call that returns audio or embeddings must pass `enableExternalBuffer = false` (see `src/main/speakers.js`).
- Heavy runs (benchmarks, e2e) only when `board check "heavy local"` is clear.

## Review Focus

1. Thai mode selected but the 2.5 GB download not finished (or failed midway) → dictation still works via Whisper, user sees why once. Test in Task 6.
2. `llama-server` crashes or is killed mid-meeting → segment marked failed, server restarted once, meeting continues. Test in Task 3.
3. Machine without an NVIDIA GPU picks Thai mode → CPU llama.cpp build downloaded, slower but correct. Test in Task 5 (asset choice).
4. Switching mode during a meeting → takes effect at the next segment, never mixes engines inside one segment. Test in Task 6.
5. Qwen returns a translation instead of a transcript (seen in benchmark on mixed clips) → no runtime detection possible; covered by short segments + the Tinglish gate in Task 7.

---

### Task 1: Engine contract, Whisper adapter, engine choice

**Files:**
- Create: `src/main/engines/index.js`, `src/main/engines/whisper.js`
- Test: `tools/test-engines.js`

**Interfaces:**
- Produces: `pickEngine({ languageMode, installed: { parakeet: bool, qwen: bool } }) -> 'parakeet' | 'qwen' | 'whisper'`;
  engine objects `{ id, transcribe({ wavPath, durationSeconds, words }) -> Promise<{ ok, text, words?, error?, elapsedMs }>, close() }`;
  `createWhisperEngine(getSettings)` wrapping `src/main/transcriber.js` (plain text) and `src/main/whisper.js` with `timestamps: true, words: true` when `words` is asked, returning `words` parsed with `meeting.parseTimestamped`.

- [ ] **Step 1: Write failing tests** `pickEngine`: `('en', parakeet installed) -> 'parakeet'`; `('en', not) -> 'whisper'`; `('th-en', qwen installed) -> 'qwen'`; `('th-en', not) -> 'whisper'`; unknown mode -> as `'en'`.
- [ ] **Step 2: Run `node tools/test-engines.js`** — expect FAIL (module missing).
- [ ] **Step 3: Implement** `pickEngine` and `createWhisperEngine` (no behaviour change for Whisper users).
- [ ] **Step 4: Run tests** — expect `all passed`; also `node tools/test-meeting.js` and `node tools/test-speakers.js` still pass.
- [ ] **Step 5: Commit** `Add engine layer and Whisper adapter`.

### Task 2: Parakeet engine (worker thread, word timings)

**Files:**
- Create: `src/main/engines/parakeet.js`, `src/main/engines/parakeet-worker.js`
- Test: `tools/test-engines.js` (add), uses model dir from env `YAPANESE_PARAKEET_DIR` and skips with a printed note if unset.

**Interfaces:**
- Produces: `createParakeetEngine(modelDir) -> engine` (Task 1 contract). `words` from sherpa result `tokens` + `timestamps` (seconds), merged into words at tokens that start with `▁`/space; `endMs` = next word's start or last timestamp + 0.2 s.
- Worker messages: `{ type: 'load', modelDir }` -> `{ type: 'ready', loadMs }`; `{ id, wavPath }` -> `{ id, ok, text, words, error }`.

- [ ] **Step 1: Failing tests:** `tokensToWords(['▁Hel','lo','▁there','.'], [0, 0.2, 0.5, 0.9])` -> `[{startMs:0,endMs:500,text:'Hello'},{startMs:500,endMs:1100,text:'there.'}]` (pure helper exported from `parakeet.js`); with the model: the first `*.clean.wav` in the `tools/bench-asr.js` work dir (env `YAPANESE_BENCH_DIR`) returns non-empty text and `words.length > 3`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** worker loading `OfflineRecognizer` (config exactly as `tools/bench-asr.js` `run()` builds it, `numThreads: 4`, `provider: 'cpu'`), reading 16 kHz mono WAV from disk, `getResult` -> `{text, tokens, timestamps}`.
- [ ] **Step 4: Run** — `all passed`.
- [ ] **Step 5: Commit** `Add Parakeet engine in a worker thread`.

### Task 3: Qwen3-ASR engine (managed llama-server)

**Files:**
- Create: `src/main/engines/qwen.js`
- Test: `tools/test-engines.js` (add); live part needs env `YAPANESE_QWEN_DIR` (runtime dir) + `YAPANESE_QWEN_MODEL` + `YAPANESE_QWEN_MMPROJ`, else skipped with a note.

**Interfaces:**
- Produces: `parseQwenOutput(content) -> string` (text after `<asr_text>`, trimmed; whole content if absent; `''` for null);
  `createQwenEngine({ runtimeDir, model, mmproj, log }) -> engine & { start(): Promise<void>, running(): bool }`.
  `transcribe` never returns `words`.
- Server: `llama-server.exe -m <model> --mmproj <mmproj> -ngl 99 --host 127.0.0.1 --port <free> -c 8192 --no-webui`, stdout/stderr to `<userData>/llama-server.log`; ready when `GET /health` is 200 (timeout 180 s). Request: `POST /v1/chat/completions` body as `tools/bench-thai.js` `qwenEngine()` sends it (`input_audio` base64 wav, `temperature: 0`, `max_tokens: 512`).

- [ ] **Step 1: Failing tests:** `parseQwenOutput('language Thai<asr_text>สวัสดี ครับ')` -> `'สวัสดี ครับ'`; `parseQwenOutput('hello')` -> `'hello'`; `parseQwenOutput(null)` -> `''`. Live: Thai FLEURS clip from `tools/bench-thai.js` work dir transcribes to text containing Thai characters; **killing the server process then transcribing again returns ok after one automatic restart** (Review Focus 2).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** free port via `net.createServer().listen(0, '127.0.0.1')`; one restart attempt per failed request; `close()` kills the child.
- [ ] **Step 4: Run** — `all passed`.
- [ ] **Step 5: Commit** `Add Qwen3-ASR engine via managed llama-server`.

### Task 4: Pipelines use the engine (dictation + meeting)

**Files:**
- Modify: `src/main/main.js` (`capture:result` handler, `history:transcribe` handler, `startMeeting` `transcribeSegment`), `src/main/meeting.js` (`createSession` `addSegment`)
- Test: `tools/test-meeting.js` (add)

**Interfaces:**
- Consumes: Task 1 contract; `currentEngine()` in `main.js` returns the engine object for `pickEngine(...)`, falling back to Whisper on any `ok:false` from Parakeet/Qwen (log once per session, then toast).
- `createSession` `transcribeSegment` may now return `{ ok, text, words }`: with `words` -> `dropRepeats(groupSentences(words))`; without words but text containing `-->` timestamps -> existing parse; plain text only -> one line `{ startMs: 0, endMs: durationSeconds*1000, text }`.

- [ ] **Step 1: Failing tests** in `tools/test-meeting.js`: session with fake `transcribeSegment` returning `{ ok:true, words:[...] }` produces sentence lines; returning `{ ok:true, text:'สวัสดี hello' }` (no timings) produces exactly one line spanning the segment, voiceprinted (fake `embedVoice` called once with the whole segment).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** the three cases in `addSegment`; switch `main.js` call sites to `currentEngine()`. `isNonSpeech` filtering stays for all engines.
- [ ] **Step 4: Run** all `tools/test-*.js` unit scripts — pass; `node tools/test-meeting-e2e.js` (heavy: check board) — PASS in English mode.
- [ ] **Step 5: Commit** `Route dictation and meetings through the chosen engine`.

### Task 5: Downloads for Parakeet, Qwen and the llama.cpp runtime

**Files:**
- Modify: `src/main/setup.js` (`MODELS`, `install`, `inspect`), `src/main/download.js` only if a multi-file helper is needed
- Test: `tools/test-setup.js` (add)

**Interfaces:**
- Produces in `MODELS`: `parakeet` `{ id:'parakeet', dir:'parakeet-tdt-0.6b-v2-int8', repo:'csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8', files:[{name, bytes, sha256}×4], required:false }`; `qwen` `{ id:'qwen', dir:'qwen3-asr-1.7b', repo:'ggml-org/Qwen3-ASR-1.7B-GGUF', files:[Q8_0 gguf, Q8_0 mmproj], required:false }`;
  `RUNTIMES.llama = { tag:'b12560', cuda:['llama-b12560-bin-win-cuda-12.4-x64.zip','cudart-llama-bin-win-cuda-12.4-x64.zip'], cpu:['llama-b12560-bin-win-cpu-x64.zip'] }` unpacked to `<LOCALAPPDATA>/yap/llama/`.
  `setup.paths()` -> `{ parakeetDir, qwenModel, qwenMmproj, llamaDir }`; `setup.installed()` -> `{ parakeet: bool, qwen: bool }` (all files present with right sizes, runtime has `llama-server.exe`).
- Sizes and sha256: take from each file's Hugging Face / GitHub listing at implementation time (HF API `tree` gives `lfs.oid` = sha256); verify the Parakeet mirror's files match the sherpa release tarball contents used in the benchmark (encoder 652,282,309 bytes).

- [ ] **Step 1: Failing tests:** `installed()` false for an empty temp models dir, true after writing stub files of the declared sizes; runtime asset list is `cuda` when `detectGpu()` reports NVIDIA, `cpu` otherwise (Review Focus 3, `detectGpu` stubbed).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** multi-file install (each file via existing `download()` with sha256), runtime zip via `unzip.extract`; `install({ extras:['parakeet'] })` and `install({ extras:['qwen'] })` independently; at launch, when setup is ready and `parakeet` missing, start its download in the background (as `ensureVoices` does for the speaker model).
- [ ] **Step 4: Run** — `all passed`; real download of Parakeet on this machine lands in `<LOCALAPPDATA>/yap/models/parakeet-tdt-0.6b-v2-int8/`.
- [ ] **Step 5: Commit** `Download Parakeet, Qwen3-ASR and llama.cpp runtime in setup`.

### Task 6: Language mode setting and the switch

**Files:**
- Modify: `src/main/store.js` (`DEFAULT_SETTINGS.languageMode = 'en'`), `src/main/main.js` (tray radio submenu, `setLanguageMode(mode)`), `src/preload/preload.js`, `src/renderer/meeting-panel.html/.js` (segmented control `EN | ไทย+EN`), `src/renderer/index.html` + `app.js` (settings row), `src/renderer/hud.js` (badge `EN`/`TH` on the pill, click toggles when idle)
- Test: `tools/test-engines.js` (add, `setLanguageMode` logic extracted as pure `nextModeState(current, requested, installed)`)

**Interfaces:**
- IPC: `language:get` -> `{ mode, installed, downloading: null | { received, total } }`; `language:set(mode)`; event `language:state` with the same shape to panel, main window and HUD.
- `setLanguageMode('th-en')` when Qwen is not installed: saves the mode, starts `install({extras:['qwen']})`, uses Whisper meanwhile, toast `Thai mode is downloading (2.5 GB). Using the standard model until it's ready.`; on completion starts the Qwen server and broadcasts. Switching to `'en'` closes the Qwen server.
- Meeting: the engine is chosen per segment at `addSegment` time (Review Focus 4).

- [ ] **Step 1: Failing tests:** `nextModeState('en','th-en',{qwen:false})` -> `{ mode:'th-en', engine:'whisper', download:'qwen' }`; `nextModeState('en','th-en',{qwen:true})` -> `{ mode:'th-en', engine:'qwen', download:null }`; `nextModeState('th-en','en',{parakeet:true})` -> `{ mode:'en', engine:'parakeet', download:null, stopQwen:true }`; mid-download failure leaves `engine:'whisper'` and surfaces the error (Review Focus 1).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** the state function, IPC, tray submenu (`Language ▸ ● English / ○ Thai + English`), panel control, settings row, HUD badge.
- [ ] **Step 4: Run** unit tests — pass; manual: switch in each of the four places, restart app, mode remembered.
- [ ] **Step 5: Commit** `Add English / Thai + English mode switch`.

### Task 7: Gates and the Tinglish fixture

**Files:**
- Create: `tools/make-tinglish-fixture.js` (Indy's recording + corrected transcript -> `tools/fixtures/tinglish/` split at pauses into clips with text, for `bench-thai.js`)
- Modify: `tools/bench-asr.js`, `tools/bench-thai.js` (`--engines app:en` / `app:th-en` run the real engine layer; `--gate` exits 1 when a spec gate fails)

- [ ] **Step 1:** Add `--gate` with the spec's thresholds (EN WER ≤ 2.0% clean, ≤ 2.5% call/noisy, 0 invented; TH CER ≤ 8%, EN in th-en ≤ 2.5%).
- [ ] **Step 2: Run** (board heavy-local clear) `node tools/bench-asr.js run <dir> --engines app:en --gate` and `node tools/bench-thai.js run <dir> --engines app:th-en --gate` — both exit 0.
- [ ] **Step 3: Run** `node tools/test-meeting-speakers-e2e.js <fixture>` in English mode — PASS; repeat with `languageMode: 'th-en'` and report the numbers (no bar).
- [ ] **Step 4:** When Indy's recording arrives: draft transcript with Qwen, Indy corrects it, `make-tinglish-fixture.js` builds the set, run `bench-thai.js --sets tinglish` and report CER / English-kept.
- [ ] **Step 5: Commit** `Language mode gates and Tinglish fixture`; post board report with the numbers.
