'use strict';

// The palette: search everything you said, from anywhere. Enter copies the
// selected line (or runs an action), Tab opens Settings, Escape closes.

const api = window.yapanese;
const q = document.getElementById('q');
const results = document.getElementById('results');

let corpus = { entries: [], meetings: [], meetingOn: false };
/** What the rows currently stand for, in order: actions first, then lines. */
let rows = [];
let selected = 0;

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** "17:48" today, "14 Dec" before that. Who spoke goes on its own line. */
function whenLabel(item) {
  if (!item.when) return '';
  const d = new Date(item.when);
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return sameDay(d, new Date()) ? time : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

function render() {
  const query = q.value;
  const acts = PaletteLogic.actions(query, { meetingOn: corpus.meetingOn });
  const found = PaletteLogic.search(corpus, query);
  // What you said comes first and is what Enter copies. Actions follow, and
  // are never chosen until you move to one: Enter must not start a meeting.
  rows = [...found.map((i) => ({ type: 'line', ...i })), ...acts.map((a) => ({ type: 'action', ...a }))];
  if (!movedTo) selected = rows.length && rows[0].type === 'line' ? 0 : -1;
  else if (selected >= rows.length) selected = rows.length - 1;

  let html = '';
  if (found.length) {
    html += `<div class="label">${query.trim() ? 'Said' : 'Recent'}</div>`;
    html += found.map((item, i) => {
      const title = item.kind === 'meeting' ? ` title="${esc(item.file)}"` : '';
      return `<div class="row" role="option" data-i="${i}" data-text="${esc(item.text)}"${title}>` +
        `<span class="when">${esc(whenLabel(item))}${item.speaker ? `<span class="who">${esc(item.speaker)}</span>` : ''}</span>` +
        `<span class="said">${PageLogic.renderWords(PaletteLogic.snippet(item.text, query), { query })}</span></div>`;
    }).join('');
  } else if (query.trim()) {
    html += `<div class="none">Nothing you said matches that.</div>`;
  }
  if (acts.length) {
    if (found.length) html += '<div class="label">Do</div>';
    html += acts.map((a, j) =>
      `<div class="row action" role="option" data-i="${found.length + j}"><span class="when"></span><span class="said">${esc(a.label)}</span></div>`).join('');
  }
  results.innerHTML = html;
  paintSelection();
}

function paintSelection() {
  for (const el of results.querySelectorAll('.row')) {
    const on = Number(el.dataset.i) === selected;
    el.setAttribute('aria-selected', String(on));
    if (on) el.scrollIntoView({ block: 'nearest' });
  }
}

function activate(i = selected) {
  const row = rows[i];
  if (!row) return;
  if (row.type === 'action') api.paletteAction(row.id);
  else api.paletteCopy(row.text);
}

/** Whether the user has moved the selection themselves since the last
 *  keystroke in the box; only then may it rest on an action. */
let movedTo = false;

q.addEventListener('input', () => { selected = 0; movedTo = false; render(); });

q.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (!rows.length) return;
    const from = selected < 0 ? (e.key === 'ArrowDown' ? -1 : 0) : selected;
    selected = (from + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
    movedTo = true;
    paintSelection();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    activate();
  } else if (e.key === 'Tab') {
    e.preventDefault();
    api.paletteAction('settings');
  } else if (e.key === 'Escape') {
    e.preventDefault();
    api.paletteHide();
  }
});

results.addEventListener('mousemove', (e) => {
  const row = e.target.closest('.row');
  if (row && Number(row.dataset.i) !== selected) { selected = Number(row.dataset.i); movedTo = true; paintSelection(); }
});
results.addEventListener('click', (e) => {
  const row = e.target.closest('.row');
  if (row) activate(Number(row.dataset.i));
});

/**
 * Fresh data each time it opens: dictations and meetings change between.
 * The box is cleared before the wait, never after, so anything typed while
 * the list loads is kept.
 */
async function refresh() {
  q.value = '';
  selected = 0;
  movedTo = false;
  render();
  q.focus();
  try { corpus = await api.getPaletteCorpus(); } catch { /* keep what we had */ }
  render();
}

api.on('palette:show', refresh);
refresh();
