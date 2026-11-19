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
  const sorted = [...lines].sort((a, b) => a.startMs - b.startMs);
  let said = null;
  let speaker = null;
  for (const l of sorted) {
    if (l.speaker !== speaker) {
      speaker = l.speaker;
      const turn = document.createElement('div');
      turn.className = `turn ${speaker === 'Me' ? 'me' : 'them'}`;
      const who = document.createElement('span');
      who.className = 'who';
      who.textContent = speaker;
      said = document.createElement('span');
      said.className = 'said';
      turn.append(who, said);
      transcript.append(turn);
    }
    said.textContent += (said.textContent ? ' ' : '') + l.text;
  }
  if (nearBottom) transcript.scrollTop = transcript.scrollHeight;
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

api.on('meeting:state', applyState);
api.on('meeting:lines', (all) => { lines = all; renderTranscript(); });
setInterval(() => { if (phase === 'recording') renderHeader(); }, 1000);

api.getMeeting().then(applyState);
