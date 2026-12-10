// Scenes are pure functions of (server time, beat grid, screen info), so every screen that
// knows the same clock and grid draws the same thing at the same moment. Nothing depends on
// when a network message happened to arrive.
//
// grid = { t0, period, index0, bpm, conf }: beat number index0 + n falls at t0 + n * period
// (server ms). info = { slot, count, slotRank }.

export function beatAt(grid, t) {
  if (!grid || !grid.period) return null;
  const b = grid.index0 + (t - grid.t0) / grid.period;
  const n = Math.floor(b);
  return { b, n, phase: b - n, msSince: (b - n) * grid.period };
}

function clear(ctx, w, h, color) {
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, w, h);
}

function idle(ctx, w, h, t) {
  clear(ctx, w, h, '#05060a');
  ctx.fillStyle = '#4a5068';
  ctx.font = `${Math.round(Math.min(w, h) / 18)}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const dots = '.'.repeat(1 + (Math.floor(t / 500) % 3));
  ctx.fillText('Waiting for the beat' + dots, w / 2, h / 2);
}

// Test scene: white flash for 60 ms on every beat, plus the server clock in big digits.
// Photograph two screens in the same shot and the digits show their skew directly
// (rounded to the screens' refresh, about 16.7 ms at 60 Hz).
function flash(ctx, w, h, t, grid) {
  const bt = beatAt(grid, t);
  const on = bt && bt.msSince < 60;
  clear(ctx, w, h, on ? '#ffffff' : '#000000');
  const fg = on ? '#000000' : '#d8dcec';
  const s = Math.min(w, h);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = fg;
  ctx.font = `bold ${Math.round(s / 5)}px ui-monospace, Consolas, monospace`;
  const ms = Math.floor(t) % 100000;
  ctx.fillText(String(ms).padStart(5, '0'), w / 2, h / 2);
  if (bt) {
    ctx.font = `${Math.round(s / 10)}px system-ui, sans-serif`;
    ctx.fillText(`beat ${(((bt.n % 4) + 4) % 4) + 1}`, w / 2, h / 2 + s / 5);
    ctx.fillStyle = on ? '#000' : '#5b8cff';
    ctx.fillRect(0, h - 10, w * bt.phase, 10);
  }
}

// Pulse: a ring that kicks on every beat, colour moves on every bar.
function pulse(ctx, w, h, t, grid, info = {}) {
  const bt = beatAt(grid, t);
  if (!bt) return idle(ctx, w, h, t);
  const bar = Math.floor(bt.n / 4);
  const hue = (bar * 47) % 360;
  // The kick comes from the predicted beat, so it is never late. Live bass (which arrives a
  // little behind) only sets how big the ring breathes between kicks.
  const kick = Math.exp(-bt.phase * 5);
  const body = info.features ? info.features.bass : 0.5;
  const downbeat = ((bt.n % 4) + 4) % 4 === 0;
  clear(ctx, w, h, `hsl(${hue} 40% ${4 + kick * (downbeat ? 14 : 7)}%)`);
  const s = Math.min(w, h);
  const r = s * (0.14 + 0.08 * body + 0.15 * kick);
  ctx.beginPath();
  ctx.arc(w / 2, h / 2, r, 0, Math.PI * 2);
  ctx.lineWidth = s * (0.02 + 0.05 * kick);
  ctx.strokeStyle = `hsl(${hue} 90% ${55 + 25 * kick}%)`;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(w / 2, h / 2, r * 0.35 * (0.6 + 0.4 * kick), 0, Math.PI * 2);
  ctx.fillStyle = `hsl(${(hue + 180) % 360} 90% 60%)`;
  ctx.fill();
}

// Chase: one screen lights per beat, in join order, so the light walks across the room.
function chase(ctx, w, h, t, grid, info) {
  const bt = beatAt(grid, t);
  if (!bt) return idle(ctx, w, h, t);
  const count = Math.max(1, info.count || 1);
  const mine = (((bt.n % count) + count) % count) === (info.slotRank || 0);
  const glow = mine ? Math.exp(-bt.phase * 3) : 0;
  const hue = (Math.floor(bt.n / count) * 67) % 360;
  clear(ctx, w, h, `hsl(${hue} 85% ${3 + glow * 55}%)`);
  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  ctx.font = `${Math.round(Math.min(w, h) / 12)}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`screen ${(info.slotRank || 0) + 1} of ${count}`, w / 2, h - Math.min(w, h) / 10);
}

// Bands: three glowing columns for bass, mid and treble; the room's colour changes every bar.
function bands(ctx, w, h, t, grid, info = {}) {
  const bt = beatAt(grid, t);
  const f = info.features;
  if (!bt && !f) return idle(ctx, w, h, t);
  const bar = bt ? Math.floor(bt.n / 4) : 0;
  const hue = (bar * 53) % 360;
  const kick = bt ? Math.exp(-bt.phase * 6) : 0;
  const lv = f ? [f.bass, f.mid, f.treble] : [kick, 0.3, 0.2];
  clear(ctx, w, h, `hsl(${hue} 50% ${3 + lv[0] * 12}%)`);
  const colW = w / 5;
  const base = h * 0.92;
  for (let k = 0; k < 3; k++) {
    const x = colW * (0.5 + k * 1.5);
    const height = (0.05 + 0.85 * lv[k]) * h * 0.85;
    const grad = ctx.createLinearGradient(0, base, 0, base - height);
    const hk = (hue + k * 40) % 360;
    grad.addColorStop(0, `hsl(${hk} 90% 45%)`);
    grad.addColorStop(1, `hsl(${hk} 95% ${60 + 25 * kick}%)`);
    ctx.fillStyle = grad;
    const wk = colW * (0.9 + 0.2 * kick);
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x - (wk - colW) / 2, base - height, wk, height, Math.min(24, wk / 4));
    else ctx.rect(x - (wk - colW) / 2, base - height, wk, height);
    ctx.fill();
  }
}

export const SCENES = { pulse, bands, chase, flash };

export function render(ctx, w, h, t, grid, scene, info = {}) {
  (SCENES[scene] || pulse)(ctx, w, h, t, grid, info);
}
