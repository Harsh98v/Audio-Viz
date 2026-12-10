// Audio-Viz sync prototype server.
// Serves the pages, answers clock pings, and relays the leader's schedule to followers.
// Zero dependencies: needs only Node 18 or newer.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = Number(process.env.PORT) || 5180;
const PUBLIC = path.join(__dirname, 'public');

// Master clock: milliseconds since the server started, from a monotonic source.
const START = process.hrtime.bigint();
const now = () => Number(process.hrtime.bigint() - START) / 1e6;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};

// State the leader publishes (beat grid, scene). Followers get it on connect and on every change.
let state = { rev: 0, scene: 'pulse', grid: null, at: 0 };

const followers = new Map(); // id -> { res, slot, report, connectedAt }
const slotsById = new Map(); // id -> slot, kept across reconnects
const leaders = new Set();
let nextSlot = 0;

function isLocal(req) {
  const a = req.socket.remoteAddress || '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

// Virtual adapters (WSL, Hyper-V, VirtualBox, VMware, Docker) are not reachable from phones.
const VIRTUAL = /vEthernet|WSL|Hyper-V|VirtualBox|VMware|Docker|vboxnet|virbr|br-|veth|Loopback/i;

function lanUrls() {
  const real = [], virtual = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family !== 'IPv4' && i.family !== 4) continue;
      if (i.internal) continue;
      (VIRTUAL.test(name) ? virtual : real).push(`http://${i.address}:${PORT}/follower`);
    }
  }
  return real.length ? real : virtual;
}

function sse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function roster() {
  return [...followers.entries()].map(([id, f]) => ({ id, slot: f.slot, ...f.report }));
}

function broadcastRoster() {
  const count = followers.size;
  const slots = [...followers.values()].map((f) => f.slot).sort((a, b) => a - b);
  for (const f of followers.values()) sse(f.res, 'roster', { count, slots, slot: f.slot });
}

function readJson(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function serveStatic(res, pathname) {
  const routes = { '/': '/index.html', '/leader': '/leader.html', '/follower': '/follower.html', '/join': '/follower.html' };
  const rel = routes[pathname] || pathname;
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  // Clock ping: answered first and fast, so the round trip stays short.
  if (p === '/time') {
    const t = now();
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(`{"t":${t}}`);
    return;
  }

  if (p === '/events') {
    const role = url.searchParams.get('role');
    if (role === 'leader' && !isLocal(req)) { res.writeHead(403); res.end('Leader must run on this computer'); return; }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.socket.setNoDelay(true);
    res.write('retry: 1000\n\n');

    if (role === 'leader') {
      leaders.add(res);
      sse(res, 'info', { urls: lanUrls(), port: PORT });
      req.on('close', () => leaders.delete(res));
      return;
    }

    const id = (url.searchParams.get('id') || '').slice(0, 64) || Math.random().toString(36).slice(2);
    const old = followers.get(id);
    if (old) old.res.end();
    if (!slotsById.has(id)) slotsById.set(id, nextSlot++);
    const entry = { res, slot: slotsById.get(id), report: old ? old.report : {}, connectedAt: now() };
    followers.set(id, entry);
    sse(res, 'hello', { id, slot: entry.slot, serverTime: now() });
    sse(res, 'state', state);
    broadcastRoster();
    req.on('close', () => {
      if (followers.get(id) === entry) { followers.delete(id); broadcastRoster(); }
    });
    return;
  }

  if (p === '/state' && req.method === 'POST') {
    if (!isLocal(req)) { json(res, 403, { error: 'leader only' }); return; }
    try {
      const body = await readJson(req);
      state = { ...state, ...body, rev: state.rev + 1 };
      for (const f of followers.values()) sse(f.res, 'state', state);
      json(res, 200, { rev: state.rev });
    } catch (e) { json(res, 400, { error: String(e.message || e) }); }
    return;
  }

  // Live levels from the leader, relayed as-is: [t, bass, mid, treble].
  if (p === '/features' && req.method === 'POST') {
    if (!isLocal(req)) { json(res, 403, { error: 'leader only' }); return; }
    try {
      const f = await readJson(req, 1024);
      if (Array.isArray(f) && f.length === 4 && f.every((x) => typeof x === 'number')) {
        const line = `event: f\ndata: ${JSON.stringify(f)}\n\n`;
        for (const fl of followers.values()) fl.res.write(line);
      }
      res.writeHead(204); res.end();
    } catch { res.writeHead(400); res.end(); }
    return;
  }

  if (p === '/report' && req.method === 'POST') {
    try {
      const body = await readJson(req);
      const f = followers.get(String(body.id || ''));
      if (f) f.report = { ...body, seenAt: now() };
      json(res, 200, { ok: true });
    } catch (e) { json(res, 400, { error: String(e.message || e) }); }
    return;
  }

  if (p === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  if (req.method === 'GET') { serveStatic(res, p); return; }
  res.writeHead(405); res.end();
});

server.keepAliveTimeout = 65000;

// Leader dashboard gets the follower list once a second; all streams get a keep-alive.
setInterval(() => {
  const list = roster();
  for (const l of leaders) sse(l, 'followers', { list, serverTime: now() });
}, 1000);
setInterval(() => {
  for (const f of followers.values()) f.res.write(': ping\n\n');
  for (const l of leaders) l.write(': ping\n\n');
}, 15000);

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\nPort ${PORT} is already in use by another program.`);
    console.error('Pick another port, for example:');
    console.error(`  PowerShell:  $env:PORT=${PORT + 1}; node server.js`);
    console.error(`  cmd:         set PORT=${PORT + 1} && node server.js\n`);
  } else {
    console.error('Server error:', err.message);
  }
  process.exit(1);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\nAudio-Viz sync prototype running.`);
  console.log(`  Leader (open on this computer):  http://localhost:${PORT}/leader`);
  const urls = lanUrls();
  if (urls.length) {
    console.log(`  Followers (phones, TVs, laptops on the same Wi-Fi):`);
    for (const u of urls) console.log(`    ${u}`);
  } else {
    console.log('  No LAN address found. Followers can still open http://localhost:' + PORT + '/follower on this computer.');
  }
  console.log('\nPress Ctrl+C to stop.\n');
});
