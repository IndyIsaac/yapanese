# Language modes: English (Parakeet) and Thai + English (Qwen3-ASR) — design

Approved by Indy on 2026-11-21 ("a").

## Why
Indy's meetings are mostly English, sometimes Thai, often Tinglish (English words inside Thai sentences).
Measured on this machine (tools/bench-asr.js, tools/bench-thai.js):

| Engine | Thai (CER) | English (WER) | Time/clip | Notes |
|---|---|---|---|---|
| Parakeet TDT 0.6B v2 int8 (sherpa-onnx, CPU) | — (no Thai) | 1.2–1.6% | 0.45–0.7 s | word timings; no GPU needed |
| Qwen3-ASR 1.7B Q8 (llama.cpp CUDA) | 6.2% | 1.7% | 0.9 s | 63 s cold load; no word timings; locks to one language per clip |
| Whisper large-v3-turbo q5_0 (today) | 72% (auto) / 15.7% (th) | 4.3–4.9% | 0.9–2.9 s | repeats sentences; auto-detect writes Chinese |

## Goals
- Two modes, applied to dictation **and** meeting mode:
  - **English** (`languageMode: 'en'`, default): Parakeet v2.
  - **Thai + English** (`languageMode: 'th-en'`): Qwen3-ASR 1.7B. English words in English letters, Thai words in Thai script.
- One-click switch: meeting panel, tray menu, main-window settings, dictation pill. Remembered across restarts.
- Thai mode's 2.5 GB download happens only when Thai mode is first turned on, with progress shown.
- Whisper stays as the fallback when the mode's engine is missing or fails, so the app never stops working.

## Non-goals
Automatic mode switching (later, after Indy's Tinglish recording shows detection quality), languages other than EN/TH,
GPU for Parakeet.

## Approaches considered
- **A. Two modes (chosen):** best English accuracy and speed, speaker labels keep word timings in English mode; Thai cost only for those who turn it on.
- B. Qwen3 for everything: one mode, but needs GPU, ~1 min cold start, no word timings for speaker split.
- C. Automatic per-sentence switching: deferred; build after A with real Tinglish data.

## Decisions
- Engine contract (all three): `transcribe({ wavPath, durationSeconds, words }) -> { ok, text, words?, error?, elapsedMs }`;
  `words` = `[{ startMs, endMs, text }]` when the engine can, else absent.
- Parakeet runs in a `worker_threads` worker, model loaded once at launch (~1.8 s), so decoding never blocks the main process.
- Qwen runs as a bundled `llama-server` child on a free 127.0.0.1 port (never a fixed port: 8799 is taken on this machine),
  started when Thai mode is selected (at launch if saved), killed on quit or switch back to English. Output
  `language X<asr_text>TEXT` -> TEXT.
- Thai mode meeting segments have no word timings: one transcript line per segment (segments are already cut at pauses,
  4–12 s), voiceprint over the whole segment. Qwen picks one language per clip, so short segments matter.
- Downloads (setup.js, sha256-verified, existing download.js allowlist):
  Parakeet = 4 files from Hugging Face mirror `csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8`
  (encoder.int8.onnx, decoder.int8.onnx, joiner.int8.onnx, tokens.txt);
  Qwen = `ggml-org/Qwen3-ASR-1.7B-GGUF` Q8_0 model + Q8_0 mmproj;
  runtime = llama.cpp release zip (CUDA 12.4 x64 + cudart when an NVIDIA GPU is detected, else win-cpu-x64), pinned tag.
- Scoring rule for Thai tests: Thai per character, English per word; English words must be in English letters.

## Gates (must pass before merge)
- tools/bench-asr.js English mode: WER ≤ 2.0% clean, ≤ 2.5% call/noisy, 0 invented words.
- tools/bench-thai.js Thai mode: Thai CER ≤ 8%, English WER ≤ 2.5%.
- Meeting e2e (tools/test-meeting-speakers-e2e.js) in English mode: ≥ 85% right person, 3 people, 0 echoes.
- Indy's 2-minute Tinglish recording, corrected transcript as fixture: report the number; no bar until we have one.

## Open
- Qwen cold start (63 s measured on first load): measure warm reload; if still slow, start the server at launch when
  Thai mode is saved.
- Qwen3-ASR 0.6B as a lighter option for machines without a GPU: benchmark later.
