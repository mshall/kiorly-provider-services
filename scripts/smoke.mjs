#!/usr/bin/env node
// Boot smoke for the provider service (CI job `boot-smoke`; also runnable locally). Synthetic data only, no external network.
//   SMOKE_DATABASE_URL=postgresql://.../empty_db  (migrations already applied: `npx prisma migrate deploy` in apps/api)  node scripts/smoke.mjs
// It starts apps/api/dist/main.js as its own process against its own database and proves:
//   1. /health/live, /health/ready (database up) and /health/service (the service reports itself independent, marketplace handles degraded fail-closed);
//   2. one provider onboarding write and read on synthetic data (create an application with an Idempotency-Key, replay it, read it back) through the real auth guard
//      (the identity provider is a local stub that serves a throwaway signing key);
//   3. one signed service port call at the HTTP boundary: a stub "marketplace" signs a provider-directory request with the pair secret and the service answers;
//      a wrong secret is refused with 401 and a replayed nonce with 409; an op that needs a marketplace handle answers 503 (fail closed) while the peer is absent.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(ROOT, 'apps/api/package.json'));
const { SignJWT, generateKeyPair, exportJWK } = await import(require.resolve('jose'));
const { signKiorlyRequest, KIORLY_HEADERS } = require('@kiorly/contracts');

const DB = process.env.SMOKE_DATABASE_URL;
if (!DB) { console.error('smoke: SMOKE_DATABASE_URL is required (an empty database with the migrations applied)'); process.exit(2); }
const PORT = Number(process.env.SMOKE_PORT ?? 4021);
const BASE = `http://127.0.0.1:${PORT}/api/v1`;
const SECRET = randomBytes(24).toString('hex'); // 48 chars, throwaway
const AUD = 'kiorly-api';
const RUN = randomBytes(4).toString('hex'); // a re-run against the same database creates a new synthetic organisation
let failures = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${detail}`}`); if (!ok) failures += 1; };

// Identity provider stub: the service verifies bearer tokens against `${issuer}/jwks`.
const { privateKey, publicKey } = await generateKeyPair('RS256');
const jwk = { ...(await exportJWK(publicKey)), kid: 'smoke-key', alg: 'RS256', use: 'sig' };
const idp = createServer((req, res) => { if (req.url === '/jwks') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ keys: [jwk] })); } else { res.statusCode = 404; res.end(); } });
await new Promise((r) => idp.listen(0, '127.0.0.1', r));
const issuer = `http://127.0.0.1:${idp.address().port}`;
const token = await new SignJWT({ kx_roles: ['ops_admin'], name: 'Synthetic Operator', locale: 'en' })
  .setProtectedHeader({ alg: 'RS256', kid: 'smoke-key' }).setIssuer(issuer).setAudience(AUD).setSubject('sub_smoke_ops').setIssuedAt().setExpirationTime('10m').sign(privateKey);

const child = spawn(process.execPath, ['apps/api/dist/main.js'], {
  cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, DATABASE_URL: DB, PORT: String(PORT), JOBS_ENABLED: 'false', PSP_MODE: 'sandbox-fake', OIDC_ISSUER: issuer, OIDC_AUDIENCE: AUD,
    SEPARATION_PORT_PROVIDER_DIRECTORY_SERVE: 'true', SEPARATION_PORT_SECRET: SECRET },
});
let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
let exited = null; child.on('exit', (code) => { exited = code; });
const stop = async () => { if (exited === null) { child.kill('SIGTERM'); await new Promise((r) => setTimeout(r, 1500)); if (exited === null) child.kill('SIGKILL'); } idp.close(); };

const get = async (p, headers = {}) => { const r = await fetch(`${BASE}${p}`, { headers }); return { status: r.status, body: await r.json().catch(() => null) }; };
const post = async (p, body, headers = {}) => { const r = await fetch(`${BASE}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };

try {
  const deadline = Date.now() + 120_000;
  let ready = false;
  while (Date.now() < deadline && exited === null) { try { if ((await fetch(`${BASE}/health/live`)).ok) { ready = true; break; } } catch { /* not listening yet */ } await new Promise((r) => setTimeout(r, 500)); }
  check('service listens (own process, own database)', ready, exited !== null ? `exited with ${exited}` : 'timeout');
  if (!ready) throw new Error('not started');

  check('GET /health/live', (await get('/health/live')).body?.status === 'ok');
  const rd = await get('/health/ready');
  check('GET /health/ready (database up)', rd.status === 200 && rd.body?.db === 'up', JSON.stringify(rd.body)?.slice(0, 200));
  const sv = await get('/health/service');
  check('GET /health/service: independent, marketplace handles degraded fail-closed', sv.body?.service === 'provider' && sv.body?.independentReadiness === true && Array.isArray(sv.body?.degradedHandles) && sv.body.degradedHandles.length > 0, JSON.stringify(sv.body)?.slice(0, 200));

  const auth = { Authorization: `Bearer ${token}` };
  check('onboarding: no token is refused', (await post('/provider-applications', {}, { 'Idempotency-Key': 'smoke-0' })).status === 401);
  const payload = { orgRef: `org_smoke_${RUN}`, market: 'EG', verticals: ['PHARMACY'], organizationType: 'SINGLE_BRANCH', operatingMode: 'KIORLY_MARKETPLACE' };
  const created = await post('/provider-applications', payload, { ...auth, 'Idempotency-Key': `smoke-create-${RUN}` });
  check('onboarding write: create application (201, DRAFT)', created.status === 201 && created.body?.status === 'DRAFT' && /^pap_/.test(created.body?.applicationId ?? ''), `${created.status} ${JSON.stringify(created.body)?.slice(0, 200)}`);
  const id = created.body?.applicationId;
  const replay = await post('/provider-applications', payload, { ...auth, 'Idempotency-Key': `smoke-create-${RUN}` });
  check('onboarding write: same Idempotency-Key replays the same application (200)', replay.status === 200 && replay.body?.applicationId === id);
  const read = await get(`/provider-applications/${id}`, auth);
  check('onboarding read: application comes back with its task pack', read.status === 200 && read.body?.applicationId === id && read.body?.market === 'EG' && Array.isArray(read.body?.tasks) && read.body.tasks.length > 0);

  // Signed port call, stub marketplace side. The service must answer 200 for a valid signature and refuse everything else.
  const call = async (secret, op, body, nonce) => {
    const p = `/api/v1/internal/ports/provider-directory/${op}`; const raw = JSON.stringify(body);
    const s = signKiorlyRequest({ clientKey: 'svc:marketplace', clientSecret: secret, method: 'POST', path: p, body: raw, nonce });
    const headers = { ...s.headers, 'content-type': 'application/json' }; delete headers[KIORLY_HEADERS.clientSecret];
    const r = await fetch(`http://127.0.0.1:${PORT}${p}`, { method: 'POST', headers, body: raw }); return { status: r.status, body: await r.json().catch(() => null), nonce: s.nonce };
  };
  const known = await call(SECRET, 'getProvider', { id: 'prov_smoke_unknown' });
  check('signed port call provider-directory.getProvider: signature accepted, handler ran (404 for an unknown synthetic id, never 401)', known.status === 404, `${known.status} ${JSON.stringify(known.body)?.slice(0, 160)}`);
  const degraded = await call(SECRET, 'search', {});
  check('graceful degradation: search needs the marketplace availability handle, answers 503 MARKETPLACE_HANDLE_UNAVAILABLE (fail closed, not open)', degraded.status === 503 && degraded.body?.code === 'MARKETPLACE_HANDLE_UNAVAILABLE', `${degraded.status} ${JSON.stringify(degraded.body)?.slice(0, 160)}`);
  check('signed port call with a wrong secret: 401', (await call(randomBytes(24).toString('hex'), 'search', {})).status === 401);
  const fixed = randomBytes(8).toString('hex'); await call(SECRET, 'search', {}, fixed);
  check('signed port call replaying a nonce: 409', (await call(SECRET, 'search', {}, fixed)).status === 409);
  const unsigned = await fetch(`http://127.0.0.1:${PORT}/api/v1/internal/ports/booking/hold`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  check('a port that is not served answers 404 (booking is off here)', unsigned.status === 404);
  check('no unexpected error lines in the service log', !/\b(ERROR|FATAL)\b/.test(log.replace(/\u001b\[[0-9;]*m/g, '')), log.split('\n').filter((l) => /ERROR|FATAL/.test(l)).slice(0, 3).join(' | '));
} catch (e) {
  check('smoke run', false, String(e?.message ?? e));
  console.log(log.split('\n').slice(-25).join('\n'));
} finally { await stop(); }
console.log(failures ? `smoke: FAILED (${failures})` : 'smoke: PASSED');
process.exit(failures ? 1 : 0);
