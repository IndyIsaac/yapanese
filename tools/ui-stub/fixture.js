'use strict';

// Canned data for tools/shoot-ui.js: what the main window shows when nothing
// is real. Neutral sample text only; never a user's own dictations.

const DAY = 24 * 60 * 60 * 1000;

/** An ISO time today (or `daysAgo` days back) at hh:mm local time. */
function at(hh, mm, daysAgo = 0) {
  const d = new Date();
  d.setHours(hh, mm, 0, 0);
  return new Date(d.getTime() - daysAgo * DAY).toISOString();
}

const LONG = Array.from({ length: 42 }, (_, i) => [
  'Notes from the walk: ship the Thai offer first, then the island, then meetings.',
  'The pill cannot show words while you talk, because the engines only write after you let go.',
  'Meetings need kept audio, which is off by default, so old meetings show flat bars.',
][i % 3]).join(' ');

const entries = [
  { id: 'e1', startedAt: at(21, 42), durationMs: 6200, delivered: 'pasted',
    text: 'Can you push the rehearsal to Thursday? ถ้าไม่สะดวกก็ไม่เป็นไรนะ just let me know by tonight.' },
  { id: 'e2', startedAt: at(19, 5), durationMs: 5100, delivered: 'pasted',
    text: 'Met them at the café near ทองหล่อ, honestly I felt a bit เกรงใจ asking twice.', fixed: ['ทองหล่อ'] },
  { id: 'e3', startedAt: at(16, 30), durationMs: 8800, delivered: 'copied',
    text: "Draft reply: thanks for the deck, the numbers on slide four don't match the appendix. Can we fix before Monday?" },
  { id: 'e4', startedAt: at(11, 12), durationMs: 151000, delivered: 'pasted', text: LONG },
  { id: 'e5', startedAt: at(9, 20), durationMs: 4000, state: 'unfinished', text: '' },
  { id: 'e6', startedAt: at(23, 59, 1), durationMs: 3000, delivered: 'pasted',
    text: 'Grocery: eggs, oat milk, ผักบุ้ง, dish soap.' },
  { id: 'e7', startedAt: at(11, 2, 3), durationMs: 4100, delivered: 'pasted',
    text: 'Send the deck ก่อนเที่ยงนะ แล้วเดี๋ยวคุยกัน' },
];

const settings = {
  combo: 'ctrl+win', speed: 'balanced', micDevice: null, vad: true, autoPaste: true,
  launchAtLogin: true, keepAudio: false, wordFixes: 'สังโสม = แสงโสม\nsarahh = Sarah',
  autoDownloadUpdates: true, showIndicator: true, hudPosition: null,
  languageMode: 'th-en', thaiOfferDismissed: false,
};

const setupState = {
  hook: true, // the shortcut is being listened for
  ready: true,
  recommended: 'cpu',
  engine: { installed: true, kind: 'cpu', release: 'b4938' },
  engines: [{ id: 'cpu', label: 'CPU', bytes: 40e6, note: 'Works on every PC.' }],
  models: [
    { id: 'parakeet', label: 'English engine', note: 'Parakeet, fast and accurate on this PC.', installed: true, bytes: 661e6, required: true },
    { id: 'titanet', label: 'Speaker voices', note: 'Tells people apart in meetings.', installed: true, bytes: 40e6, required: true },
    { id: 'qwen', label: 'Thai engine', note: 'English and Thai, alone or mixed.', installed: true, bytes: 2.5e9, required: false },
  ],
  binDir: 'C:\\Users\\you\\AppData\\Roaming\\Yapanese\\bin',
  modelsDir: 'C:\\Users\\you\\AppData\\Roaming\\Yapanese\\models',
};

const thaiUser = process.env.THAI_USER === '1';
const language = thaiUser
  ? { mode: 'th-en', installed: true, downloading: null, error: null }
  : { mode: 'en', installed: false, downloading: null, error: null };
if (!thaiUser) setupState.models = setupState.models.map((m) => (m.id === 'qwen' ? { ...m, installed: false } : m));

const diagnostics = {
  version: '0.5.0', electron: '33', dataDir: 'C:\\Users\\you\\AppData\\Roaming\\Yapanese',
  whisperCli: 'installed', ffmpeg: 'not needed', hotkeyRegistered: true, yap: 'ok',
};

// The Meetings view's sample days: today has two meetings (one with kept
// audio, one whose history entry is gone) and some dictations; yesterday has
// dictations only. Same shape main sends (src/main/meetings-data.js).
const { clips } = require('../../src/renderer/meetings-logic.js');
const ms = (iso) => new Date(iso).getTime();
const dateOf = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** Lines every `step` seconds from 0:00:04. */
function spaced(said, step) {
  return said.map(([speaker, text], i) => {
    const t = 4 + i * step;
    return { clock: `0:${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`, speaker, text };
  });
}

/** Loudness only where each side speaks, a little ripple so it reads as speech. */
function envelopes(meeting, durationMs) {
  const rate = 10;
  const n = Math.ceil((durationMs / 1000) * rate);
  const sides = { Me: new Array(n).fill(0.02), Them: new Array(n).fill(0.02) };
  for (const c of clips(meeting)) {
    const lane = sides[c.speaker === 'Me' ? 'Me' : 'Them'];
    const from = Math.floor(((c.startMs - meeting.startedAt) / 1000) * rate);
    const to = Math.ceil(((c.endMs - meeting.startedAt) / 1000) * rate);
    for (let i = from; i < Math.min(n, to); i++) lane[i] = Math.round((0.35 + 0.5 * Math.abs(Math.sin(i * 0.7) * Math.cos(i * 0.23))) * 100) / 100;
  }
  return { rate, startMs: 0, sides };
}

const today = dateOf(at(12, 0));
const yesterday = dateOf(at(12, 0, 1));

// Named the way the app names them: the file by date and time, the title too.
const sync = {
  file: `${today} 1000 Meeting.txt`, title: `Meeting ${today} 10:00`, startedAt: ms(at(10, 0)), durationMs: 4 * 60000 + 12000, mode: 'th-en',
  lines: spaced([
    ['Me', 'Morning, can everyone hear me okay?'],
    ['Speaker 2', 'Yes, loud and clear. ได้ยินชัดเลย'],
    ['Speaker 3', 'Same here. Shall we start with the release?'],
    ['Me', 'Sure. The island and the palette went out on Friday.'],
    ['Speaker 2', 'Any reports from people on Windows 10?'],
    ['Me', 'One, about the taskbar thumbnail, and that is fixed now.'],
    ['Speaker 3', 'Good. What is next after that?'],
    ['Me', 'The Meetings view, so you can see who said what across the day.'],
    ['Speaker 2', 'ดีมากเลย will it play the audio back too?'],
    ['Me', 'Only if you turned on Keep recordings, otherwise just the text.'],
    ['Speaker 3', 'Makes sense. Let us review it on Thursday.'],
    ['Me', 'Thursday works. I will send the notes ก่อนเที่ยงนะ'],
    ['Speaker 2', 'Before that, can we look at the timeline for a minute?'],
    ['Me', 'Sure, what is wrong with it?'],
    ['Speaker 2', 'A whole day in one row is hard to read. มันเล็กไปหน่อย'],
    ['Speaker 3', 'Could we zoom into one meeting instead?'],
    ['Me', 'Yes. The day stays on top, and the meeting you open gets its own tracks.'],
    ['Speaker 3', 'And clicking a clip takes you to that line?'],
    ['Me', 'Right, and play starts from there.'],
    ['Speaker 2', 'โอเค that sounds good to me.'],
    ['Speaker 3', 'Same. Anything else for today?'],
    ['Me', 'No, that is everything. Thanks both.'],
    ['Speaker 2', 'Thanks, see you Thursday.'],
    ['Speaker 3', 'ขอบคุณครับ bye'],
  ], 10),
};
sync.audio = envelopes(sync, sync.durationMs);

const supplier = {
  file: `${today} 1430 Meeting.txt`, title: `Meeting ${today} 14:30`, startedAt: ms(at(14, 30)), durationMs: null, mode: null, audio: null,
  lines: spaced([
    ['Speaker 2', 'Hi, thanks for making the time today.'],
    ['Me', 'No problem. Did the samples arrive?'],
    ['Speaker 4', 'They did, two boxes, one was a bit damaged.'],
    ['Me', 'Sorry about that. ส่งรูปมาให้ดูหน่อยได้ไหม'],
    ['Speaker 4', 'Sure, I will send photos this afternoon.'],
    ['Speaker 2', 'And the invoice, can we move it to next month?'],
    ['Me', 'That should be fine, I will confirm by Friday.'],
  ], 9),
};

const meetingDays = {
  [today]: {
    date: today,
    meetings: [sync, supplier],
    dictations: [
      { id: 'd1', startedAt: ms(at(9, 20)), durationMs: 4000 },
      { id: 'd2', startedAt: ms(at(11, 12)), durationMs: 151000 },
      { id: 'd3', startedAt: ms(at(16, 30)), durationMs: 8800 },
    ],
  },
  [yesterday]: {
    date: yesterday, meetings: [],
    dictations: [{ id: 'd4', startedAt: ms(at(11, 2, 1)), durationMs: 4100 }],
  },
};

module.exports = { entries, settings, setupState, language, diagnostics, meetingDays };
