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

module.exports = { entries, settings, setupState, language, diagnostics };
