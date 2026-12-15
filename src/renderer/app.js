'use strict';

const api = window.yapanese;

const el = (id) => document.getElementById(id);
const entriesEl = el('entries');
const searchEl = el('search');
const statusEl = el('status');
const statusText = el('status-text');
const recordBtn = el('record-btn');
const recordLabel = el('record-label');

let entries = [];
let settings = {};
let query = '';

// ------------------------------------------------------------------ utils

const ICONS = {
  copy: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
  trash: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6 7l1 13h10l1-13"/></svg>',
  check: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 12.5l5 5 10-11"/></svg>',
  warn:  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 8.5v5"/><circle cx="12" cy="16.8" r=".9" fill="currentColor" stroke="none"/><path d="M10.3 3.9L2.6 17.2A1.9 1.9 0 0 0 4.3 20h15.4a1.9 1.9 0 0 0 1.7-2.8L13.7 3.9a1.9 1.9 0 0 0-3.4 0z"/></svg>',
};

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function formatDuration(ms) {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

function toast(kind, message) {
  const node = document.createElement('div');
  node.className = 'toast';
  node.dataset.kind = kind;
  node.innerHTML = `${kind === 'good' ? ICONS.check : ICONS.warn}<div>${escapeHtml(message)}</div>`;
  el('toasts').appendChild(node);
  setTimeout(() => {
    node.style.transition = 'opacity 200ms, transform 200ms';
    node.style.opacity = '0';
    node.style.transform = 'translateY(6px)';
    setTimeout(() => node.remove(), 220);
  }, kind === 'error' ? 6000 : 3600);
}

// ---------------------------------------------------------------- history
//
// Two pages over the same entries. Today is the day set like a printed page,
// with a side column of counts; All is every day, newest first, with search.
// Rows are the same markup on both, so one click handler serves both.

const { renderWords, groupByDay, dayKey, dayHeadline, wordStats, isNewDay, statusLight } = window.PageLogic;
const todayRowsEl = el('today-rows');
const expanded = new Set();   // long rows the user opened with "Show all"
let lastTodayKey = null;      // the day Today was last drawn for

const clock = (iso) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

function holdKeysHtml() {
  const name = COMBO_NAMES[settings.combo] || 'Ctrl + Win';
  return name.split(' + ').map((k) => `<kbd>${escapeHtml(k)}</kbd>`).join(' ');
}

function rowHtml(e, q) {
  // An entry that holds audio but no text yet: a recording interrupted by a
  // crash, or one whose transcription failed. It sits in the list like
  // anything else so nothing that was said is invisible.
  const pending = e.state === 'unfinished';
  const lost = e.state === 'lost';
  const delivered = e.delivered === 'pasted' ? 'Pasted' : e.delivered === 'copied' ? 'Copied' : 'Saved';
  const body = pending
    ? '<span class="pending-note">Interrupted before it was transcribed. The audio is safe.</span>'
    : lost ? '<span class="pending-note">The audio for this recording is no longer on disk.</span>'
    : renderWords(e.text || '', { query: q, fixed: e.fixed });
  const open = expanded.has(e.id);
  return `
    <article class="entry${pending || lost ? ' entry-pending' : ''}" data-id="${e.id}" ${pending || lost ? '' : 'tabindex="0"'}>
      <time class="t" title="${formatDuration(e.durationMs || 0)} · ${delivered}">${clock(e.startedAt)}</time>
      <div class="x-wrap">
        <div class="x${open ? '' : ' clamp'}">${body}</div>
        <button class="more" data-act="expand" hidden>${open ? 'Show less' : 'Show all'}</button>
      </div>
      <div class="entry-actions">
        ${pending ? '<button class="btn btn-small" data-act="transcribe">Transcribe</button>'
          : lost ? '' : `<button class="btn btn-ghost" data-act="copy" title="Copy">${ICONS.copy}</button>`}
        <button class="btn btn-ghost btn-danger" data-act="delete" title="Delete">${ICONS.trash}</button>
      </div>
    </article>`;
}

/** "Show all" only where the clamp actually cut something off. */
function markClamped(root) {
  for (const x of root.querySelectorAll('.x')) {
    const more = x.parentElement.querySelector('.more');
    const open = !x.classList.contains('clamp');
    more.hidden = !(open || x.scrollHeight > x.clientHeight + 2);
  }
}

function emptyHtml() {
  return `<div class="empty">
    ${isReady
      ? `<h3>Say something</h3>
         <p>Hold ${holdKeysHtml()} anywhere in Windows and talk. What you say lands here, and in whatever app you were using.</p>`
      : `<h3>Setup is not finished</h3>
         <p>Yapanese cannot transcribe yet. The speech engine still needs to be installed; it takes a few minutes.</p>
         <button class="btn btn-primary" data-goto="setup">Finish setup</button>`}
  </div>`;
}

function renderToday() {
  const now = new Date();
  const key = dayKey(now.toISOString());
  lastTodayKey = key;
  const todays = entries.filter((e) => dayKey(e.startedAt) === key)
    .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));

  const head = dayHeadline(now);
  el('today-day').textContent = `${head.day},`;
  el('today-date').textContent = head.date;
  const n = todays.length;
  el('today-sub').textContent = `${n} dictation${n === 1 ? '' : 's'} · all of it stayed on this PC`;

  todayRowsEl.innerHTML = entries.length === 0 ? emptyHtml()
    : n === 0 ? `<div class="quiet"><h3>Nothing yet today</h3><p>Hold ${holdKeysHtml()} anywhere to speak.</p></div>`
    : todays.map((e) => rowHtml(e, '')).join('');
  markClamped(todayRowsEl);

  const stats = wordStats(todays);
  el('words-today').textContent = stats.words.toLocaleString('en-US');
  const th = Math.round(stats.thaiShare * 100);
  const [en, thai] = el('split-bar').children;
  en.style.width = `${stats.words ? 100 - th : 0}%`;
  thai.style.width = `${stats.words ? th : 0}%`;
  el('split-text').innerHTML = !stats.words ? 'No words yet'
    : th === 0 ? '100% English'
    : `${100 - th}% English · <span class="th">${th}% ไทย</span>`;
  el('hold-note').innerHTML = `Hold ${holdKeysHtml()}<br>anywhere to speak.<br>Double tap to lock it on.`;
  el('fix-note').hidden = !todays.some((e) => e.fixed && e.fixed.length);
}

function renderAll() {
  const q = query.trim();
  const ql = q.toLowerCase();
  const list = ql ? entries.filter((e) => (e.text || '').toLowerCase().includes(ql)) : entries;

  el('entry-count').textContent =
    entries.length === 0 ? '' : ql ? `${list.length} of ${entries.length}` : `${entries.length}`;

  if (list.length === 0) {
    entriesEl.innerHTML = entries.length === 0 ? emptyHtml()
      : `<div class="quiet"><h3>No matches</h3><p>Nothing you said contains &ldquo;${escapeHtml(q)}&rdquo;.</p></div>`;
    return;
  }
  entriesEl.innerHTML = groupByDay(list, new Date()).map((day) => `
    <h2 class="day">${escapeHtml(day.label)}<span>${day.entries.length}</span></h2>
    ${day.entries.map((e) => rowHtml(e, q)).join('')}`).join('');
  markClamped(entriesEl);
}

function renderHistory() {
  renderToday();
  renderAll();
}

async function onRowsClick(ev) {
  const jump = ev.target.closest('button[data-goto]');
  if (jump) return showView(jump.dataset.goto);

  const row = ev.target.closest('.entry');
  if (!row) return;
  const entry = entries.find((e) => e.id === row.dataset.id);
  if (!entry) return;
  const btn = ev.target.closest('button[data-act]');

  // A click on the words copies them, unless the user was selecting text.
  if (!btn) {
    if (entry.text && !entry.state && !String(window.getSelection())) {
      await api.copyText(entry.text);
      toast('good', 'Copied to clipboard.');
    }
    return;
  }

  if (btn.dataset.act === 'expand') {
    if (expanded.has(entry.id)) expanded.delete(entry.id); else expanded.add(entry.id);
    renderHistory();
    return;
  }

  if (btn.dataset.act === 'copy') {
    await api.copyText(entry.text);
    toast('good', 'Copied to clipboard.');
    return;
  }

  if (btn.dataset.act === 'transcribe') {
    // Can take minutes on a long recording, so the button says so rather
    // than looking like nothing happened.
    btn.disabled = true;
    btn.textContent = 'Transcribing…';
    const res = await api.transcribeEntry(entry.id);
    if (res.history) entries = res.history;
    renderHistory();
    if (res.ok) toast('good', 'Transcribed and saved to your history.');
    else toast('error', res.error || 'Could not transcribe that recording.');
    return;
  }

  entries = await api.deleteEntry(entry.id);
  renderHistory();
}
entriesEl.addEventListener('click', onRowsClick);
todayRowsEl.addEventListener('click', onRowsClick);
// Enter on a focused row copies it, like a click.
for (const root of [entriesEl, todayRowsEl]) {
  root.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && ev.target.classList.contains('entry')) ev.target.click();
  });
}
// The date on Today moves at midnight; coming back to the window on a new day
// redraws it. Only then: a redraw on every focus costs a second on a long
// history and drops whatever text the user had selected.
window.addEventListener('focus', () => { if (isNewDay(lastTodayKey)) renderHistory(); });
// Rows are measured for "Show all" before the bundled fonts finish loading;
// measure again once they have.
document.fonts.ready.then(() => { markClamped(todayRowsEl); markClamped(entriesEl); });
window.addEventListener('resize', () => { markClamped(todayRowsEl); markClamped(entriesEl); });

searchEl.addEventListener('input', () => { query = searchEl.value; renderAll(); });

// --------------------------------------------------------------- settings

const audioInputs = async () => (await navigator.mediaDevices.enumerateDevices())
  .filter((d) => d.kind === 'audioinput' && d.deviceId !== 'communications');

/**
 * The input devices, with their labels.
 *
 * Labels are blank until the page has been granted microphone access, and a
 * silent getUserMedia grants it. That grant only has to happen once, so it is
 * worth checking first: this runs again every time a device is plugged in or
 * removed, and opening the microphone lights up the system's "in use"
 * indicator — and can itself nudge a Bluetooth headset into changing profile.
 */
async function listInputs() {
  const first = await audioInputs();
  if (first.length && first.every((d) => d.label)) return first;

  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  stream.getTracks().forEach((t) => t.stop());
  return audioInputs();
}

async function loadDevices() {
  const select = el('mic');
  let devices = [];
  try {
    devices = await listInputs();
  } catch {
    select.innerHTML = '<option>Microphone access blocked</option>';
    select.disabled = true;
    applyMic(false);
    return;
  }
  applyMic(devices.length > 0);

  select.disabled = false;
  const saved = settings.micDevice || '';
  // Only what the operating system currently offers can appear here. A
  // Bluetooth headset that is connected for audio *output* has no capture
  // endpoint until Windows brings up the hands-free profile, so it genuinely
  // is not in this list — that is the OS, not a filter of ours.
  const present = devices.some((d) => d.label === saved);

  // An explicit default beats an implicit one. Without this the first device
  // in the list looks chosen when nothing is, and picking "whatever Windows
  // is using" was impossible to express once you had chosen anything else.
  const options = ['<option value="">System default</option>'];
  for (const d of devices) {
    options.push(`<option value="${escapeHtml(d.label)}">${escapeHtml(d.label || 'Unnamed device')}</option>`);
  }
  // A saved device that has gone away stays in the list, selected. Dropping it
  // would silently re-point the setting at another microphone, and the user
  // would have no idea their choice had been thrown away when the headset
  // reconnected.
  if (saved && !present) {
    options.push(`<option value="${escapeHtml(saved)}">${escapeHtml(saved)} — not connected</option>`);
  }
  select.innerHTML = options.join('');
  select.value = saved;

  el('mic-missing').hidden = !saved || present;
  if (saved && !present) el('mic-missing-name').textContent = saved;
}

// Headsets connect and disconnect while this window is open, and the list was
// only ever built once at startup — so plugging in the thing you came here to
// select left you staring at a dropdown that did not contain it.
navigator.mediaDevices?.addEventListener('devicechange', () => { loadDevices(); });

const COMBO_NAMES = {
  'ctrl+win': 'Ctrl + Win',
  'alt+win': 'Alt + Win',
  'ctrl+shift': 'Ctrl + Shift',
  win: 'Win',
};

const PALETTE_COMBO_NAMES = {
  'Control+Alt+Space': 'Ctrl + Alt + Space',
  'Control+Shift+Space': 'Ctrl + Shift + Space',
  'Control+Alt+K': 'Ctrl + Alt + K',
};

/** Says so when another app holds the search shortcut the user picked. */
function renderPaletteCombo() {
  const wanted = settings.paletteShortcut || 'Control+Alt+Space';
  const active = settings.paletteShortcutActive;
  el('palette-combo').value = wanted;
  const note = el('palette-combo-note');
  // Undefined means main has not reported yet; only a real mismatch is news.
  note.hidden = active === undefined || active === wanted;
  note.textContent = active
    ? `Taken by another app, so ${PALETTE_COMBO_NAMES[active] || active} opens search instead.`
    : 'Taken by another app. Pick another, or use Search in the tray menu.';
}

function renderSettings() {
  el('speed').value = settings.speed || 'balanced';
  el('combo').value = settings.combo || 'ctrl+win';
  renderPaletteCombo();
  el('vad').checked = settings.vad !== false;
  el('autopaste').checked = !!settings.autoPaste;
  el('autostart').checked = !!settings.launchAtLogin;
  el('keep-audio').checked = !!settings.keepAudio;
  if (document.activeElement !== el('word-fixes')) el('word-fixes').value = settings.wordFixes || '';
  el('autoupdate').checked = !!settings.autoDownloadUpdates;
  el('indicator').checked = settings.showIndicator !== false;
  el('indicator-pos').textContent = settings.hudPosition
    ? `Moved to ${settings.hudPosition.x}, ${settings.hudPosition.y}.`
    : 'Bottom centre of the main display.';
  el('indicator-reset').disabled = !settings.hudPosition;

  const name = COMBO_NAMES[settings.combo] || 'Ctrl + Win';
  el('g-hold').textContent = `Hold ${name}`;
  el('g-double').textContent = `Double tap ${name}`;
  el('g-single').textContent = `Tap ${name}`;
}

async function renderDiagnostics() {
  const d = await api.diagnostics();
  el('datadir-path').textContent = d.dataDir;
  el('update-version').textContent = `Yapanese ${d.version}`;
  renderUpdateSetting(await api.getUpdate());
  el('diag').innerHTML = `
    <div><span>whisper-cli</span><code class="${d.whisperCli ? '' : 'missing'}">${d.whisperCli ? escapeHtml(d.whisperCli) : 'not installed — open Setup'}</code></div>
    <div><span>yap</span><code>${d.yap ? escapeHtml(d.yap) : 'not found — optional fallback'}</code></div>
    <div><span>ffmpeg</span><code>${d.ffmpeg ? escapeHtml(d.ffmpeg) : 'not found — optional'}</code></div>
    <div><span>Shortcut</span><code class="${d.hotkeyRegistered ? '' : 'missing'}">${d.hotkeyRegistered ? 'registered' : 'not registered — may be taken by another app'}</code></div>
    <div><span>Version</span><code>${escapeHtml(d.version)} · Electron ${escapeHtml(d.electron)}</code></div>
  `;
}

function renderLanguage(st) {
  langState = st;
  // The chips in the top bar and in Settings are the same control.
  for (const b of document.querySelectorAll('button[data-lang]')) {
    const lit = b.dataset.lang === 'en' ? st.mode !== 'th' : st.mode !== 'en';
    b.setAttribute('aria-pressed', String(lit));
  }
  const line = el('language-progress');
  const dl = st.downloading;
  const mb = (n) => `${Math.round(n / 1048576)} MB`;
  line.hidden = !(dl || (st.error && st.mode !== 'en'));
  line.textContent = dl
    ? `Downloading the Thai model: ${dl.total ? Math.floor((dl.received / dl.total) * 100) : 0}% (${mb(dl.received)} of ${mb(dl.total)}). The standard model is used until it finishes.`
    : st.error && st.mode !== 'en' ? `The Thai download did not finish (${st.error}). Click TH to try the download again.` : '';
  renderThaiOffer();
}
for (const b of document.querySelectorAll('button[data-lang]')) {
  b.addEventListener('click', async () => renderLanguage(await api.toggleLanguage(b.dataset.lang)));
}
api.on('language:state', renderLanguage);
api.getLanguage().then(renderLanguage);

// ------------------------------------------------------------- Thai offer
//
// Thai is a 2.5 GB download that most people would never find behind the EN
// chip. It is offered once, on Today and on Setup, to anyone who has not
// chosen yet; and any control that would start the download asks first.

let langState = null;
const gb = (bytes) => `${(bytes / 1e9).toFixed(1)} GB`;

function renderThaiOffer() {
  const today = el('thai-offer');
  const setup = el('setup-thai-offer');
  const st = langState;
  if (!st || !setupState) { today.innerHTML = ''; setup.innerHTML = ''; return; }
  if (st.downloading) {
    const line = el('language-progress').textContent;
    today.innerHTML = `<div class="offer offer-progress"><p>${escapeHtml(line)}</p></div>`;
    setup.innerHTML = '';
    return;
  }
  const show = window.PageLogic.shouldOfferThai({
    mode: st.mode, installed: st.installed, downloading: !!st.downloading,
    dismissed: !!settings.thaiOfferDismissed, englishReady: !!setupState.ready,
  });
  today.innerHTML = show ? `
    <div class="offer">
      <div>
        <b class="th offer-title" lang="th">พูดไทยด้วยไหม?</b>
        <p>Mix English and <span class="th" lang="th">ไทย</span> in one sentence, the way you actually talk. 2.5 GB, offline.</p>
      </div>
      <button class="btn btn-primary" data-offer="add">Add Thai</button>
      <button class="btn btn-ghost" data-offer="dismiss" aria-label="Not now" title="Not now">✕</button>
    </div>` : '';
  setup.innerHTML = show ? `
    <div class="offer offer-setup">
      <div>
        <b class="offer-title">Speak Thai too?</b>
        <p>Yapanese can write English and Thai in the same sentence. Adds a 2.5 GB download, runs offline like the rest.</p>
      </div>
      <button class="btn btn-primary" data-offer="add">Add Thai</button>
      <button class="btn" data-offer="dismiss">Not now</button>
    </div>` : '';
}

async function onOfferClick(ev) {
  const btn = ev.target.closest('button[data-offer]');
  if (!btn) return;
  if (btn.dataset.offer === 'add') {
    // The button is the confirmation, so it does not ask again.
    renderLanguage(await api.setLanguage('th-en', { confirmed: true }));
  } else {
    settings = await api.setSettings({ thaiOfferDismissed: true });
    renderThaiOffer();
  }
}
el('thai-offer').addEventListener('click', onOfferClick);
el('setup-thai-offer').addEventListener('click', onOfferClick);

let confirmMode = null;
let confirmReturn = null;

function closeThaiConfirm() {
  el('thai-confirm').hidden = true;
  confirmMode = null;
  confirmReturn?.focus?.();
  confirmReturn = null;
}

/** The question asked before the first Thai download (see askThai in main.js). */
function showThaiConfirm({ mode, bytes }) {
  confirmMode = mode;
  confirmReturn = document.activeElement;
  el('thai-confirm-text').textContent =
    `This needs the Thai engine (${bytes > 0 ? gb(bytes) : '2.5 GB'}). Download now?`;
  el('thai-confirm').hidden = false;
  el('thai-confirm-go').focus();
}
el('thai-confirm-go').addEventListener('click', async () => {
  const mode = confirmMode;
  closeThaiConfirm();
  if (mode) renderLanguage(await api.setLanguage(mode, { confirmed: true }));
});
el('thai-confirm-stay').addEventListener('click', closeThaiConfirm);
el('thai-confirm').addEventListener('click', (ev) => { if (ev.target === el('thai-confirm')) closeThaiConfirm(); });
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && !el('thai-confirm').hidden) closeThaiConfirm();
});
api.on('language:confirm', showThaiConfirm);
el('open-setup').addEventListener('click', () => showView('setup'));

el('speed').addEventListener('change', async (e) => {
  settings = await api.setSettings({ speed: e.target.value });
});
el('palette-combo').addEventListener('change', async (e) => {
  settings = await api.setSettings({ paletteShortcut: e.target.value });
  renderPaletteCombo();
});
el('combo').addEventListener('change', async (e) => {
  settings = await api.setSettings({ combo: e.target.value });
  renderSettings();
});
el('mic').addEventListener('change', async (e) => {
  // '' is the "System default" option; store it as null, which is what the
  // settings default already means, rather than inventing a second empty value.
  settings = await api.setSettings({ micDevice: e.target.value || null });
  await loadDevices();
});
el('vad').addEventListener('change', async (e) => {
  settings = await api.setSettings({ vad: e.target.checked });
});
el('autopaste').addEventListener('change', async (e) => {
  settings = await api.setSettings({ autoPaste: e.target.checked });
});
el('autostart').addEventListener('change', async (e) => {
  settings = await api.setSettings({ launchAtLogin: e.target.checked });
});
el('keep-audio').addEventListener('change', async (e) => {
  settings = await api.setSettings({ keepAudio: e.target.checked });
});
// Saved as typed (after a short pause) and when the box loses focus, so a fix
// applies to the very next dictation without a Save button.
let wordFixesTimer = null;
const saveWordFixes = async () => {
  clearTimeout(wordFixesTimer);
  settings = await api.setSettings({ wordFixes: el('word-fixes').value });
};
el('word-fixes').addEventListener('input', () => {
  clearTimeout(wordFixesTimer);
  wordFixesTimer = setTimeout(saveWordFixes, 600);
});
el('word-fixes').addEventListener('blur', saveWordFixes);
el('autoupdate').addEventListener('change', async (e) => {
  settings = await api.setSettings({ autoDownloadUpdates: e.target.checked });
});
el('indicator').addEventListener('change', async (e) => {
  settings = await api.setSettings({ showIndicator: e.target.checked });
});
el('indicator-reset').addEventListener('click', async () => {
  settings = await api.setSettings({ hudPosition: null });
  renderSettings();
  toast('good', 'Indicator moved back to the bottom of the screen.');
});
el('open-data').addEventListener('click', () => api.openDataDir());
el('clear-history').addEventListener('click', async () => {
  entries = await api.clearHistory();
  renderHistory();
  toast('good', 'History cleared.');
});

// ---------------------------------------------------------------- updates

/**
 * One bar, one button.
 *
 * Most people running this will never look at a changelog or a releases page.
 * The whole interaction is: something is available, press this. It downloads,
 * restarts and comes back. One fetched in the background restarts after half a
 * minute of not being used, or straight away from "Restart now". Dismissing it hides the bar for this session only — the
 * next launch offers it again, because an update that fixes the bug you are
 * about to hit should keep asking.
 */
let updateDismissed = false;

function renderUpdate(status) {
  const bar = el('update-bar');
  const action = el('update-action');
  const progress = el('update-progress');

  const showFor = ['available', 'downloading', 'ready'];
  if (updateDismissed || !showFor.includes(status.state)) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  bar.dataset.state = status.state;
  progress.hidden = status.state !== 'downloading';
  el('update-dismiss').hidden = !!status.soon;

  if (status.state === 'available') {
    el('update-title').textContent = `Version ${status.version} is available`;
    el('update-note').textContent = status.notes || 'Improvements and fixes.';
    action.textContent = 'Update';
    action.disabled = false;
  } else if (status.state === 'downloading') {
    el('update-title').textContent = `Downloading version ${status.version}`;
    el('update-note').textContent = 'You can keep using Yapanese while this finishes.';
    el('update-fill').style.width = `${status.percent || 0}%`;
    action.textContent = `${status.percent || 0}%`;
    action.disabled = true;
  } else if (status.soon) {
    el('update-title').textContent = `Updating to version ${status.version}`;
    el('update-note').textContent = 'Yapanese closes for a few seconds and comes back by itself.';
    action.textContent = 'Restarting…';
    action.disabled = true;
  } else {
    el('update-title').textContent = `Version ${status.version} is ready`;
    el('update-note').textContent = 'Installs by itself once Yapanese has been idle for half a minute, or restart now.';
    action.textContent = 'Restart now';
    action.disabled = false;
  }
}

el('update-action').addEventListener('click', async () => {
  const status = await api.getUpdate();
  if (status.state === 'ready') return void api.installUpdate();
  if (status.state === 'available') {
    const res = await api.downloadUpdate();
    if (!res.ok) toast('error', res.error || 'The update could not be downloaded.');
  }
});

el('update-dismiss').addEventListener('click', () => {
  updateDismissed = true;
  el('update-bar').hidden = true;
});

/** The Settings row, which says the same thing in the place people go
 *  looking for it when they have not seen the bar. */
function renderUpdateSetting(status) {
  const note = el('update-state');
  const button = el('update-check');
  if (!note) return;

  // Kept to a few words. This row exists to answer "am I current?" — the bar
  // at the top of the window is where an actual update gets explained.
  note.textContent =
    status.state === 'checking' ? 'Checking…'
    : status.state === 'available' ? `${status.version} available.`
    : status.state === 'downloading' ? `Downloading ${status.version} — ${status.percent || 0}%`
    : status.soon ? `Restarting into ${status.version}…`
    : status.state === 'ready' ? `${status.version} ready — installs when idle.`
    : status.state === 'error' ? 'Could not reach GitHub.'
    : status.unsupported ? 'Installed copies only.'
    : status.state === 'none' ? 'Up to date.'
    : 'Checked automatically.';

  // Nothing to ask GitHub while one is already fetched and waiting to install.
  button.disabled = ['checking', 'downloading', 'ready'].includes(status.state);
}

el('update-check').addEventListener('click', async () => {
  el('update-check').disabled = true;
  // A dismissal was about the last thing offered, not about a check the user
  // has just explicitly asked for.
  updateDismissed = false;
  const status = await api.checkUpdate();
  renderUpdate(status);
  renderUpdateSetting(status);
});

api.on('update:status', (status) => {
  renderUpdate(status);
  renderUpdateSetting(status);
});

// ------------------------------------------------------------------ setup

let setupState = null;
let chosenEngine = null;
const extras = new Set();
let installing = false;

function formatBytes(n) {
  if (!n) return '';
  if (n >= 1073741824) return `${(n / 1073741824).toFixed(2)} GB`;
  // Rounding to whole megabytes turns the 865 KB voice model into "1 MB",
  // which reads like a rounding error rather than a size.
  if (n < 1048576) return `${Math.round(n / 1024)} KB`;
  return `${Math.round(n / 1048576)} MB`;
}

const MARKS = {
  done: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 12.5l5 5 10-11"/></svg>',
  pending: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="7.5" stroke-dasharray="3 3"/></svg>',
  working: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 4.5a7.5 7.5 0 1 1-5.3 2.2"/></svg>',
  failed: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="7.5"/><path d="M12 8.5v4.5"/><circle cx="12" cy="16" r=".8" fill="currentColor" stroke="none"/></svg>',
};

/** The rows the install will actually work through, in the order it does. */
function setupRows() {
  if (!setupState) return [];
  const rows = [];
  const engine = setupState.engine;

  if (engine.installed) {
    rows.push({
      id: 'engine',
      name: 'whisper.cpp',
      note: engine.kind === 'external'
        ? `Found at ${engine.path}`
        : `${engine.kind === 'cuda' ? 'NVIDIA GPU' : 'CPU'} build${engine.release ? `, release ${engine.release}` : ''}`,
      installed: true,
      bytes: 0,
    });
  } else {
    const pick = setupState.engines.find((e) => e.id === chosenEngine);
    rows.push({
      id: 'engine',
      name: `whisper.cpp — ${pick ? pick.label : 'engine'} build`,
      note: 'The transcription program itself, plus the libraries it needs to run.',
      installed: false,
      bytes: pick ? pick.bytes : 0,
    });
  }

  for (const m of setupState.models) {
    if (!m.required) continue;
    rows.push({ id: m.id, name: m.label, note: m.note, installed: m.installed, bytes: m.bytes });
  }
  return rows;
}

function componentHtml(row, { optional = false } = {}) {
  const status = row.installed ? 'done' : 'pending';
  const wanted = optional ? extras.has(row.id) : true;
  const size = row.installed ? 'Installed' : formatBytes(row.bytes);

  const name = optional
    ? `<label class="c-head"><input type="checkbox" data-extra="${row.id}" ${extras.has(row.id) ? 'checked' : ''} ${row.installed ? 'disabled' : ''}><span class="c-name">${escapeHtml(row.name)}</span></label>`
    : `<div class="c-name">${escapeHtml(row.name)}</div>`;

  return `
    <div class="component" data-id="${row.id}" data-status="${status}" data-wanted="${wanted}">
      <span class="mark">${MARKS[status]}</span>
      <div>
        ${name}
        <div class="c-note">${escapeHtml(row.note || '')}</div>
      </div>
      <span class="c-size">${escapeHtml(size)}</span>
    </div>`;
}

function pendingBytes() {
  let total = setupRows().filter((r) => !r.installed).reduce((n, r) => n + r.bytes, 0);
  for (const m of setupState.models) {
    if (!m.required && extras.has(m.id) && !m.installed) total += m.bytes;
  }
  return total;
}

function renderSetup() {
  if (!setupState) return;

  el('setup-dot').hidden = setupState.ready;
  el('setup-state-label').textContent = setupState.ready ? 'Ready' : 'Incomplete';
  el('setup-bindir').textContent = setupState.binDir;
  el('setup-modeldir').textContent = setupState.modelsDir;

  const lede = el('setup-lede');
  if (setupState.ready) {
    lede.innerHTML = `
      <h3>Everything is installed</h3>
      <p>Yapanese can transcribe. Nothing here needs the network again — the models
         are on this machine and stay there.</p>`;
  }

  // The choice only exists while there is a choice to make. Once a build is
  // installed, offering it again as a radio implies switching is a normal
  // thing to do, which for a gigabyte of CUDA libraries it is not.
  const engineGroup = el('setup-engine-group');
  engineGroup.hidden = setupState.engine.installed;
  if (!setupState.engine.installed) {
    el('setup-engines').innerHTML = setupState.engines.map((e) => `
      <div class="choice" data-engine="${e.id}" data-selected="${chosenEngine === e.id}">
        <span class="radio"></span>
        <div class="choice-text">
          <div class="choice-title">
            ${escapeHtml(e.label)}
            ${e.id === setupState.recommended ? '<span class="pill">Recommended</span>' : ''}
            <span class="choice-size">${formatBytes(e.bytes)} download</span>
          </div>
          <div class="choice-note">${escapeHtml(e.note)}</div>
        </div>
      </div>`).join('');
  }

  el('setup-components').innerHTML = setupRows().map((r) => componentHtml(r)).join('');

  const optional = setupState.models.filter((m) => !m.required);
  el('setup-extras-group').hidden = optional.length === 0;
  el('setup-extras').innerHTML = optional.map((m) => componentHtml({
    id: m.id, name: m.label, note: m.note, installed: m.installed, bytes: m.bytes,
  }, { optional: true })).join('');

  const outstanding = pendingBytes();
  const run = el('setup-run');
  run.hidden = installing;
  run.disabled = outstanding === 0;
  run.textContent = outstanding === 0 ? 'Nothing to download' : 'Download and set up';
  el('setup-cancel').hidden = !installing;
  el('setup-total').textContent = installing
    ? ''
    : outstanding > 0 ? `${formatBytes(outstanding)} to download` : '';
}

/**
 * Update one row in place.
 *
 * Rebuilding the list on every chunk of a 640 MB download would reset the
 * checkboxes and thrash the DOM a few thousand times, so progress writes to
 * the nodes that are already there.
 */
function applySetupProgress(p) {
  const node = document.querySelector(`.component[data-id="${p.id}"]`);
  if (!node) return;

  if (p.phase === 'done') {
    node.dataset.status = 'done';
    node.querySelector('.mark').innerHTML = MARKS.done;
    node.querySelector('.c-size').textContent = 'Installed';
    node.querySelector('.track')?.remove();
    return;
  }
  if (p.phase === 'failed') {
    node.dataset.status = 'failed';
    node.querySelector('.mark').innerHTML = MARKS.failed;
    node.querySelector('.c-size').textContent = p.error === 'cancelled' ? 'Cancelled' : 'Failed';
    node.querySelector('.track')?.remove();
    return;
  }

  node.dataset.status = 'working';
  node.querySelector('.mark').innerHTML = MARKS.working;

  let track = node.querySelector('.track');
  if (!track) {
    track = document.createElement('div');
    track.className = 'track';
    track.innerHTML = '<div class="fill" style="width:0%"></div>';
    node.appendChild(track);
  }
  const fill = track.querySelector('.fill');

  if (p.phase === 'install') {
    fill.dataset.indeterminate = 'true';
    node.querySelector('.c-size').textContent = 'Unpacking…';
    return;
  }
  if (p.phase === 'download' && p.total) {
    delete fill.dataset.indeterminate;
    const pct = Math.min(100, (p.received / p.total) * 100);
    fill.style.width = `${pct}%`;
    node.querySelector('.c-size').textContent =
      `${formatBytes(p.received)} of ${formatBytes(p.total)}`;
  }
}

async function refreshSetup() {
  setupState = await api.inspectSetup();
  if (!chosenEngine) chosenEngine = setupState.recommended;
  applyReadiness(setupState);
  renderSetup();
  renderThaiOffer();
}

el('setup-engines').addEventListener('click', (ev) => {
  const choice = ev.target.closest('.choice');
  if (!choice || installing) return;
  chosenEngine = choice.dataset.engine;
  renderSetup();
});

el('setup-extras').addEventListener('change', (ev) => {
  const box = ev.target.closest('input[data-extra]');
  if (!box) return;
  if (box.checked) extras.add(box.dataset.extra);
  else extras.delete(box.dataset.extra);
  renderSetup();
});

el('setup-run').addEventListener('click', async () => {
  installing = true;
  renderSetup();

  const res = await api.runSetup({
    engine: setupState.engine.installed ? null : chosenEngine,
    extras: [...extras],
  });

  installing = false;
  setupState = res.state || (await api.inspectSetup());
  renderSetup();

  if (res.ok) {
    toast('good', 'Setup complete — Yapanese is ready to transcribe.');
    if (setupState.ready) showView('history');
  } else if (res.cancelled) {
    toast('warn', 'Setup cancelled. Nothing incomplete was kept.');
  } else {
    toast('error', res.error || 'Setup could not finish.');
  }
});

el('setup-cancel').addEventListener('click', () => api.cancelSetup());

api.on('setup:progress', applySetupProgress);

// ------------------------------------------------------------------ state

let lastState = 'idle';
let hookOk = null; // whether the shortcut is being listened for; null until known
let micOk = null;  // whether there is a microphone to use; null until listed

/** The light in the bar. Words appear beside it only when there is news. */
function renderLight() {
  const { light, word, title } = statusLight({ ready: isReady, hook: hookOk, mic: micOk, state: lastState });
  statusEl.dataset.state = lastState;
  statusEl.dataset.light = light;
  statusEl.title = title;
  statusEl.querySelector('.island').setAttribute('aria-label', title);
  statusText.textContent = word;
}

function applyMic(ok) {
  micOk = ok;
  renderLight();
}

function applyState({ state, error, elapsedMs }) {
  lastState = state;
  if (elapsedMs) {
    const secs = (elapsedMs / 1000).toFixed(1);
    const note = el('last-timing');
    if (note) note.textContent = `${secs}s to transcribe.`;
  }
  renderLight();

  recordLabel.textContent = state === 'recording' ? 'Stop' : state === 'transcribing' ? 'Working…' : 'Record';
  recordBtn.classList.toggle('btn-live', state === 'recording');
  recordBtn.classList.toggle('btn-primary', state !== 'recording');
  // Nothing can be recorded until there is something to transcribe it with,
  // and a button that starts a doomed recording is worse than one that says
  // it is unavailable.
  recordBtn.disabled = state === 'transcribing' || !isReady;
  recordBtn.title = isReady ? '' : 'Finish setup before dictating';
}

/**
 * The gate, in the window.
 *
 * The main process refuses to record regardless of what is on screen — this
 * is so the reason is visible rather than the app appearing to ignore a
 * click. History stays reachable throughout: a user whose model went missing
 * should never be locked away from transcripts they already have.
 */
let isReady = true;

function applyReadiness({ ready, hook }) {
  const changed = isReady !== ready;
  isReady = ready;
  if (hook !== undefined) hookOk = hook;
  el('setup-dot').hidden = ready;
  el('setup-tab').hidden = ready && currentView !== 'setup';
  document.querySelector('.nav button[data-view="setup"]')
    ?.classList.toggle('needs-attention', !ready);
  applyState({ state: lastState });
  // The empty history reads differently either side of this, so it has to be
  // redrawn — otherwise finishing setup leaves "Setup is not finished" on screen.
  if (changed) renderHistory();
}

recordBtn.addEventListener('click', () => api.toggleRecording());

// Meeting mode: the button starts and stops it; the floating panel shows it.
const meetingBtn = el('meeting-btn');
function renderMeeting({ phase, shortcut }) {
  meetingBtn.title = `Transcribe a meeting${shortcut ? ` (${shortcut.join('+')})` : ''}`;
  el('meeting-label').textContent = phase === 'recording' || phase === 'starting' ? 'Stop meeting'
    : phase === 'finishing' ? 'Saving…'
    : 'Meeting';
  meetingBtn.disabled = phase === 'finishing';
  meetingBtn.classList.toggle('btn-primary', phase === 'recording');
}
meetingBtn.addEventListener('click', () => api.toggleMeeting());
api.on('meeting:state', renderMeeting);
api.getMeeting().then(renderMeeting);

// ------------------------------------------------------------------- nav

document.querySelectorAll('.nav button').forEach((b) => {
  b.addEventListener('click', () => showView(b.dataset.view));
});

let currentView = 'today';

function showView(name) {
  // 'history' is what main.js and older code ask for; it is Today now.
  if (name === 'history') name = 'today';
  currentView = name;
  // Setup is a tab only while something is missing, or while it is open.
  el('setup-tab').hidden = isReady && name !== 'setup';
  document.querySelectorAll('.nav button').forEach((b) =>
    b.setAttribute('aria-current', String(b.dataset.view === name)));
  document.querySelectorAll('.view').forEach((v) =>
    v.classList.toggle('on', v.id === `view-${name}`));
  // Rows drawn while their page was hidden measured as zero; measure again.
  if (name === 'today') markClamped(todayRowsEl);
  if (name === 'all') markClamped(entriesEl);
  // Re-read rather than trusting the copy from boot: the indicator's position
  // is changed by dragging it, which this window never hears about.
  if (name === 'settings') {
    api.getSettings().then((s) => { settings = s; renderSettings(); });
    renderDiagnostics();
  }
  // Re-read on the way in: a component may have been installed by hand, or
  // by the install that ran the last time this view was open.
  if (name === 'setup' && !installing) refreshSetup();
  if (name === 'meetings') window.Meetings.show();
  // Only the Meetings tab can stop its audio, so leaving it stops it.
  else window.Meetings.stop();
}

// ------------------------------------------------------------------- boot

api.on('state', applyState);
api.on('readiness', applyReadiness);
api.on('navigate', showView);
api.on('toast', ({ kind, message }) => toast(kind, message));
api.on('history:changed', async () => {
  entries = await api.getHistory(); renderHistory();
  // A meeting that just ended belongs on the Meetings timeline too; but a
  // reload stops playback, so not while something is playing.
  if (currentView === 'meetings' && !document.getElementById('view-meetings').dataset.playing) window.Meetings.show();
});

/**
 * A recording recovered from an interrupted session. The notice leads
 * somewhere — the list scrolls to the entry and marks it — rather than being
 * a message the user has to go looking for afterwards.
 */
api.on('recovered', async ({ ids, message }) => {
  entries = await api.getHistory();
  // The recovered entry may be from any day, so it is shown in All.
  showView('all');
  renderHistory();
  toast('good', message);

  const node = ids?.[0] && entriesEl.querySelector(`.entry[data-id="${ids[0]}"]`);
  if (!node) return;
  node.scrollIntoView({ behavior: 'smooth', block: 'center' });
  node.classList.add('found');
  setTimeout(() => node.classList.remove('found'), 2600);
});

(async function boot() {
  settings = await api.getSettings();
  entries = await api.getHistory();
  renderSettings();
  renderHistory();
  // Before the microphone prompt: the rail badge should be right from the
  // first frame, and loadDevices waits on a permission dialog.
  await refreshSetup();
  // An update found before this window opened still has to be offered.
  renderUpdate(await api.getUpdate());
  await loadDevices();
  applyState({ state: await api.getState() });
})();
