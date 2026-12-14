'use strict';

// Stands in for src/preload/preload.js when tools/shoot-ui.js opens the main
// window: the same `window.yapanese` surface, answered from fixture data, so
// the renderer draws real screens without the app behind it. A method missing
// here is a method the renderer calls that this stub forgot; keep the two
// lists the same.

const { contextBridge, ipcRenderer } = require('electron');

const fx = JSON.parse(ipcRenderer.sendSync('stub:fixture'));
let settings = { ...fx.settings };
let entries = fx.entries.slice();
const ok = (v) => Promise.resolve(v);
const none = () => {};
const calls = [];

/** A second of 16-bit mono silence as WAV bytes. */
function silentWav(rate) {
  const bytes = new Uint8Array(44 + rate * 2);
  const v = new DataView(bytes.buffer);
  const tag = (at, s) => { for (let i = 0; i < 4; i++) v.setUint8(at + i, s.charCodeAt(i)); };
  tag(0, 'RIFF'); v.setUint32(4, 36 + rate * 2, true); tag(8, 'WAVE');
  tag(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  tag(36, 'data'); v.setUint32(40, rate * 2, true);
  return bytes;
}

contextBridge.exposeInMainWorld('__stub', { calls: () => calls.slice() });

contextBridge.exposeInMainWorld('yapanese', {
  getSettings: () => ok({ ...settings }),
  setSettings: (patch) => { settings = { ...settings, ...patch }; return ok({ ...settings }); },

  getHistory: () => ok(entries.slice()),
  deleteEntry: (id) => { entries = entries.filter((e) => e.id !== id); return ok(entries.slice()); },
  clearHistory: () => { entries = []; return ok([]); },
  copyText: () => ok(true),
  transcribeEntry: () => ok({ ok: false, error: 'stub', history: entries.slice() }),

  toggleRecording: () => ok(null),
  getState: () => ok('idle'),

  inspectSetup: () => ok(fx.setupState),
  runSetup: () => ok({ ok: true, state: fx.setupState }),
  cancelSetup: () => ok(null),

  getUpdate: () => ok({ state: 'idle' }),
  checkUpdate: () => ok({ state: 'idle' }),
  downloadUpdate: () => ok(null),
  installUpdate: () => ok(null),

  diagnostics: () => ok(fx.diagnostics),
  openDataDir: () => ok(null),

  hudForm: none, hudDragStart: none, hudDragEnd: none, hudInteractive: none, hudSettled: none, hudOpen: none,
  sendChunk: none, sendResult: none, sendError: none, sendLevel: none,
  meetingSegment: none, meetingStarted: none, meetingEnded: none, meetingError: none,

  toggleMeeting: () => ok(null),
  getMeeting: () => ok({ phase: 'idle', shortcut: 'Ctrl+Alt+M' }),
  meetingOpenFile: () => ok(null),
  meetingRename: () => ok(null),
  meetingPanelCompact: none,
  meetingPanelHide: none,

  getLanguage: () => ok({ ...fx.language }),
  setLanguage: () => ok({ ...fx.language }),
  toggleLanguage: () => ok({ ...fx.language }),
  cycleLanguage: () => ok({ ...fx.language }),

  getMeetingDays: () => ok(Object.keys(fx.meetingDays || {}).sort().reverse()),
  getMeetingDay: (date) => ok((fx.meetingDays || {})[date] || { date, meetings: [], dictations: [] }),
  // Meetings with kept audio get one segment per side every 30 s; the bytes
  // are a second of silence, so a probe that plays them makes no sound.
  getMeetingSegments: (file) => {
    calls.push(['segments', file]);
    const m = Object.values(fx.meetingDays || {}).flatMap((d) => d.meetings).find((x) => x.file === file);
    if (!m || !m.audio) return ok([]);
    const out = [];
    for (let t = 0; t < (m.durationMs || 0); t += 30000) {
      out.push({ side: 'Me', offsetMs: t, segFile: `${t}-Me.wav` }, { side: 'Them', offsetMs: t + 500, segFile: `${t}-Them.wav` });
    }
    return ok(out);
  },
  getMeetingSegment: (file, segFile) => { calls.push(['segment', file, segFile]); return ok(silentWav(16000)); },
  openMeeting: () => ok(null),

  on: () => () => {},
});
