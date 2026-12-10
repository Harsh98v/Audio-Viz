// Beat tracker for the leader. Deliberately simple, written for this project (no GPL code):
//  1. onset envelope = rise in log energy (low band weighted over full band)
//  2. tempo = peak of the envelope's autocorrelation between 60 and 180 BPM,
//     weighted towards 120 BPM to avoid half / double tempo mistakes
//  3. phase = offset whose comb of beats collects the most onset energy
//  4. a smoothed grid (period + anchor beat) that keeps beat numbers continuous
// Times here are audio-context seconds.

const WINDOW_SEC = 8;

export class BeatTracker {
  constructor() {
    this.times = [];
    this.env = [];
    this.histLow = [];
    this.histFull = [];
    this.hop = 0;
    this.lastT = null;
    this.grid = null;       // { anchor, period, index } in context seconds
    this.conf = 0;
    this.pendingPeriod = null;
    this.pendingCount = 0;
  }

  push(t, eLow, eFull) {
    if (this.lastT != null) {
      const d = t - this.lastT;
      this.hop = this.hop ? this.hop * 0.99 + d * 0.01 : d;
    }
    this.lastT = t;
    const l = Math.log(eLow + 1e-10);
    const f = Math.log(eFull + 1e-10);
    const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
    let odf = 0;
    if (eFull > 1e-7 && this.histLow.length >= 4) {
      odf = Math.max(0, l - mean(this.histLow)) + 0.5 * Math.max(0, f - mean(this.histFull));
    }
    this.histLow.push(l); if (this.histLow.length > 4) this.histLow.shift();
    this.histFull.push(f); if (this.histFull.length > 4) this.histFull.shift();
    this.times.push(t - (this.hop || 0) / 2); // onset sits somewhere inside the hop
    this.env.push(odf);
    const max = Math.ceil(WINDOW_SEC / (this.hop || 0.005));
    if (this.env.length > max) {
      const cut = this.env.length - max;
      this.env.splice(0, cut);
      this.times.splice(0, cut);
    }
  }

  // Raw estimate from the current window, or null if there is not enough signal.
  estimate() {
    const N = this.env.length;
    const hop = this.hop;
    if (!hop || N * hop < 4) return null;
    const mean = this.env.reduce((s, x) => s + x, 0) / N;
    const x = this.env.map((v) => v - mean);
    let r0 = 0;
    for (let i = 0; i < N; i++) r0 += x[i] * x[i];
    if (r0 < 1e-6) return null;

    const minLag = Math.floor(60 / 180 / hop);
    const maxLag = Math.ceil(60 / 60 / hop);
    // Autocorrelation out to 4 beats of the slowest tempo (or half the window).
    const maxR = Math.min(4 * maxLag + 2, Math.floor(N / 2));
    const r = new Float64Array(maxR + 1);
    for (let L = minLag - 1; L <= maxR; L++) {
      let s = 0;
      for (let i = L; i < N; i++) s += x[i] * x[i - L];
      r[L] = s / (N - L);
    }
    const peakNear = (L) => (L + 1 <= maxR ? Math.max(r[L - 1], r[L], r[L + 1]) : 0);
    // A real beat also repeats at 2 and 4 beats (half bar, bar). Syncopated patterns such as
    // 3-3-2 bass lines repeat every 1.5 beats but not at 3 and 6, so this metre check stops
    // them winning (Bangarang at 110 BPM was read as 73 or 146).
    let best = -1, bestScore = -Infinity;
    for (let L = minLag; L <= maxLag; L++) {
      if (!(r[L] >= r[L - 1] && r[L] >= r[L + 1])) continue;
      const bpm = 60 / (L * hop);
      const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.9, 2));
      const metre = r[L] + 0.75 * peakNear(2 * L) + 0.5 * peakNear(4 * L);
      const score = metre * prior;
      if (score > bestScore) { bestScore = score; best = L; }
    }
    if (best < 0) return null;
    // Parabolic interpolation for a sub-hop period.
    const a = r[best - 1], b = r[best], c = r[best + 1];
    const den = a - 2 * b + c;
    const frac = den !== 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den)) : 0;
    const lag = best + frac;
    const period = lag * hop;
    const conf = Math.max(0, b / (r0 / N));

    // Phase: comb over the last few seconds, newer beats weighted more.
    const Li = Math.round(lag);
    const beats = Math.floor(Math.min(N, Math.round(4 / hop)) / Li);
    let bestPhase = 0, bestPhaseScore = -Infinity;
    for (let ph = 0; ph < Li; ph++) {
      let s = 0;
      for (let k = 0; k < beats; k++) {
        const i = N - 1 - ph - Math.round(k * lag);
        if (i < 0) break;
        // also take the neighbours, onsets are rarely exactly on a hop
        s += (this.env[i] + 0.5 * ((this.env[i - 1] || 0) + (this.env[i + 1] || 0))) * Math.pow(0.85, k);
      }
      if (s > bestPhaseScore) { bestPhaseScore = s; bestPhase = ph; }
    }
    const lastBeat = this.times[N - 1 - bestPhase];
    return { period, lastBeat, conf, bpm: 60 / period };
  }

  // Update the smoothed grid. Returns the grid or null.
  update() {
    const e = this.estimate();
    if (!e || e.conf < 0.05) { this.conf *= 0.9; return this.grid; }
    this.conf = this.conf * 0.7 + e.conf * 0.3;

    if (!this.grid) {
      this.grid = { anchor: e.lastBeat, period: e.period, index: 0 };
      return this.grid;
    }
    const g = this.grid;
    const ratio = e.period / g.period;
    // Half or double the current tempo is the same song heard another way: keep the grid.
    // Without this the tempo flips between, say, 73 and 146 BPM.
    if (Math.abs(ratio - 2) < 0.08 || Math.abs(ratio - 0.5) < 0.02) { this.pendingPeriod = null; return this.grid; }
    if (Math.abs(ratio - 1) > 0.04) {
      // A different tempo: switch only after it has held for 3 estimates in a row.
      if (this.pendingPeriod && Math.abs(e.period / this.pendingPeriod - 1) < 0.04) this.pendingCount++;
      else { this.pendingPeriod = e.period; this.pendingCount = 1; }
      if (this.pendingCount >= 3) {
        const idx = g.index + Math.round((e.lastBeat - g.anchor) / g.period);
        this.grid = { anchor: e.lastBeat, period: e.period, index: idx };
        this.pendingPeriod = null;
      }
      return this.grid;
    }
    this.pendingPeriod = null;
    // Same tempo: nudge period and phase gently (a simple phase-locked loop).
    const k = Math.round((e.lastBeat - g.anchor) / g.period);
    const predicted = g.anchor + k * g.period;
    let err = e.lastBeat - predicted;
    err = ((err + g.period / 2) % g.period + g.period) % g.period - g.period / 2;
    const period = g.period * 0.85 + e.period * 0.15;
    this.grid = { anchor: predicted + 0.25 * err, period, index: g.index + k };
    return this.grid;
  }

  // Envelope tail for drawing.
  tail(n) { return this.env.slice(-n); }
}
