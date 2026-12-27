#!/usr/bin/env node
// faultproxy.mjs — local HTTP fault-injection reverse proxy for the provider-sites independence drills
// (w103 vertical dependency audit: FD-03, FD-08). Zero dependencies, loopback use only.
//   node scripts/faultproxy.mjs --listen 4100 --target http://127.0.0.1:4000 --mode pass
// Modes: pass | status:<code> | slow:<ms> | blackhole
// Control (always answers): GET /__faultproxy/health -> { mode, target }; POST /__faultproxy/mode?mode=x (or body {mode:x}).
import http from 'node:http';
import { URL } from 'node:url';

export function normaliseMode(mode) {
  if (mode === 'pass' || mode === 'blackhole') return mode;
  if (/^status:\d{3}$/.test(mode)) return mode;
  if (/^slow:\d+$/.test(mode)) return mode;
  throw new Error(`faultproxy: unknown mode ${mode}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createFaultProxy({ target, mode = 'pass' } = {}) {
  if (!target) throw new Error('faultproxy: target is required (http://host:port)');
  const targetUrl = new URL(target);
  let current = normaliseMode(mode);
  const sockets = new Set();
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://placeholder');
    if (u.pathname === '/__faultproxy/health') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ mode: current, target })); return; }
    if (u.pathname === '/__faultproxy/mode' && req.method === 'POST') {
      try {
        let m = u.searchParams.get('mode');
        if (!m) { let b = ''; for await (const c of req) b += c; m = JSON.parse(b || '{}').mode; }
        current = normaliseMode(String(m));
        res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ mode: current }));
      } catch (e) { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: String(e.message || e) })); }
      return;
    }
    if (current === 'blackhole') { req.on('close', () => {}); return; } // accept, never answer (client timeout/abort tests)
    if (current.startsWith('status:')) { res.writeHead(Number(current.slice(7)), { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: 'INJECTED_FAULT', mode: current })); return; }
    if (current.startsWith('slow:')) await sleep(Number(current.slice(5)));
    const up = http.request({ hostname: targetUrl.hostname, port: targetUrl.port || 80, path: req.url, method: req.method, headers: { ...req.headers, host: targetUrl.host } }, (ur) => { res.writeHead(ur.statusCode ?? 502, ur.headers); ur.pipe(res); });
    up.on('error', (e) => { if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: 'BAD_GATEWAY', detail: String(e.message || e) })); });
    req.pipe(up);
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  return {
    server,
    get mode() { return current; },
    setMode(m) { current = normaliseMode(m); return current; },
    listen(port = 0) { return new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => resolve(server.address().port)); }); },
    close() { for (const s of sockets) s.destroy(); return new Promise((r) => server.close(() => r())); },
  };
}

const isMain = process.argv[1] && process.argv[1].endsWith('faultproxy.mjs');
if (isMain) {
  const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
  const p = createFaultProxy({ target: arg('target'), mode: arg('mode', 'pass') });
  const port = await p.listen(Number(arg('listen', '4100')));
  console.log(`faultproxy: listening on http://127.0.0.1:${port} -> ${arg('target')} mode=${p.mode}`);
}
