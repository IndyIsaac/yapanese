'use strict';

// Hidden window that records a meeting: the microphone as "Me" and whatever the
// computer is playing (Windows loopback) as "Them". Audio is cut into segments
// at a quiet moment and handed to the main process to transcribe.

const api = window.yapanese;

const SAMPLE_RATE = 16000;
// Short segments so the panel shows text a few seconds after each sentence.
const MIN_SEGMENT = 4 * SAMPLE_RATE;    // don't cut before this...
const MAX_SEGMENT = 12 * SAMPLE_RATE;   // ...and always cut by this
const QUIET_PEAK = 0.015;
const QUIET_RUN = 0.3 * SAMPLE_RATE;    // this much quiet is a safe place to cut
const SILENT_SEGMENT_PEAK = 0.01;       // a segment this quiet is not worth whisper's time

let context = null;
let streams = [];
let tracks = [];

function makeTrack(speaker, stream) {
  const track = { speaker, chunks: [], segSamples: 0, segStart: 0, total: 0, quietRun: 0, peak: 0 };
  const source = context.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(context, 'meeting-collector');
  node.port.onmessage = ({ data }) => {
    track.chunks.push(data.samples);
    track.segSamples += data.samples.length;
    track.total += data.samples.length;
    if (data.peak > track.peak) track.peak = data.peak;
    track.quietRun = data.peak < QUIET_PEAK ? track.quietRun + data.samples.length : 0;
    if (track.segSamples >= MAX_SEGMENT
        || (track.segSamples >= MIN_SEGMENT && track.quietRun >= QUIET_RUN)) {
      flush(track);
    }
  };
  const mute = context.createGain();
  mute.gain.value = 0;
  source.connect(node);
  node.connect(mute);
  mute.connect(context.destination);
  track.node = node;
  return track;
}

function flush(track) {
  const { chunks, segSamples, segStart, peak, speaker } = track;
  track.chunks = [];
  track.segSamples = 0;
  track.segStart = track.total;
  track.peak = 0;
  if (!segSamples) return;

  const pcm = new Int16Array(segSamples);
  let o = 0;
  for (const c of chunks) {
    for (let i = 0; i < c.length; i++) {
      const v = Math.max(-1, Math.min(1, c[i]));
      pcm[o++] = v < 0 ? v * 0x8000 : v * 0x7fff;
    }
  }
  // A quiet segment is not transcribed, but main still gets it: how loud the
  // mic is while the call plays is what tells speaker bleed from a voice.
  api.meetingSegment({
    speaker,
    offsetMs: Math.round((segStart / SAMPLE_RATE) * 1000),
    sampleRate: SAMPLE_RATE,
    pcm: pcm.buffer,
    quiet: peak < SILENT_SEGMENT_PEAK,
  });
}

async function micStream(label) {
  let deviceId;
  if (label) {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const want = label.toLowerCase();
    const hit = devices.find((d) => d.kind === 'audioinput' && d.label.toLowerCase() === want)
      || devices.find((d) => d.kind === 'audioinput' && d.label.toLowerCase().includes(want));
    deviceId = hit?.deviceId;
  }
  return navigator.mediaDevices.getUserMedia({
    audio: {
      deviceId: deviceId ? { exact: deviceId } : undefined,
      channelCount: 1,
      // Without headphones the mic hears the other side through the speakers.
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: false,
    },
  });
}

async function systemStream() {
  // Main answers this with the screen plus Windows loopback audio. Only the
  // audio is wanted, so the video track is stopped straight away.
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
  for (const v of stream.getVideoTracks()) { v.stop(); stream.removeTrack(v); }
  if (!stream.getAudioTracks().length) throw new Error('no system audio track');
  return stream;
}

api.on('meeting:start', async ({ micDevice }) => {
  const problems = [];
  const [mic, sys] = await Promise.all([
    micStream(micDevice).catch((e) => { problems.push(`microphone: ${e.message}`); return null; }),
    systemStream().catch((e) => { problems.push(`system audio: ${e.message}`); return null; }),
  ]);
  if (!mic && !sys) {
    api.meetingError(`Could not record the meeting (${problems.join('; ')}).`);
    return;
  }
  streams = [mic, sys].filter(Boolean);
  context = new AudioContext({ sampleRate: SAMPLE_RATE });
  await context.audioWorklet.addModule('./meeting-worklet.js');
  tracks = [];
  if (mic) tracks.push(makeTrack('Me', mic));
  if (sys) tracks.push(makeTrack('Them', sys));
  api.meetingStarted({ mic: !!mic, system: !!sys, problems });
});

api.on('meeting:stop', async () => {
  for (const t of tracks) {
    try { t.node.port.onmessage = null; t.node.disconnect(); } catch {}
    flush(t);
  }
  for (const s of streams) for (const tr of s.getTracks()) tr.stop();
  try { await context?.close(); } catch {}
  streams = []; tracks = []; context = null;
  api.meetingEnded();
});
