#!/usr/bin/env node
// Independence smoke (W84, AH-C2 section 6 "mandatory independence test", Phase 1 skeleton; plan in the Clinic repo:
// _docs/architecture-hardening/AH-C2_BUSINESS_INDEPENDENCE_TEST_PLAN_2026-12-24.md, scenario IND-01 plus the IND-02/IND-03 core).
//   SMOKE_DATABASE_URL=postgresql://.../<own empty database, migrations applied>  node scripts/independence-smoke.mjs [--report out.json]
// It proves the provider service boots, stays ready and answers (health, onboarding write and replay, signed port call, fail-closed degraded handle)
// while the Marketplace is UNREACHABLE: its host does not resolve, its default local port has no listener, no marketplace database or credential exists in this
// environment. Any hidden dependency then fails loudly in scripts/smoke.mjs, which runs unchanged. Synthetic data only, no cloud call, no secret, no new dependency.
import { spawn } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { connect } from 'node:net';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const report = process.argv.includes('--report') ? process.argv[process.argv.indexOf('--report') + 1] : path.join(ROOT, 'reports', 'independence-smoke.json');
const DB = process.env.SMOKE_DATABASE_URL;
if (!DB) { console.error('independence-smoke: SMOKE_DATABASE_URL is required (an empty database with the migrations applied, never a shared one)'); process.exit(2); }

// RFC 2606 reserves .invalid: it can never resolve, so a call to this host fails with ENOTFOUND wherever it runs.
// Phase 1 skeleton, partial IND-01/02/03 only: the host pre-check below is true by construction (the real isolation is the env override passed to the child), and there is no tripwire or hit counter yet.
const MARKETPLACE_HOST = 'marketplace.kiorly.invalid';
const MARKETPLACE_URL = `http://${MARKETPLACE_HOST}:4000`;
const DEFAULT_PEER_PORT = 4010; // SEPARATION_PEER_MARKETPLACE_URL in .env.example: nothing may listen there during this run

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail: ok ? '' : String(detail).slice(0, 300) }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${detail}`}`); };

// 1. The marketplace host cannot be resolved (negative control for "the network says no").
let resolved = null;
try { resolved = await lookup(MARKETPLACE_HOST); } catch { /* expected */ }
check('marketplace host does not resolve', resolved === null, JSON.stringify(resolved));

// 2. Nothing listens on the default marketplace peer port of the env template (a running local Marketplace would make this fail loudly).
const listening = await new Promise((resolve) => {
  const s = connect({ host: '127.0.0.1', port: DEFAULT_PEER_PORT }); s.setTimeout(1500);
  s.once('connect', () => { s.destroy(); resolve(true); }); s.once('error', () => resolve(false)); s.once('timeout', () => { s.destroy(); resolve(false); });
});
check(`nothing listens on the default marketplace peer port ${DEFAULT_PEER_PORT}`, !listening);

// 3. The database under test is the provider's own: no marketplace database name, and no marketplace database variable or value in the environment (heuristic key and value patterns, not proof).
let dbName = '';
try { dbName = decodeURIComponent(new URL(DB).pathname.replace(/^\//, '')); } catch { /* reported below */ }
check('database under test is not a marketplace database', dbName !== '' && !/marketplace/i.test(dbName), dbName || 'unparseable SMOKE_DATABASE_URL');
const leaks = Object.entries(process.env).filter(([k, v]) => /marketplace.*(database|db|password|secret|pg|postgres)/i.test(k) || /kiorly_marketplace/i.test(String(v)));
check('no marketplace database name or credential key in the environment (heuristic)', leaks.length === 0, leaks.map(([k]) => k).join(', '));

// 4. The unchanged boot smoke, with every marketplace peer pointed at the unreachable host and no control plane.
const env = { ...process.env, SEPARATION_PEER_MARKETPLACE_URL: MARKETPLACE_URL, KIORLY_CONTROL_PLANE_URL: '', KIORLY_FLAGS_URL: '' };
const smoke = await new Promise((resolve) => {
  const p = spawn(process.execPath, [path.join(ROOT, 'scripts', 'smoke.mjs')], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; p.stdout.on('data', (d) => { out += d; process.stdout.write(d); }); p.stderr.on('data', (d) => { out += d; process.stderr.write(d); });
  p.on('exit', (code) => resolve({ code, out }));
});
check('boot smoke passes with the Marketplace unreachable (health, onboarding, signed port, fail-closed handle)', smoke.code === 0 && /smoke: PASSED/.test(smoke.out), `exit ${smoke.code}`);
const okLines = (smoke.out.match(/^ok {2}/gm) ?? []).length;
check('boot smoke exercised at least 12 checks (guards against an emptied smoke)', okLines >= 12, `${okLines} ok lines`);

const failed = results.filter((r) => !r.ok);
mkdirSync(path.dirname(report), { recursive: true });
writeFileSync(report, JSON.stringify({ scenario: 'IND-01/02/03-skeleton', marketplaceHost: MARKETPLACE_HOST, passed: failed.length === 0, results }, null, 2));
console.log(failed.length ? `independence-smoke: FAILED (${failed.length})` : 'independence-smoke: PASSED');
process.exit(failed.length ? 1 : 0);
