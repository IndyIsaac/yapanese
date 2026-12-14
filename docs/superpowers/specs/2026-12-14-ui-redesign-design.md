# Yapanese UI redesign

Date: 2026-12-14
Status: waiting for Indy's sign-off
Mockups: `yap-a-spoken-page`, `yap-b-multitrack`, `yap-c-island` (shown in chat 2026-12-14)

## Goal

Make Yapanese look like it was built by a top product studio. It's open source, so the README
screenshots are the first thing a stranger sees. The look should show what only Yapanese does:
English and Thai in the same sentence, on your own PC, with meetings split by voice.

Three concepts, one app. Each concept takes the job it fits best:

| Where | Concept | Job |
|---|---|---|
| Main window: Today, All, Settings, Setup | A, the spoken page | Read back and copy what you said |
| Main window: Meetings (new view) | B, multitrack | See who spoke when, play it back |
| Anywhere on screen | C, the island and the palette | Dictate, and find anything you said without opening the window |

## Shared rules

These keep the three concepts looking like one product.

- **Red always means Thai.** Thai words in transcripts, the TH and E+T badge, and the Thai offer
  are all red. Red doesn't mean "recording" or "Me" anywhere. In meetings, Me is plain ink (black
  in light mode, white in dark mode) and the other voices get their own colours.
- **Three fonts, each with one job.**
  - Newsreader for anything the user said.
  - Noto Serif Thai for Thai inside it, so the Thai sits at the same weight as the English.
  - Geist for controls.
  - Geist Mono for times, counts and keys.

  All are OFL fonts, bundled through `src/renderer/fonts.css` and never loaded from the web, since
  the app runs offline. Inter goes away.
- **Light and dark follow Windows** (`nativeTheme.shouldUseDarkColors`, updated live). One set of
  tokens with a light and a dark value each. A was drawn light and B dark; both screens ship in
  both modes. Today the app is dark only.
- **Type does the work.** Big type for the date and the words, small mono for the details. No grid
  of cards, no stat tiles, no sidebar of icons.
- **Colour tokens** (first values, tuned in the build):

  | Token | Light | Dark | Use |
  |---|---|---|---|
  | `--paper` | `#f4f6f9` | `#0f1418` | window ground |
  | `--ink` | `#16181d` | `#e6ece9` | text, Me |
  | `--dim` | `#8a919e` | `#7d8b88` | times, labels |
  | `--rule` | `#dde2ea` | `#2a353c` | hairlines |
  | `--thai` | `#d8392a` | `#ff6a4d` | Thai, language badge |
  | `--voice-2` | `#1f9e7a` | `#5fd4b0` | Speaker 2 |
  | `--voice-3` | `#7a52d1` | `#c9a8ff` | Speaker 3 (more hues for 4+) |

## A: the spoken page (History, Settings, Setup)

- **Top bar instead of sidebar.**
  - Left: the wordmark `Yap` + italic `anese`.
  - Middle: plain text tabs: Today, All, Meetings, Settings. Setup only appears while something is
    missing, and gets a dot.
  - Right: the EN · TH · E+T switch.
- **Today** has a huge date line ("Sunday, 14th"). Under it, one mono line: number of dictations,
  number of meetings, "all of it stayed on this PC".
- **Each dictation is one row.** Time on the left in mono, the words in Newsreader, Thai in red.
  - Words changed by the word list get a dotted underline.
  - Copy appears on hover, and clicking a row copies it.
  - Rows older than today are smaller and dimmer.
- **Side column.**
  - Words today.
  - English/Thai split bar.
  - The hold-to-talk keys.
  - One line explaining the dotted underline.
- **All** is the same list grouped by day, with a search field.
- **Settings and Setup** keep every current control and id, so `app.js` logic doesn't change.
  - They get restyled into the same top-bar layout: section names in Newsreader, controls in Geist.
  - The word-fixes textarea stays as it is.
- Entry data already exists in `history.json`. Language per word comes from checking the script
  (Thai block `฀-๿`), so nothing new is stored.

## B: multitrack (Meetings)

- **New Meetings view.** It reads `Documents/Yapanese Meetings/*.txt`. Each line is
  `[h:mm:ss] Speaker: text`; this is the existing format, parsed rather than changed.
- **Top: the day as a timeline**, 08:00 to now.
  - One lane per voice.
  - Dictations from `history.json` sit on the Me lane.
  - A red "now" line.
  - A day picker (‹ date ›).
- **Clips show real waveforms when the audio was kept.** The audio comes from the meeting's
  `… audio/manifest.json` and the dictation copies in `Yapanese Recordings`.
- **Without kept audio**, a clip is a flat bar the length of the speech. The view shows one line:
  "Turn on Keep recordings in Settings to see and play the audio."
- **Bottom: the selected meeting's transcript**, coloured by speaker. Side panel shows share of
  talk per voice, the mode, and whether audio was kept.
  - The play button and Space play the kept audio from the selected line.
  - ← and → jump between lines.
  - Without audio there's no play button.
- **Renaming a voice** ("Speaker 2" → a name) is out of scope here. The panel is built so it can be
  added later.

## C: the island and the palette

- **The island replaces today's pill** (`hud.html`, `hud.js`). It's a black capsule at the bottom
  of the screen, in both light and dark mode, with four states:

  | State | Shows |
  |---|---|
  | idle | grey dot + `EN` / `TH` / `E+T` |
  | held | red-pulsing dot, live level bars, timer, mode |
  | processing | "writing…" |
  | done | ✓ + the first words of what was pasted (Thai in red) + word count, for ~2.5 s |

- **Correction to the mockups:** the island can't show words *while* you speak. Parakeet and the
  Thai engines write the text after you let go of the keys. The "held" state therefore shows your
  voice level, and the words appear in the "done" state. Live words would need streaming models:
  a separate spike, not part of this redesign.
- **The palette** opens with `Ctrl+Alt+Space` (changeable in Settings). It's a small frameless
  window, centred, with a blurred dark glass look.
  - Type to search everything you said, across dictations and meeting lines, with matches
    highlighted.
  - Enter copies. Tab opens Settings.
  - Actions include "Start a meeting".
  - If the shortcut is taken, it shows the same failure message the meeting hotkey uses today.
- "Pasted into Outlook" from the mockup is dropped. The app doesn't record the target window.

## The Thai offer

Today Thai is hidden: switching the badge to TH or E+T silently starts a 2.5 GB download
(`src/main/engines/index.js:47`). New behaviour:

1. **First launch, Setup.** Once the English engine is in, an optional step offers Thai: "Speak Thai
   too? Yapanese can write English and Thai in the same sentence. Adds a 2.5 GB download, runs
   offline like the rest." · Add Thai · Not now.
2. **History card.** It shows until Thai is installed or the card is dismissed, and the dismissal
   is remembered (new setting `thaiOfferDismissed`).
   - Copy: "พูดไทยด้วยไหม? Mix English and ไทย in one sentence, the way you actually talk.
     2.5 GB, offline."
   - Buttons: Add Thai · ✕.
3. **Badge confirm.** Choosing TH or E+T without a Thai engine asks first: "This needs the Thai
   engine (2.5 GB). Download now?" · Download · Stay on English. This replaces the silent download:
   `nextModeState` still reports `download: 'qwen'`, and the caller asks before it runs.

## Releases

| Release | Contents | Estimate |
|---|---|---|
| 0.5.0 | Tokens, fonts, light/dark, A (Today, All, Settings, Setup), Thai offer | ~1.5 days |
| 0.5.x | C: island and palette | ~2 days |
| 0.6.0 | B: Meetings view with timeline and playback | ~2–3 days |
| right after 0.5.0 | README rewrite for Thai readers (see below), with 0.5.0 screenshots | ~0.5 day |
| after 0.6.0 | Swap in screenshots of the island and Meetings | ~1 hour |

Each release goes out the usual way:

1. Feature PR, with CI passing.
2. Merge.
3. Bump PR.
4. Tag.
5. Write the release notes.

## README for Thai readers

Approved 2026-12-14. The README is aimed at Thai people looking for this kind of tool. They search
in Thai, and few tools handle English and Thai in one sentence.

- **First screen is bilingual.**
  - A Thai headline sits above the English one: "พิมพ์ด้วยเสียง ไทยปนอังกฤษได้ในประโยคเดียว ฟรี
    ออฟไลน์ บน Windows".
  - Under it, a link to the full Thai page, `README.th.md` ("อ่านภาษาไทย").
- **`README.th.md`, a full Thai version.**
  - Written as Thai people write for each other, casual and Tinglish-friendly, not translated
    word for word.
  - It uses the words people actually search for, in normal sentences: พิมพ์ด้วยเสียง,
    แปลงเสียงเป็นข้อความ, ถอดเสียงการประชุม, ไทยปนอังกฤษ, ใช้ออฟไลน์, ฟรี โอเพนซอร์ส.
- **Proof up front.**
  - The demo GIF shows a mixed sentence going in and coming out with the Thai in red, as in the
    0.5.0 look.
  - One screenshot of Today in each theme.
- **An honest comparison** with what Thai users already know, such as phone voice typing and paid
  dictation apps.
  - Each claim gets checked against the other product's own docs at write time.
  - Nothing goes in that can't be verified.
- **Discovery.**
  - GitHub topics: `thai`, `thai-language`, `speech-to-text`, `voice-typing`, `dictation`,
    `meeting-transcription`, `offline`, `windows`, `whisper`, `tinglish`.
  - A bilingual repo description.
  - A social card with the Thai headline.
- **Honesty.**
  - The Thai engine people download is Qwen3-ASR (2.5 GB). OpenThai isn't publicly downloadable, so
    the README doesn't promise it.
  - Accuracy claims come only from our own measured runs.
- **Out of scope:** posting in Thai communities (Pantip, Facebook groups, Blognone). That's
  publishing on Indy's behalf, so it happens only if he asks, one post at a time.

## Testing

- All 13 existing unit suites stay green.
- **New unit tests** for the pure parts:
  - splitting a line into Thai/Latin runs
  - parsing a meeting `.txt` into turns
  - search ranking over entries and meeting lines
  - the Thai-offer decision (show or hide, by installed engines and the dismissed setting)
  - the badge flow asking before a download
- **Screens:** screenshots of each view, light and dark, at the default 940×660 window and at its
  minimum size. Each one is checked for overflow, contrast (WCAG AA for body text) and Thai
  rendering.
- A local install on Indy's PC before each tag.

## Out of scope

- Live words while speaking (streaming spike, later).
- Naming meeting voices.
- Moving the renderer to a framework. It stays plain HTML, CSS and JS; the 21st.dev parts are used
  for how they behave, rewritten in plain JS.
- Any change to engines, accuracy or the meeting speaker logic.

## Risks

- **Fonts.** Bundling Noto Serif Thai and Newsreader adds roughly 300–500 KB, which is fine. Thai
  line height in Newsreader rows needs tuning so tone marks don't clip.
- **Shortcut clash.** `Ctrl+Alt+Space` can clash with other apps, so it has a fallback message and
  can be changed in Settings.
- **Old meetings.** Most of them have no kept audio, so B shows flat clips for them. This is
  expected, and the view explains it.
