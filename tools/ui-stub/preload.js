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
  getMeetingSegments: () => ok([]),
  getMeetingSegment: () => ok(null),
  openMeeting: () => ok(null),

  on: () => () => {},
});
