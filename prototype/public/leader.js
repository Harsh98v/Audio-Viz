import { ServerClock } from './clock.js';
import { BeatTracker } from './beat.js';
import { render, beatAt } from './scenes.js';
import { BandMeter, FeatureBuffer, FEATURE_DELAY } from './features.js';
import { drawQR } from './qr.js';

const $ = (id) => document.getElementById(id);
const LEAD_MS = 250; // changes take effect this far ahead, so every screen switches at the same moment

const clock = new ServerClock({ intervalMs: 2000 });
const tracker = new BeatTracker();

let ctx = null;          // AudioContext
let running = null;      // { stop() }
let ctxGrid = null;      // { anchor, period, index } in context seconds
let source = 'metronome';
let latencyMs = Number(localStorage.getItem('av.latency') || 0);
let followerCount = 0;
let levels = null;        // latest [bass, mid, treble], 0..1
const levelBuf = new FeatureBuffer(); // preview plays levels with the same delay as the screens

// Leader's own copy of what followers see, with the same delayed switch.
let shown = { grid: null, scene: $('scene').value };
let pending = null;

// ---------- clock ----------
clock.start().then(() => { $('clockOut').textContent = 'locked'; });

// ---------- context time to server time ----------
// GUESS: getOutputTimestamp maps audio time to when it leaves the speakers. For captured
// system audio the real delay is unknown; the Audio latency slider corrects it by hand.
function ctxToPerf(ct) {
  const ts = ctx.getOutputTimestamp ? ctx.getOutputTimestamp() : null;
  if (ts && ts.performanceTime > 0) return ts.performanceTime + (ct - ts.contextTime) * 1000;
  return performance.now() + (ct - ctx.currentTime) * 1000 + ((ctx.outputLatency || 0) + (ctx.baseLatency || 0)) * 1000;
}

function serverGrid() {
  if (!ctxGrid || !ctx) return null;
  return {
    t0: clock.toServer(ctxToPerf(ctxGrid.anchor)) + latencyMs,
    period: ctxGrid.period * 1000,
    index0: ctxGrid.index,
    bpm: Math.round((60 / ctxGrid.period) * 10) / 10,
    conf: source === 'metronome' ? 1 : Math.round(tracker.conf * 100) / 100,
    source,
  };
}

// ---------- publishing ----------
async function publish() {
  const at = clock.now() + LEAD_MS;
  const msg = { grid: serverGrid(), scene: $('scene').value, at };
  pending = msg;
  try {
    await fetch('/state', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(msg) });
  } catch { /* server gone; retry next tick */ }
}
setInterval(publish, 500);
$('scene').addEventListener('change', publish);

// ---------- audio sources ----------
async function ensureCtx() {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: 'interactive' });
    await ctx.audioWorklet.addModule('/beat-worklet.js');
  }
  if (ctx.state === 'suspended') await ctx.resume();
}

function analyse(node) {
  const w = new AudioWorkletNode(ctx, 'onset-processor', { numberOfInputs: 1, numberOfOutputs: 1 });
  w.port.onmessage = (e) => { const [t, l, f] = e.data; tracker.push(t, l, f); };
  const mute = ctx.createGain();
  mute.gain.value = 0;
  node.connect(w).connect(mute).connect(ctx.destination); // keeps the worklet pulled by the graph
  const timer = setInterval(() => { ctxGrid = tracker.update(); }, 500);
  const meter = new BandMeter(ctx, node);
  const lv = setInterval(() => sendLevels(meter.read()), 33);
  return () => {
    clearInterval(timer); clearInterval(lv); meter.disconnect(); levels = null;
    try { node.disconnect(); w.disconnect(); } catch {}
  };
}

// Levels go out about 30 times a second with a master-clock timestamp.
// GUESS: the analyser window adds roughly 20 ms of delay; not corrected yet.
function sendLevels(v) {
  levels = v;
  const t = clock.now();
  levelBuf.push([t, ...v]);
  fetch('/features', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify([Math.round(t * 10) / 10, ...v.map((x) => Math.round(x * 1000) / 1000)]),
  }).catch(() => {});
}

function startMetronome() {
  let period = 60 / Number($('bpm').value || 120);
  let next = ctx.currentTime + 0.2;
  let index = 0;
  ctxGrid = { anchor: next, period, index };
  const timer = setInterval(() => {
    const p = 60 / Math.max(40, Math.min(240, Number($('bpm').value) || 120));
    if (Math.abs(p - period) > 1e-6) {
      period = p;
      ctxGrid = { anchor: next, period, index }; // keep beat numbers continuous
    }
    while (next < ctx.currentTime + 0.12) {
      if ($('click').checked) {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.frequency.value = index % 4 === 0 ? 1600 : 1000;
        g.gain.setValueAtTime(0.0001, next);
        g.gain.exponentialRampToValueAtTime(0.5, next + 0.002);
        g.gain.exponentialRampToValueAtTime(0.0001, next + 0.04);
        o.connect(g).connect(ctx.destination);
        o.start(next);
        o.stop(next + 0.05);
      }
      next += period;
      index++;
    }
    // Move the anchor forward so the grid stays expressed near "now".
    if (index - ctxGrid.index > 16) ctxGrid = { anchor: next - period, period, index: index - 1 };
  }, 25);
  // Made-up levels that follow the click, so level-driven scenes can be tested without music.
  const lv = setInterval(() => {
    const g = serverGrid();
    const bt = g && beatAt(g, clock.now());
    if (!bt) return;
    const k = Math.exp(-bt.phase * 6);
    sendLevels([k, 0.3 + 0.3 * Math.exp(-((bt.phase - 0.5) ** 2) * 40), 0.2 + 0.2 * Math.sin(bt.b * Math.PI)]);
  }, 33);
  return () => { clearInterval(timer); clearInterval(lv); levels = null; };
}

async function startSystem() {
  // Chrome and Edge on Windows: pick "Entire screen" and tick "Share system audio".
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: true,
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    systemAudio: 'include',
  });
  if (!stream.getAudioTracks().length) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error('No audio in the share. Pick "Entire screen" and tick "Share system audio".');
  }
  stream.getVideoTracks().forEach((t) => t.stop());
  const src = ctx.createMediaStreamSource(stream);
  const stopA = analyse(src);
  return () => { stopA(); stream.getTracks().forEach((t) => t.stop()); };
}

async function startMic() {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  const src = ctx.createMediaStreamSource(stream);
  const stopA = analyse(src);
  return () => { stopA(); stream.getTracks().forEach((t) => t.stop()); };
}

async function startFile() {
  const f = $('file').files[0];
  if (!f) throw new Error('Choose an audio file first.');
  const el = new Audio(URL.createObjectURL(f));
  el.loop = true;
  const src = ctx.createMediaElementSource(el);
  src.connect(ctx.destination);
  const stopA = analyse(src);
  await el.play();
  return () => { stopA(); el.pause(); URL.revokeObjectURL(el.src); };
}

async function start() {
  stop();
  $('srcMsg').textContent = '';
  $('srcMsg').className = 'muted';
  try {
    await ensureCtx();
    source = $('source').value;
    tracker.grid = null;
    ctxGrid = null;
    let stopFn;
    if (source === 'metronome') stopFn = startMetronome();
    else if (source === 'system') stopFn = await startSystem();
    else if (source === 'file') stopFn = await startFile();
    else stopFn = await startMic();
    running = { stop: stopFn };
    $('startBtn').textContent = 'Stop';
    $('srcMsg').textContent = source === 'metronome' ? 'Exact beats, no detection. Use this to test sync.' : 'Listening. The tempo settles after 4 to 8 seconds.';
    publish();
  } catch (e) {
    $('srcMsg').textContent = e.message || String(e);
    $('srcMsg').className = 'err';
  }
}

function stop() {
  if (running) { running.stop(); running = null; }
  ctxGrid = null;
  $('startBtn').textContent = 'Start';
  publish();
}

$('startBtn').addEventListener('click', () => (running ? stop() : start()));
$('source').addEventListener('change', () => {
  $('bpmRow').hidden = $('source').value !== 'metronome';
  $('fileRow').hidden = $('source').value !== 'file';
});
$('latency').value = latencyMs;
$('latencyVal').textContent = `${latencyMs} ms`;
$('latency').addEventListener('input', () => {
  latencyMs = Number($('latency').value);
  $('latencyVal').textContent = `${latencyMs} ms`;
  localStorage.setItem('av.latency', String(latencyMs));
});

// ---------- server events ----------
const es = new EventSource('/events?role=leader');
es.addEventListener('info', (e) => {
  const { urls, port } = JSON.parse(e.data);
  $('urls').innerHTML = urls.length
    ? urls.map((u) => `<code>${u}</code>`).join('<br>') +
      '<div class="muted" style="margin-top:6px">If a phone cannot open it, allow Node through Windows Firewall on private networks.</div>'
    : `No network address found. On this computer you can open <code>http://localhost:${port}/follower</code>.`;
  if (urls.length) { drawQR($('qr'), urls[0], 5); $('qr').hidden = false; }
});
es.addEventListener('followers', (e) => {
  const { list } = JSON.parse(e.data);
  followerCount = list.length;
  const rows = list
    .sort((a, b) => a.slot - b.slot)
    .map((f, i) => {
      const bound = f.rtt != null ? f.rtt / 2 : null;
      const cls = bound == null ? '' : bound < 4 ? 'good' : bound < 10 ? 'warn' : 'bad';
      const fps = f.frameMs ? Math.round(1000 / f.frameMs) : '–';
      return `<tr><td>${i + 1}</td><td>${esc(f.name || '?')}</td>` +
        `<td class="${cls}">${bound == null ? '–' : '± ' + bound.toFixed(1) + ' ms'}</td>` +
        `<td>${f.rtt == null ? '–' : f.rtt.toFixed(1) + ' ms'}</td><td>${fps}</td><td>${f.dropped ?? '–'}</td>` +
        `<td>${f.userOffset ? f.userOffset + ' ms' : '0'}</td></tr>`;
    });
  $('screens').innerHTML = rows.length ? rows.join('') : '<tr><td colspan="7" class="muted">No screens yet.</td></tr>';
});
es.onerror = () => { $('urls').textContent = 'Lost the server. Is it still running?'; };

function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

// ---------- drawing ----------
const pv = $('preview').getContext('2d');
const odf = $('odf').getContext('2d');

function frame() {
  const t = clock.now();
  if (pending && t >= pending.at) { shown = { grid: pending.grid, scene: pending.scene }; pending = null; }
  const features = levels ? levelBuf.at(t - FEATURE_DELAY) : null;
  render(pv, 960, 540, t, shown.grid, shown.scene, { slotRank: 0, count: Math.max(1, followerCount), features });
  ['lvB', 'lvM', 'lvT'].forEach((id, k) => { $(id).style.width = `${Math.round((levels ? levels[k] : 0) * 100)}%`; });

  const g = shown.grid;
  $('bpmOut').textContent = g ? g.bpm.toFixed(1) : '–';
  $('confOut').textContent = g ? (g.conf * 100).toFixed(0) + '%' : '–';
  if (clock.synced) $('clockOut').textContent = `± ${clock.uncertainty.toFixed(2)} ms`;

  // Onset envelope with predicted beats.
  const W = 600, H = 70, n = Math.round(2 / (tracker.hop || 0.0053));
  const env = tracker.tail(n);
  odf.fillStyle = '#0a0c12';
  odf.fillRect(0, 0, W, H);
  const max = Math.max(1e-3, ...env);
  odf.strokeStyle = '#8b91a8';
  odf.beginPath();
  env.forEach((v, i) => { const x = (i / n) * W, y = H - (v / max) * (H - 4); i ? odf.lineTo(x, y) : odf.moveTo(x, y); });
  odf.stroke();
  if (g) {
    odf.fillStyle = '#5b8cff';
    for (let k = 0; k < 16; k++) {
      const bt = beatAt(g, t);
      const beatTime = g.t0 + (bt.n - k - g.index0) * g.period; // server ms
      const x = W - ((t - beatTime) / 2000) * W;
      if (x < 0) break;
      if (x <= W) odf.fillRect(x - 1, 0, 2, 8);
    }
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
