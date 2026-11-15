# Meeting mode — design

## Why
Transcribe any meeting Indy joins (Meet, Zoom, Teams, anything) locally, with no bot in the call.

## Goals
- A mode toggled from the tray: **Start meeting transcription** / **Stop meeting transcription**.
- Captures the mic ("Me") and Windows system audio via loopback ("Them") on separate tracks.
- Transcribes in the background during the meeting (segments of ~25–45 s, cut at a quiet moment).
- Output: timestamped, speaker-labelled `.txt` in `Documents/Yapanese Meetings/`, rewritten after each
  segment so it survives a crash. Also added to history when the meeting stops.

## Non-goals
Live captions, naming individual remote speakers, auto-detecting meetings.

## Approaches
1. **System loopback + mic in a hidden Electron window (picked).** Platform-agnostic, local, no API.
2. Meeting bot (Recall-style): needs cloud and per-platform work. Rejected: against "nothing leaves your machine".
3. Single mixed stream: simpler but no Me/Them labels. Rejected: labels are nearly free with two tracks.

## How
- `src/renderer/meeting.html/.js` + `meeting-worklet.js`: hidden window. Mic via `getUserMedia`
  (echo cancellation on), system audio via `getDisplayMedia` answered by `setDisplayMediaRequestHandler`
  with `audio: 'loopback'` (video track discarded). Each track resampled to 16 kHz mono.
- Segments go to main as Int16 PCM with source + offset; main writes a temp WAV, runs whisper-cli
  **with timestamps**, parses lines, shifts by segment offset, merges both tracks by time.
- `src/main/meeting.js`: pure parse/merge/format helpers + a serial transcription queue. Tested by
  `tools/test-meeting.js`.
- Dictation path untouched; both can run at once.

## Caveat
Without headphones the mic hears the speakers; echo cancellation reduces but may not remove duplicates.
