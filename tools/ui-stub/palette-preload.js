'use strict';

// Stands in for src/preload/preload.js in the palette window, for
// tools/check-ui.js and tools/shoot-palette.js. Serves a sample corpus and
// records what the palette asks the main process to do.
const { contextBridge } = require('electron');

const day = (d, hh, mm) => { const t = new Date(); t.setDate(t.getDate() - d); t.setHours(hh, mm, 0, 0); return t.toISOString(); };
const pad = (n) => String(n).padStart(2, '0');
const y = new Date(); y.setDate(y.getDate() - 1);
const meetingFile = `${y.getFullYear()}-${pad(y.getMonth() + 1)}-${pad(y.getDate())} 1030 Meeting.txt`;

const CORPUS = {
  entries: [
    { id: 'r1', startedAt: day(0, 17, 48), text: 'ช่วย review PR ให้หน่อยครับ เดี๋ยวบ่ายนี้จะ deploy ขึ้น production' },
    { id: 'r2', startedAt: day(0, 15, 10), text: 'Can you push the rehearsal to Thursday? ถ้าไม่สะดวกก็ไม่เป็นไรนะ just let me know by tonight.' },
    { id: 'r5', startedAt: day(0, 9, 40), text: "Draft reply: thanks for the deck, the numbers on slide four don't match the appendix." },
    { id: 'e7', startedAt: day(3, 11, 2), text: 'Send the deck ก่อนเที่ยงนะ แล้วเดี๋ยวคุยกัน' },
  ],
  meetings: [{ file: meetingFile, lines: [
    { kind: 'meeting', file: meetingFile, clock: '0:04:12', speaker: 'Speaker 2', text: 'Can we see the deck before the client call?' },
    { kind: 'meeting', file: meetingFile, clock: '0:04:20', speaker: 'Me', text: 'Yes, I will send the deck tonight.' },
  ] }],
  meetingOn: false,
};
const EMPTY = { entries: [], meetings: [], meetingOn: false };

const handlers = {};
const calls = [];
contextBridge.exposeInMainWorld('yapanese', {
  on: (channel, fn) => { (handlers[channel] ||= []).push(fn); return () => {}; },
  getPaletteCorpus: async () => {
    await new Promise((r) => setTimeout(r, Number(process.env.PALETTE_DELAY || 0)));
    return process.env.PALETTE_EMPTY === '1' ? EMPTY : CORPUS;
  },
  paletteCopy: async (text) => { calls.push(['copy', text]); return true; },
  paletteAction: async (id) => { calls.push(['action', id]); return true; },
  paletteHide: async () => { calls.push(['hide']); return true; },
});
contextBridge.exposeInMainWorld('__stub', {
  emit: (channel, payload) => { for (const fn of handlers[channel] || []) fn(payload); },
  calls: () => calls.slice(),
});
