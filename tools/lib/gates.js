'use strict';

/**
 * The language-mode acceptance gates (spec: language modes).
 *   English mode: WER <= 2.0% clean, <= 2.5% call and noisy, 0 invented words.
 *   Thai mode:    Thai CER <= 8% (th set), English WER <= 2.5% (en set).
 * A measurement that is missing fails: a gate that was not run is not a pass.
 */

const EN_CLEAN_MAX = 0.020;
const EN_NOISY_MAX = 0.025;
const TH_CER_MAX = 0.08;
const TH_EN_MAX = 0.025;

const pct = (x) => `${(x * 100).toFixed(2)}%`;

function rateGate(name, value, max) {
  const have = typeof value === 'number' && Number.isFinite(value);
  return { name, threshold: `<= ${pct(max)}`, measured: have ? pct(value) : 'not run', pass: have && value <= max };
}

function englishGates({ clean, call, noisy, invented } = {}) {
  return [
    rateGate('EN WER clean', clean && clean.wer, EN_CLEAN_MAX),
    rateGate('EN WER call', call && call.wer, EN_NOISY_MAX),
    rateGate('EN WER noisy', noisy && noisy.wer, EN_NOISY_MAX),
    { name: 'EN invented words', threshold: '== 0', measured: Number.isFinite(invented) ? String(invented) : 'not run', pass: invented === 0 },
  ];
}

function thaiGates({ th, en } = {}) {
  return [
    rateGate('TH CER (th set)', th && th.rate, TH_CER_MAX),
    rateGate('EN WER in th-en (en set)', en && en.rate, TH_EN_MAX),
  ];
}

const allPass = (gates) => gates.every((g) => g.pass);

/** Print one PASS/FAIL line per gate; returns whether all passed. */
function printGates(title, gates) {
  console.log(`\nGATES ${title}`);
  for (const g of gates) console.log(`  ${g.pass ? 'PASS' : 'FAIL'}  ${g.name.padEnd(26)} ${g.measured.padStart(9)}  (${g.threshold})`);
  return allPass(gates);
}

module.exports = { englishGates, thaiGates, allPass, printGates };
