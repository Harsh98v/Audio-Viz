// Live audio levels: bass, mid and treble, each 0 to 1.
// The leader measures them about 30 times a second and sends them with a master-clock
// timestamp. Screens play them back a little late from a small buffer, so network jitter
// does not make the picture stutter.

// Screens show levels this far behind the master clock, so late Wi-Fi packets still arrive
// in time. GUESS: 60 ms covers normal home Wi-Fi. Level-driven motion lags the music by this
// much; beat-driven motion is predicted and does not.
export const FEATURE_DELAY = 60;

const BANDS = [
  [20, 150],    // bass
  [150, 2000],  // mid
  [2000, 12000] // treble
];

export class BandMeter {
  constructor(ctx, node) {
    this.an = ctx.createAnalyser();
    this.an.fftSize = 2048;
    this.an.smoothingTimeConstant = 0;
    node.connect(this.an);
    this.buf = new Float32Array(this.an.frequencyBinCount);
    this.binHz = ctx.sampleRate / this.an.fftSize;
    this.peak = [-60, -60, -60]; // running loudest level per band, in dB (to detect silence)
    this.avg = [null, null, null]; // slow running average per band, in dB (about 3 s)
    this.out = [0, 0, 0];
  }

  // Returns [bass, mid, treble], each 0..1.
  read() {
    this.an.getFloatFrequencyData(this.buf);
    for (let k = 0; k < 3; k++) {
      const [lo, hi] = BANDS[k];
      let p = 0;
      const a = Math.max(1, Math.floor(lo / this.binHz));
      const b = Math.min(this.buf.length - 1, Math.ceil(hi / this.binHz));
      for (let i = a; i <= b; i++) p += Math.pow(10, this.buf[i] / 10);
      const db = 10 * Math.log10(p + 1e-12);
      this.peak[k] = Math.max(db, this.peak[k] - 0.1);
      this.avg[k] = this.avg[k] == null ? db : this.avg[k] * 0.99 + db * 0.01;
      // Level relative to the recent average: average reads 0.5, 6 dB louder reads 1.
      // Loud, heavily mastered music then still moves instead of sitting at the top.
      let v = Math.max(0, Math.min(1, 0.5 + (db - this.avg[k]) / 12));
      if (db < this.peak[k] - 45) v = 0; // silence
      // Fast attack, slower release.
      this.out[k] = v > this.out[k] ? v : this.out[k] * 0.8 + v * 0.2;
    }
    return this.out.slice();
  }

  disconnect() { try { this.an.disconnect(); } catch {} }
}

// Follower side: keeps recent samples and answers "what were the levels at time t".
export class FeatureBuffer {
  constructor() { this.items = []; } // [t, bass, mid, treble], sorted by t

  push(f) {
    const it = this.items;
    if (it.length && f[0] <= it[it.length - 1][0]) return;
    it.push(f);
    if (it.length > 120) it.splice(0, it.length - 120);
  }

  at(t) {
    const it = this.items;
    if (!it.length || t < it[0][0]) return null;
    // Too old: the leader stopped sending.
    if (t - it[it.length - 1][0] > 500) return null;
    for (let i = it.length - 1; i > 0; i--) {
      if (it[i - 1][0] <= t) {
        const [t0, ...a] = it[i - 1];
        const [t1, ...b] = it[i];
        const u = t >= t1 ? 1 : (t - t0) / (t1 - t0);
        return { bass: a[0] + (b[0] - a[0]) * u, mid: a[1] + (b[1] - a[1]) * u, treble: a[2] + (b[2] - a[2]) * u };
      }
    }
    const [, ba, mi, tr] = it[0];
    return { bass: ba, mid: mi, treble: tr };
  }
}
