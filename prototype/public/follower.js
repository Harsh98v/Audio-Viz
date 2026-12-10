import { ServerClock } from './clock.js';
import { render } from './scenes.js';
import { FeatureBuffer, FEATURE_DELAY } from './features.js';

const $ = (id) => document.getElementById(id);

// Stable id per browser, so a reload keeps the same screen slot.
let id = localStorage.getItem('av.id');
if (!id) { id = Math.random().toString(36).slice(2, 10); localStorage.setItem('av.id', id); }
const guessName = () => {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
  if (/SMART-TV|Tizen|Web0S|webOS|BRAVIA|AFT/.test(ua)) return 'TV';
  if (/Windows/.test(ua)) return 'Windows PC';
  if (/Macintosh/.test(ua)) return 'Mac';
  return 'Screen';
};
let name = localStorage.getItem('av.name') || guessName();
let userOffset = Number(localStorage.getItem('av.offset') || 0);

// Ping twice a second and keep the best of the last 30 (15 s), so a slow Wi-Fi patch
// does not widen the error bound.
const clock = new ServerClock({ intervalMs: 500, windowSize: 30 });
let shown = { grid: null, scene: 'pulse' };
let queue = []; // states waiting for their "at" time
let info = { slot: 0, slotRank: 0, count: 1, features: null };
const levels = new FeatureBuffer();
window.__av = { clock, get shown() { return shown; }, info }; // for debugging in the console

// ---------- server events ----------
function connect() {
  const es = new EventSource(`/events?role=follower&id=${encodeURIComponent(id)}`);
  es.addEventListener('hello', (e) => { info.slot = JSON.parse(e.data).slot; });
  es.addEventListener('state', (e) => {
    const s = JSON.parse(e.data);
    queue.push(s);
    queue.sort((a, b) => a.at - b.at);
    if (queue.length > 20) queue.splice(0, queue.length - 20);
  });
  es.addEventListener('f', (e) => levels.push(JSON.parse(e.data)));
  es.addEventListener('roster', (e) => {
    const r = JSON.parse(e.data);
    info.count = r.count;
    info.slot = r.slot;
    info.slotRank = Math.max(0, r.slots.indexOf(r.slot));
  });
}

// ---------- start ----------
clock.start().then(() => {
  $('startMsg').textContent = `Clock synced (± ${clock.uncertainty.toFixed(1)} ms).`;
  $('go').disabled = false;
});
connect();

function fullscreen() {
  const el = document.documentElement;
  (el.requestFullscreen || el.webkitRequestFullscreen || (() => Promise.resolve())).call(el)?.catch?.(() => {});
}
$('go').addEventListener('click', () => {
  fullscreen();
  $('start').hidden = true;
});

// ---------- settings overlay ----------
let hideTimer = null;
function showOverlay() {
  $('overlay').classList.remove('hidden');
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => $('overlay').classList.add('hidden'), 8000);
}
$('stage').addEventListener('click', showOverlay);
$('hide').addEventListener('click', () => $('overlay').classList.add('hidden'));
$('fs').addEventListener('click', fullscreen);
$('name').value = name;
$('name').addEventListener('input', () => { name = $('name').value.slice(0, 40); localStorage.setItem('av.name', name); });
$('offset').value = userOffset;
$('offsetVal').textContent = `${userOffset} ms`;
$('offset').addEventListener('input', () => {
  userOffset = Number($('offset').value);
  $('offsetVal').textContent = `${userOffset} ms`;
  localStorage.setItem('av.offset', String(userOffset));
  showOverlay();
});

// ---------- render loop ----------
const canvas = $('stage');
const g = canvas.getContext('2d', { alpha: false });
let W = 0, H = 0;
function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  W = Math.round(innerWidth * dpr);
  H = Math.round(innerHeight * dpr);
  canvas.width = W;
  canvas.height = H;
}
addEventListener('resize', resize);
resize();

let lastTs = 0, frameMs = 16.7, dropped = 0;
function frame(ts) {
  if (lastTs) {
    const d = ts - lastTs;
    if (d > frameMs * 1.6 && d < 1000) dropped++;
    if (d < 100) frameMs = frameMs * 0.95 + d * 0.05;
  }
  lastTs = ts;

  // The frame we draw now shows up at the next refresh, so draw for that moment.
  // GUESS: one frame of compositor delay. The display-delay slider covers the rest.
  const t = clock.now() + frameMs - userOffset;
  while (queue.length && clock.now() >= queue[0].at) {
    const s = queue.shift();
    shown = { grid: s.grid, scene: s.scene };
  }
  info.features = levels.at(t - FEATURE_DELAY);
  render(g, W, H, t, shown.grid, shown.scene, info);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ---------- report to the leader ----------
setInterval(() => {
  if (!$('overlay').classList.contains('hidden')) {
    $('stats').textContent = `Clock ± ${clock.uncertainty.toFixed(1)} ms · ping ${clock.rtt.toFixed(1)} ms · ${Math.round(1000 / frameMs)} fps · ${dropped} missed frames`;
  }
}, 500);
setInterval(() => {
  if (!clock.synced) return;
  fetch('/report', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, name, rtt: clock.rtt, offset: clock.offset, frameMs, dropped, userOffset, w: W, h: H }),
  }).catch(() => {});
}, 2000);
