// Estimates the server's master clock from this browser, NTP style.
// Each ping gives offset = serverTime - midpoint of the round trip. The ping with the
// shortest round trip in a recent window is the most trustworthy, and its rtt / 2 is a
// hard bound on how wrong the offset can be.

export class ServerClock {
  constructor({ windowSize = 10, intervalMs = 1000 } = {}) {
    this.windowSize = windowSize;
    this.intervalMs = intervalMs;
    this.samples = [];
    this.offset = 0;      // applied offset (slewed)
    this.target = 0;      // best current estimate
    this.rtt = Infinity;  // rtt of the best sample in the window
    this.synced = false;
    this._lastPerf = performance.now();
  }

  async _ping() {
    const t1 = performance.now();
    const r = await fetch('/time?n=' + Math.random().toString(36).slice(2), { cache: 'no-store' });
    const t2 = performance.now();
    const { t } = await r.json();
    return { offset: t - (t1 + t2) / 2, rtt: t2 - t1, at: t2 };
  }

  async _sample() {
    const s = await this._ping();
    this.samples.push(s);
    if (this.samples.length > this.windowSize) this.samples.shift();
    let best = this.samples[0];
    for (const x of this.samples) if (x.rtt < best.rtt) best = x;
    this.target = best.offset;
    this.rtt = best.rtt;
  }

  async start() {
    // A quick burst for a fast first lock, then one ping per interval.
    for (let i = 0; i < 8; i++) {
      try { await this._sample(); } catch { /* retry below */ }
    }
    this.offset = this.target;
    this.synced = this.samples.length > 0;
    this._timer = setInterval(() => {
      this._sample().then(() => { if (!this.synced) { this.offset = this.target; this.synced = true; } }).catch(() => {});
    }, this.intervalMs);
  }

  stop() { clearInterval(this._timer); }

  // Bound on the offset error in ms.
  get uncertainty() { return this.rtt / 2; }

  // Server time in ms. Small corrections are slewed (at most 5% of elapsed time) so the
  // picture never jumps; corrections over 30 ms are applied at once.
  now() {
    const p = performance.now();
    const dt = Math.min(p - this._lastPerf, 100);
    this._lastPerf = p;
    const err = this.target - this.offset;
    if (Math.abs(err) > 30) this.offset = this.target;
    else {
      const step = dt * 0.05;
      this.offset += Math.max(-step, Math.min(step, err));
    }
    return p + this.offset;
  }

  // Convert a performance.now() timestamp to server time with the current offset.
  toServer(perfMs) { return perfMs + this.offset; }
}
