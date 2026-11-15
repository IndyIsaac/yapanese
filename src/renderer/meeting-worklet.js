// Meeting capture worklet. Unlike the dictation collector it averages every
// channel (system audio arrives in stereo) and emits silence when its input
// has none, so both speakers' sample counts stay on the same clock.
class MeetingCollector extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    const n = (input && input[0] && input[0].length) || 128;
    const out = new Float32Array(n);
    let peak = 0;
    if (input && input.length) {
      const k = input.length;
      for (let i = 0; i < n; i++) {
        let v = 0;
        for (let c = 0; c < k; c++) v += input[c][i];
        v /= k;
        out[i] = v;
        const a = v < 0 ? -v : v;
        if (a > peak) peak = a;
      }
    }
    this.port.postMessage({ samples: out, peak }, [out.buffer]);
    return true;
  }
}

registerProcessor('meeting-collector', MeetingCollector);
