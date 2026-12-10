// Runs on the audio thread. Every HOP samples it posts [time, low-band energy, full-band energy],
// where time is the audio-context time at the end of the hop. The main thread turns this into
// an onset envelope and tracks the beat.

const HOP = 256; // about 5.3 ms at 48 kHz

class OnsetProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    // One-pole low-pass at about 150 Hz to isolate kick and bass.
    this.a = 1 - Math.exp((-2 * Math.PI * 150) / sampleRate);
    this.lp = 0;
    this.eLow = 0;
    this.eFull = 0;
    this.n = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const chs = input.length;
    const len = input[0].length;
    for (let i = 0; i < len; i++) {
      let x = 0;
      for (let c = 0; c < chs; c++) x += input[c][i];
      x /= chs;
      this.lp += this.a * (x - this.lp);
      this.eLow += this.lp * this.lp;
      this.eFull += x * x;
      if (++this.n === HOP) {
        this.port.postMessage([(currentFrame + i + 1) / sampleRate, this.eLow / HOP, this.eFull / HOP]);
        this.eLow = 0;
        this.eFull = 0;
        this.n = 0;
      }
    }
    return true;
  }
}

registerProcessor('onset-processor', OnsetProcessor);
