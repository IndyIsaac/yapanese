'use strict';

// The README screenshots: the normal fixture with a day of ordinary mixed
// Thai and English dictations instead of the long test row. Sample text only.
//   THAI_USER=1 npx electron tools/shoot-ui.js --fixture tools/ui-stub/readme-fixture.js

const base = require('./fixture');

function at(hh, mm) {
  const d = new Date();
  d.setHours(hh, mm, 0, 0);
  return d.toISOString();
}

const today = [
  { id: 'r1', startedAt: at(17, 48), durationMs: 5600, delivered: 'pasted',
    text: 'ช่วย review PR ให้หน่อยครับ เดี๋ยวบ่ายนี้จะ deploy ขึ้น production' },
  { id: 'r2', startedAt: at(15, 10), durationMs: 6200, delivered: 'pasted',
    text: 'Can you push the rehearsal to Thursday? ถ้าไม่สะดวกก็ไม่เป็นไรนะ just let me know by tonight.' },
  { id: 'r3', startedAt: at(13, 25), durationMs: 5100, delivered: 'pasted',
    text: 'Met them at the café near ทองหล่อ, honestly I felt a bit เกรงใจ asking twice.', fixed: ['ทองหล่อ'] },
  { id: 'r4', startedAt: at(11, 2), durationMs: 4300, delivered: 'pasted',
    text: 'พรุ่งนี้ประชุมสิบโมงนะ อย่าลืมเอา laptop มาด้วย' },
  { id: 'r5', startedAt: at(9, 40), durationMs: 8800, delivered: 'copied',
    text: "Draft reply: thanks for the deck, the numbers on slide four don't match the appendix. Can we fix before Monday?" },
];

const older = base.entries.filter((e) => e.id === 'e6' || e.id === 'e7');

module.exports = { ...base, entries: [...today, ...older] };
