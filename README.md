<div align="center">

<img src="assets/icon.png" width="88" alt="">

# Yapanese

### Local dictation for Windows. Hold a key, talk, and the text lands where your cursor is.

English, Thai, or both mixed in one sentence. No account, no cloud, no per-minute billing.

**พิมพ์ด้วยเสียงบน Windows พูดไทยปนอังกฤษในประโยคเดียวได้ ฟรี ไม่ส่งเสียงขึ้นคลาวด์** · [อ่านภาษาไทย ↓](#thai)

[![Build](https://github.com/IndyIsaac/yapanese/actions/workflows/build.yml/badge.svg)](https://github.com/IndyIsaac/yapanese/actions/workflows/build.yml)
[![Licence](https://img.shields.io/badge/licence-MIT-e8422f)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-2a2a30)

<br>

<a href="https://github.com/IndyIsaac/yapanese/releases/latest">
  <img src="https://img.shields.io/badge/Download%20for%20Windows-e8422f?style=for-the-badge&logo=windows&logoColor=white&labelColor=1a1a1d" alt="Download for Windows" height="42">
</a>

<sub>Windows 10 or 11, 64-bit · no account, no sign-up · sets itself up on first launch</sub>

<br>

<img src="assets/demo.gif" width="820" alt="The island listening to a mixed Thai and English sentence, writing it, and pasting it into a message">

<sub>A synthesized Thai voice says a mixed sentence; Yapanese wrote it on this PC with Qwen3-ASR in 1.5&nbsp;s. The island is the app's own code, rendered off screen (<code>tools/make-demo.js</code>). Note "slide" came out in Thai script: mixed sentences still do that sometimes.</sub>

</div>

<br>

## Why this exists

Dictation on Windows usually means a subscription and your voice on someone
else's server. The models that make it work are open, run locally, and are fast
enough on ordinary hardware. What's missing is the part that makes them
disappear into your workflow.

That's this: a tray app, one global shortcut, and your words in whatever window
you were already using.

It also takes Thai, including Thai and English in the same sentence, the way a
lot of people in Thailand actually talk at work.

## What it does

| | |
|---|---|
| **Hold to dictate** | Hold the shortcut, talk, let go. The text pastes into the focused app. |
| **Double tap to lock** | Locks recording on for long-form thinking aloud. Tap once to stop. |
| **Searchable history** | Every transcript is saved locally *before* delivery, so a failed paste is an inconvenience, never a lost thought. |
| **Search from anywhere** | **Ctrl + Alt + Space** opens a search of every dictation and meeting line, without opening the window. Enter copies. |
| **Ignores the room** | Voice activity detection discards background noise, so a desk or webcam mic doesn't produce invented sentences. |
| **Uses your GPU** | Runs on CUDA when a compatible whisper.cpp build is present, otherwise CPU. |
| **Meeting mode** | Transcribes any call (Meet, Zoom, Teams…) on your machine, with no bot in the call. Your mic is "Me", the call is told apart by voice into Speaker 1, 2… which you can rename. Saved to `Documents\Yapanese Meetings`. |
| **Meetings view** | Your day as a thin strip; open a meeting and it gets its own tracks, one lane per voice, that you can zoom (Ctrl + scroll) and click to jump to any line. The transcript and who talked how much sit below. With **Keep recordings** on, the lanes show the real waveforms and Space plays the call back from any line. |
| **English, Thai, or both** | `EN`, `TH`, or both on for Thai and English mixed in one sentence. Switch from the island, the meeting panel, the tray or Settings. |
| **Word fixes** | Your own "heard = write" list for names and brands a model keeps spelling the way they sound. |

<br>

<div align="center">
<img src="assets/screenshot-today.png" width="49%" alt="The Today page in the light theme, with Thai words shown in red">
<img src="assets/screenshot-meetings.png" width="49%" alt="The Meetings view: the day as a thin strip, the open meeting zoomed in with one waveform lane per voice, and its transcript below">
<br>
<img src="assets/screenshot-all-dark.png" width="49%" alt="The All page in the dark theme, every dictation grouped by day and searchable">
<br>
<sub>Today, Meetings and All, light and dark. Thai is set in red. Sample text.</sub>
</div>

<a id="thai"></a>

## ภาษาไทย

Yapanese เป็นแอปพิมพ์ด้วยเสียงบน Windows ที่ฟังภาษาไทยได้ และพูดไทยปนอังกฤษในประโยคเดียวก็ได้
กดปุ่ม Ctrl + Win ค้างไว้ พูด แล้วปล่อย ข้อความจะไปขึ้นตรงที่เคอร์เซอร์อยู่ จะเป็น LINE, Word,
Gmail หรือช่องแชทไหนก็ได้

- **ฟรี โอเพนซอร์ส** ไม่ต้องสมัคร ไม่ต้องล็อกอิน ไม่มีค่ารายเดือน
- **ถอดเสียงบนเครื่องคุณเอง** เสียงและข้อความไม่ถูกส่งออกไปไหน ใช้เน็ตแค่ตอนโหลดโมเดลครั้งแรกกับตอนเช็กอัปเดต
- **ถอดเสียงการประชุม** Zoom, Google Meet, Teams ได้ โดยไม่ต้องมีบอทเข้าห้อง แยกคนพูดเป็น Speaker 1, 2… แล้วตั้งชื่อเองได้ ย้อนดูได้ในหน้า Meetings เป็นไทม์ไลน์ทั้งวัน แยกตามคนพูด
- **ค้นทุกอย่างที่เคยพูด** กด Ctrl + Alt + Space ได้จากทุกที่ พิมพ์คำที่จำได้ แล้วกด Enter เพื่อคัดลอก
- **สอนคำที่มันถอดผิดบ่อยๆ ได้** เช่น ชื่อคน ชื่อร้าน ชื่อแบรนด์ ใส่ไว้ใน Settings › Language

### เริ่มใช้ภาษาไทย

1. โหลด `Yapanese-Setup` จาก[หน้า Releases](https://github.com/IndyIsaac/yapanese/releases/latest) แล้วติดตั้ง ไม่ต้องใช้สิทธิ์ admin
2. Windows จะเตือนเพราะตัวติดตั้งยังไม่ได้เซ็นรับรอง กด More info แล้วกด Run anyway
3. เปิดแอปครั้งแรก กดปุ่มเดียวให้มันตั้งค่าตัวถอดเสียง รอราวหนึ่งนาที
4. กด **TH** ที่มุมขวาบนของหน้าต่าง แอปจะถามก่อนโหลดโมเดลภาษาไทย (2.5 GB โหลดครั้งเดียว)

ปุ่ม **EN** กับ **TH** กดเปิดปิดแยกกันได้ ติดทั้งคู่คือโหมดไทยปนอังกฤษ ติด **TH** อย่างเดียวสำหรับพูดไทยล้วน
ติด **EN** อย่างเดียวสำหรับพูดอังกฤษล้วน ซึ่งแม่นที่สุด

### บอกกันตรงๆ

- ภาษาไทยล้วน ในชุดทดสอบของเราผิดราว 6 ตัวอักษรจากทุก 100 ตัว
- ไทยปนอังกฤษยังเป็นเรื่องที่ยากที่สุด คำอังกฤษบางคำอาจออกมาเป็นตัวไทยตามเสียง คำที่ใช้บ่อยใส่ไว้ใน Word fixes ได้
- ตัวเลขออกมาเป็นคำ เช่น หนึ่งพัน ไม่ใช่ 1,000
- ใช้ได้เฉพาะ Windows 10 และ 11 แบบ 64-bit

เจอปัญหาหรืออยากได้อะไรเพิ่ม [เปิด issue](https://github.com/IndyIsaac/yapanese/issues) เป็นภาษาไทยได้เลย

## Speed

Measured on an Intel i7-14700F with an RTX 5050, model `large-v3-turbo-q5_0`:

| audio length | CPU | GPU |
|---|---|---|
| 2 seconds | 2.0 s | **0.8 s** |
| 11 seconds | 2.6 s | **0.9 s** |

Whisper's encoder always processes a fixed 30-second window, so a two-second
clip costs the same as a thirty-second one unless you cap it. Yapanese sizes
that window to the actual clip — most of the distance between "instant" and
"why is this taking so long".

## Install

Two steps. The installer is the first one.

### 1 · Install the app

**[Download the installer](https://github.com/IndyIsaac/yapanese/releases/latest)** and run it. No
cloning, no toolchain, no build step — it installs to your user account, so it
does not ask for administrator rights.

Windows will warn you on first run because the installer is unsigned; see
[Honest limitations](#honest-limitations).

### 2 · Let it set itself up

Yapanese opens on a setup screen the first time you run it. It checks what
your machine already has and downloads the rest — the transcription engine and
the speech model. Press one button and wait about a minute.

> **Dictation does not work until this finishes.** The shortcut, the tray
> item and the Record button are all disabled until it does, deliberately:
> a recording that cannot be transcribed is a thought you have already said
> out loud and cannot get back.

It picks the NVIDIA build if it finds a suitable card and the CPU build
otherwise, and you can override that. Everything it downloads is pinned to a
published release and checked against a SHA-256 before it is installed.

After that, the app only goes online to fetch a model the first time a
feature needs it (below), and to check for updates if you let it. Your audio
and transcripts never leave the machine.

<details>
<summary>Or build it from source</summary>

```powershell
git clone https://github.com/IndyIsaac/yapanese.git
cd yapanese
npm install
npm run dist       # -> dist\Yapanese-Setup-<version>.exe
npm start          # or just run it from source
```

Running from source, Yapanese adds a "Yapanese (test copy)" shortcut to the
Start Menu on first launch, so the taskbar and notifications show its icon
rather than Electron's.

</details>

### What setup installs

| | | |
|---|---|---|
| **whisper.cpp** | 8 MB · CPU<br>640 MB · CUDA | The program that transcribes. Lands in `%LOCALAPPDATA%\yap\bin`. |
| **Speech model** | 547 MB | `large-v3-turbo-q5_0`. Lands in `%LOCALAPPDATA%\yap\models`. |
| **Voice detection** | 865 KB | Silero, so room noise never becomes invented text. |
| **English engine** | 661 MB | NVIDIA Parakeet TDT 0.6B v2 (int8), fetched in the background. Faster and more accurate English than Whisper; Whisper covers until it lands. |
| **Speaker voices** | 40 MB | TitaNet-small, fetched the first time you start a meeting. |
| **Thai engine** | 2.5 GB + runtime | Qwen3-ASR 1.7B through llama.cpp, fetched only when you first turn Thai on. |

The CUDA build is large because it carries NVIDIA's own libraries, and worth
it: 2.0 s becomes 0.8 s on the clip in the table above. Its first run pays a
one-time CUDA compilation cost — if it is slow once and fast forever after,
that is why.

<details>
<summary>Or install the prerequisites yourself</summary>

Setup is a convenience, not a requirement. Put
[`whisper-cli`](https://github.com/ggml-org/whisper.cpp/releases) on your
`PATH` or in `%LOCALAPPDATA%\yap\bin`, and the
[models](https://huggingface.co/ggerganov/whisper.cpp) in
`%LOCALAPPDATA%\yap\models`, and Yapanese will find them and skip the screen
entirely. It only ever removes files it installed itself.

`node tools/test-setup.js` reports what it can see, and
`--install` runs the same code the screen does, without the UI.

</details>

<details>
<summary>Uninstalling</summary>

The uninstaller removes the app. It deliberately leaves
`%LOCALAPPDATA%\yap` alone — that folder is shared with the `yap` CLI if you
have it, and silently deleting somebody else's tool is not the uninstaller's
call. Delete it by hand to reclaim the download.

Your transcripts live separately in `%APPDATA%\Yapanese` and are also left
behind, so reinstalling keeps your history.

</details>

## Usage

Default shortcut is **Ctrl + Win**, changeable in Settings.

| gesture | result |
|---|---|
| **Hold** | Records while held, transcribes on release |
| **Double tap** | Locks recording on indefinitely |
| **Tap** while locked | Stops and transcribes |
| **Ctrl + Alt + M** | Starts or stops a meeting transcript |
| **Ctrl + Alt + Space** | Searches everything you said, from anywhere. Enter copies. Changeable in Settings |

Click the `EN` badge on the island to cycle English → Thai → both
(`E+T`), or use the `EN` and `TH` chips at the top of the main window. Use English-only when you speak only English: it is the most
accurate. Turn on both when you mix the two, even inside one sentence.

## How it works

```
global keyboard hook
  └─ capture ............ Web Audio, 16 kHz mono, hidden renderer
      └─ WAV ............ written straight to temp — no conversion step
          └─ whisper-cli --vad ...... speech detection, then transcription
              └─ history ............ saved before delivery is attempted
                  └─ clipboard + Ctrl+V into the focused window
```

Three decisions worth explaining:

**The transcript is saved before it is delivered.** Delivery is allowed to be
best-effort because the record is already safe.

**Text is pasted, not typed.** Synthesised keystrokes mangle Unicode and
anything the Windows key API treats as syntax. A clipboard paste moves the whole
string verbatim in one keystroke; your previous clipboard is restored after.

**A keyboard hook, not a registered shortcut.** Windows global shortcuts only
report key-down and refuse modifier-only combinations, so neither hold nor
double-tap is possible with them.

## Settings

| Setting | Default | |
|---|---|---|
| Microphone | system default | Any input Windows exposes |
| Shortcut | Ctrl + Win | Also Alt+Win, Ctrl+Shift, Win |
| Ignore background noise | on | Voice activity detection |
| Transcription quality | Balanced | Accurate · Balanced · Fast |
| Paste automatically | on | Off copies to clipboard instead |
| Keep the indicator on screen | on | Off shows it only while dictating |
| Start with Windows | off | Launches hidden in the tray |

### Bluetooth headsets

The list holds whatever Windows currently exposes as an input, and it updates
as devices come and go. Bluetooth earbuds are the awkward case: connected for
music they are an *output* only, and no microphone of theirs exists for any
application to record from until Windows brings up the hands-free profile.
If yours appears under Output but not Input, that is the state you are in —
re-pairing usually settles it.

Two things follow from choosing one. Hands-free audio is narrowband, so your
music drops to call quality for as long as you are recording; and the device
disappears whenever the earbuds sleep. Yapanese keeps a disconnected choice
selected rather than silently swapping it, says so under the dropdown, and
flashes `Default mic` on the island if a recording starts without it —
talking quietly into earbuds while the laptop's own microphone is the one
listening is the failure worth catching.

### The island

A small black capsule at the bottom of the screen, the same in light and dark
mode. At rest it shows a grey dot and the language: `EN`, or `TH` / `E+T`
in red. Drag it anywhere; it stays where you put it and comes back there next
launch. Clicking it opens the main window, and clicking the language switches
it.

| State | Shows |
|---|---|
| idle | grey dot, language |
| held | white dot, live levels, the clock, language |
| processing | *writing…* |
| done | ✓, the first words of what was pasted (Thai in red), the word count |

A pasted result stays up for 2.5 seconds. A copied one leads with *Copied*
and stays longer, because it is a job you still have to finish. Red only ever
means Thai, so problems show as an amber dot and amber text instead.

The words appear after you let go, not while you speak: the engines write the
text once the recording ends.

It is deliberately present when idle rather than appearing only once you
start talking: an indicator you cannot see is indistinguishable from an app
that has stopped working. It recedes into the desktop when you are not near
it and comes forward when your pointer is. If it is genuinely in the way,
turn it off in Settings and it shows only while dictating.

An amber dot at rest means setup is unfinished, and dictation is refused until
it is done.

Transcripts live as plain JSON in `%APPDATA%\Yapanese` — readable, portable and
deletable without this app being involved.

## Updates

Yapanese checks GitHub for a newer release a few seconds after launch and
every six hours after that. When there is one, a bar appears at the top of the
window: what the version is, one line on what changed, and a button.

Nothing is downloaded until that button is pressed. An app that quietly pulls
a hundred megabytes over somebody's tethered connection has made a decision
that was not its to make — and this one is otherwise careful never to touch
the network. If you would rather not be asked, turn on **Download updates in
the background** in Settings › Updates.

Once downloaded, the update installs itself: Yapanese restarts into the new
version after it has been left alone for half a minute, so it never cuts off a
dictation. **Restart now** on the bar does it straight away.

<details>
<summary>Cutting a release</summary>

The version in `package.json` is what the update check compares against, so
it has to go up, and the tag has to match it.

```powershell
npm version minor        # or patch — writes package.json and commits
git push origin main --follow-tags
```

The tag triggers `.github/workflows/build.yml`, which builds the installer and
attaches three things to the release: the `.exe`, its `.blockmap`, and
`latest.yml`. **All three matter.** `latest.yml` is the feed — without it in
the release, existing installs have no way to discover the new version and
will silently never update. The blockmap is what lets an update download only
the changed parts rather than the whole installer. The workflow fails loudly
if `latest.yml` was not produced.

Whatever you write in the GitHub release body is what users see as the "what
changed" line, so the first line should be a sentence a non-technical person
can act on.

</details>

## Honest limitations

- **Windows only.** The keyboard hook, paste path and tray behaviour are all
  platform-specific.
- **Yapanese sees every keystroke while running.** A low-level keyboard hook is
  the only way to detect hold and double-tap gestures. Non-shortcut keys are
  discarded immediately, nothing is logged or stored, and nothing is
  transmitted — but it is a real capability and you should know it is there.
- **The installer is unsigned.** SmartScreen will warn on first run until the
  binary builds reputation. Signing needs a certificate. Updates are verified
  by SHA-512 against the release feed rather than by a signature, which
  protects against a corrupted download but not against a compromised GitHub
  account.
- **Accuracy depends on your microphone.** A far-field webcam mic works — that
  is what the demo was recorded with — but a close mic is better, as with any
  speech recognition.
- **Meeting speakers are told apart by voice, not by name.** Someone who only
  says a word or two in a whole call is folded into the closest voice. With
  laptop speakers rather than headphones, some of the call leaks into your
  mic; those lines are removed by sound level and listed at the end of the
  transcript so you can check them.
- **Thai is good, mixed is harder.** On our own test set, Thai alone comes out
  with about 6 % of characters wrong. Thai and English in one sentence is the
  hardest case: English words inside Thai speech sometimes come out spelled in
  Thai script.
- **Thai writes numbers as words** (หนึ่งพัน, not 1,000), and brand or place
  names may come out the way they sound. Word fixes cover the ones you use.

## Contributing

Issues and pull requests are welcome. `npm start` runs it from source;
`tools/` holds the scripts used to test the capture, paste, gesture and setup
paths without needing a human to speak into the microphone.

Bumping the pinned whisper.cpp release means editing `WHISPER_RELEASE` in
`src/main/setup.js` along with the byte counts and SHA-256 of each artifact —
`Get-FileHash -Algorithm SHA256` produces them, and
`node tools/test-setup.js --install` proves they are right against the real
endpoints.

One trap if you touch the indicator. **Never use `win.setPosition` on it, and
never size the window to something the renderer measured.** On a fractionally
scaled display — 150% is the common one — `getBounds` reports the *enclosing*
DIP rectangle, so a size read back is a pixel larger than the size that was
set. `setPosition` does that read-modify-write internally, so it inflates the
window on every call: measured, 300 calls took a 170×42 window to 469×343, and
a drag makes about 125 of those a second. Reposition with `setBounds` and state
the width and height explicitly, chosen from a constant. The indicator has two
sizes and the renderer selects between them **by name**, never by measurement,
for exactly this reason.

## Credits

Built on [whisper.cpp](https://github.com/ggml-org/whisper.cpp) by Georgi
Gerganov and contributors, and OpenAI's [Whisper](https://github.com/openai/whisper)
models, NVIDIA's [Parakeet](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2)
for English, and [Qwen3-ASR](https://huggingface.co/ggml-org/Qwen3-ASR-1.7B-GGUF)
through [llama.cpp](https://github.com/ggml-org/llama.cpp) for Thai. Started life while porting [finnvoor/yap](https://github.com/finnvoor/yap)
to Windows — hence the name.

Full attribution in [THIRD-PARTY.md](THIRD-PARTY.md).

## Licence

[MIT](LICENSE).
