'use strict';

// The meeting panel: one button to start and stop, and the transcript as it
// arrives. It only displays; recording happens in the hidden capture window.

const api = window.yapanese;
const $ = (id) => document.getElementById(id);
const transcript = $('transcript');

let phase = 'off';
let startedAt = null;
let filePath = null;
let lines = [];
let compact = false;

let shortcut = null;
const kbd = (keys) => keys.map((k) => `<kbd>${k}</kbd>`).join(' ');
const emptyOff = () => `Press <b>Start</b> when your call begins${shortcut ? `, or ${kbd(shortcut)} from anywhere` : ''}. What you and the others say appears here as you talk.`;
const EMPTY_ON = 'Listening… text appears a few seconds after each sentence.';

function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

function renderHeader() {
  document.body.dataset.phase = phase;
  const btn = $('toggle');
  btn.disabled = phase === 'starting' || phase === 'finishing';
  btn.textContent = phase === 'recording' ? 'Stop'
    : phase === 'starting' ? 'Starting…'
    : phase === 'finishing' ? 'Saving…'
    : 'Start';
  $('time').textContent = phase === 'recording' && startedAt ? clock(Date.now() - startedAt) : '';
  $('status').textContent = phase === 'recording' ? 'Transcribing live'
    : phase === 'finishing' ? 'Finishing the last few seconds…'
    : phase === 'saved' ? 'Saved to Documents › Yapanese Meetings'
    : phase === 'starting' ? 'Opening mic and call audio…'
    : 'Off';
  $('open').hidden = !(phase === 'saved' && filePath);
}

function renderTranscript() {
  const nearBottom = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 40;
  transcript.textContent = '';
  if (!lines.length) {
    const p = document.createElement('p');
    p.className = 'empty';
    p.innerHTML = phase === 'recording' || phase === 'starting' ? EMPTY_ON : emptyOff();
    transcript.append(p);
    return;
  }
  if (renaming) return;   // don't pull the box out from under the typing
  const sorted = [...lines].sort((a, b) => a.startMs - b.startMs);
  let said = null;
  let current = null;
  for (const l of sorted) {
    const label = l.label || l.speaker;
    if (label !== current) {
      current = label;
      const turn = document.createElement('div');
      turn.className = `turn ${l.speaker === 'Me' ? 'me' : 'them'}`;
      if (l.speaker === 'Them' && l.voice != null) turn.dataset.voice = String(((l.voice - 1) % 6) + 1);
      const who = document.createElement(l.speaker === 'Them' && l.voice != null ? 'button' : 'span');
      who.className = 'who';
      who.textContent = label;
      if (who.tagName === 'BUTTON') {
        who.title = 'Click to name this person';
        who.addEventListener('click', () => startRename(who, l.voice, label));
      }
      said = document.createElement('span');
      said.className = 'said';
      turn.append(who, said);
      transcript.append(turn);
    }
    said.textContent += (said.textContent ? ' ' : '') + l.text;
  }
  if (nearBottom) transcript.scrollTop = transcript.scrollHeight;
}

let renaming = false;

/** Swap the label for a text box; Enter saves, Escape cancels. The name sticks
 *  to that voice for the rest of the meeting and in the saved file. */
function startRename(button, voice, current) {
  renaming = true;
  const input = document.createElement('input');
  input.className = 'rename';
  input.value = /^Speaker \d+$|^Them$/.test(current) ? '' : current;
  input.placeholder = 'Name';
  input.maxLength = 60;
  button.replaceWith(input);
  input.focus();
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    renaming = false;
    if (save) lines = await api.meetingRename(voice, input.value);
    renderTranscript();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
}

function applyState(s) {
  const fresh = s.phase === 'starting' && phase !== 'starting';
  phase = s.phase;
  startedAt = s.startedAt || null;
  if (s.filePath) filePath = s.filePath;
  if (s.shortcut) shortcut = s.shortcut;
  if (Array.isArray(s.lines)) lines = s.lines;
  else if (fresh) lines = [];
  renderHeader();
  renderTranscript();
}

$('toggle').addEventListener('click', () => api.toggleMeeting());
$('compact').addEventListener('click', () => {
  compact = !compact;
  document.body.classList.toggle('compact', compact);
  $('compact').title = compact ? 'Expand' : 'Collapse';
  api.meetingPanelCompact(compact);
});
$('close').addEventListener('click', () => api.meetingPanelHide());
$('open').addEventListener('click', () => api.meetingOpenFile());

// Language mode. Engine choice is made per segment in the main process, so a
// switch mid-meeting applies from the next sentence and never splits one.
// Two chips, EN and TH; both lit means Thai and English mixed in one sentence.
function applyLanguage(st) {
  const lit = { en: st.mode !== 'th', th: st.mode !== 'en' };
  for (const b of $('lang').querySelectorAll('button')) b.setAttribute('aria-pressed', String(lit[b.dataset.lang]));
  const dl = st.downloading;
  $('lang').classList.toggle('busy', !!dl);
  const th = $('lang').querySelector('[data-lang="th"]');
  th.title = dl ? `Downloading the Thai model… ${dl.total ? Math.floor((dl.received / dl.total) * 100) : 0}%`
    : st.error && st.mode !== 'en' ? `Thai download failed: ${st.error}. Click to retry.`
    : 'Thai. With EN also on: Thai and English mixed in one sentence';
}
for (const b of $('lang').querySelectorAll('button')) {
  b.addEventListener('click', () => api.toggleLanguage(b.dataset.lang).then(applyLanguage));
}
api.on('language:state', applyLanguage);
api.getLanguage().then(applyLanguage);

api.on('meeting:state', applyState);
api.on('meeting:lines', (all) => { lines = all; renderTranscript(); });
setInterval(() => { if (phase === 'recording') renderHeader(); }, 1000);

api.getMeeting().then(applyState);
