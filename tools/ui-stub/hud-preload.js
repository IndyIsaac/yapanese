'use strict';

// Stands in for src/preload/preload.js in the HUD window, for
// tools/check-ui.js and tools/shoot-island.js. Records the forms the island
// asks for, and lets the tool push events with window.__stub.emit().
const { contextBridge } = require('electron');

const handlers = {};
const forms = [];
let mode = process.env.ISLAND_MODE || 'th-en';

contextBridge.exposeInMainWorld('yapanese', {
  on: (channel, fn) => { (handlers[channel] ||= []).push(fn); return () => {}; },
  hudForm: (f) => forms.push(f),
  hudDragStart() {}, hudDragEnd() {}, hudInteractive() {}, hudSettled() {}, hudOpen() {},
  sendChunk() {}, sendResult() {}, sendError() {}, sendLevel() {},
  getLanguage: async () => ({ mode, installed: true, downloading: null }),
  cycleLanguage: async () => ({ mode, installed: true, downloading: null }),
});

contextBridge.exposeInMainWorld('__stub', {
  emit: (channel, payload) => { for (const fn of handlers[channel] || []) fn(payload); },
  forms: () => forms.slice(),
});
