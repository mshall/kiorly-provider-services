import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createFaultProxy } from './faultproxy.mjs';

function origin() { return new Promise((r) => { const s = http.createServer((q, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('origin-ok'); }); s.listen(0, '127.0.0.1', () => r(s)); }); }

test('faultproxy pass, status, slow, blackhole and the control endpoint', async () => {
  const o = await origin(); const op = o.address().port;
  const p = createFaultProxy({ target: `http://127.0.0.1:${op}` }); const port = await p.listen(0);
  const url = `http://127.0.0.1:${port}/x`;
  assert.equal(await (await fetch(url)).text(), 'origin-ok');
  p.setMode('status:503'); const r503 = await fetch(url); assert.equal(r503.status, 503);
  const ctl = await (await fetch(`http://127.0.0.1:${port}/__faultproxy/mode?mode=pass`, { method: 'POST' })).json(); assert.equal(ctl.mode, 'pass');
  p.setMode('slow:120'); const t0 = Date.now(); assert.equal((await fetch(url)).status, 200); assert.ok(Date.now() - t0 >= 110);
  p.setMode('blackhole'); await assert.rejects(fetch(url, { signal: AbortSignal.timeout(300) })); p.setMode('pass');
  await p.close(); o.close();
});
