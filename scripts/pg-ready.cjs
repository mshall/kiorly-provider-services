'use strict';
// Bounded Postgres readiness check for the integration suite (CI service container, local container, and jest's globalSetup share this one file).
//
//   node scripts/pg-ready.cjs                 # uses KX_TEST_ADMIN_URL (default postgresql://postgres:postgres@127.0.0.1:5433/postgres)
//   PG_READY_TIMEOUT_MS=90000 node scripts/pg-ready.cjs
//
// What it replaces: nothing waited for the server to ANSWER (the service container's `pg_isready` health check only proves the socket is open), and when the first
// connection failed the only message was jest's "Got error running globalSetup ... npx prisma7 migrate deploy" with stdio ignored. This waits until a real login +
// `SELECT 1` succeeds, retries only connection-level failures (refused, reset, starting up, timeout) inside a hard deadline, never retries an authentication or
// configuration error, and on failure prints the target (password masked), every distinct error with its code, how many attempts ran and how long they took.
//
// It also refuses a configuration the platform test kit cannot honour: the kit creates the throw-away database through KX_TEST_ADMIN_URL but connects the tests to a
// URL whose host and port are fixed (127.0.0.1:5433) unless TEST_DATABASE_URL is set, so an admin URL on another port silently splits "where the database is created"
// from "where the tests connect".

const DEFAULT_ADMIN = 'postgresql://postgres:postgres@127.0.0.1:5433/postgres';
const FIXED_TEST_HOSTPORT = '127.0.0.1:5433';
// Errors that mean "the server is not ready yet" (worth another bounded attempt). Anything else (28P01 bad password, 3D000 no such database, ENOTFOUND, ...) is a configuration error.
const TRANSIENT = /ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE|EAI_AGAIN|Connection terminated|timeout|starting up|shutting down|recovery|the database system is/i;
const TRANSIENT_PG_CODES = new Set(['57P03', '57P01', '08006', '08001', '08004', '53300']);

/** `postgresql://user:***@host:port/db` (never the password). */
function maskUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.password) u.password = '***';
    u.search = '';
    return u.toString();
  } catch {
    return '<unparseable url>';
  }
}

function hostPort(raw) {
  const u = new URL(raw);
  return `${u.hostname === 'localhost' ? '127.0.0.1' : u.hostname}:${u.port || '5432'}`;
}

/** Throws a precise message when the admin URL and the (fixed) test database address disagree. Pure: takes the environment. */
function assertConsistentTestDatabase(env = process.env) {
  if (env.TEST_DATABASE_URL) return { mode: 'external', testHostPort: hostPort(env.TEST_DATABASE_URL) };
  const admin = hostPort(env.KX_TEST_ADMIN_URL || DEFAULT_ADMIN);
  if (admin !== FIXED_TEST_HOSTPORT) {
    throw new Error(
      `integration database address mismatch: KX_TEST_ADMIN_URL points at ${admin} (the throw-away database would be created there) but the test kit connects the tests to ${FIXED_TEST_HOSTPORT} ` +
        `unless TEST_DATABASE_URL is set. Publish the container on ${FIXED_TEST_HOSTPORT} (docker run -p 127.0.0.1:5433:5432 ...) or set TEST_DATABASE_URL to the exact database and create it yourself.`,
    );
  }
  return { mode: 'own', testHostPort: FIXED_TEST_HOSTPORT };
}

const isTransient = (e) => TRANSIENT_PG_CODES.has(e && e.code) || TRANSIENT.test(`${e && e.code} ${e && e.message}`);

/**
 * Resolves with { attempts, elapsedMs } once a login + SELECT 1 succeeds. Rejects with a diagnostic Error when the deadline passes or a non-transient error occurs.
 * Injectable (connect, sleep, now) so the policy is unit-tested without a server.
 */
async function waitForPostgres(o = {}) {
  const url = o.url || process.env.KX_TEST_ADMIN_URL || DEFAULT_ADMIN;
  const timeoutMs = o.timeoutMs ?? Number(process.env.PG_READY_TIMEOUT_MS || 60000);
  const intervalMs = o.intervalMs ?? 500;
  const attemptTimeoutMs = o.attemptTimeoutMs ?? 3000;
  const now = o.now || Date.now;
  const sleep = o.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const log = o.log || ((m) => process.stderr.write(`${m}\n`));
  const probe = o.probe || (async () => {
    const { Client } = require('pg');
    const c = new Client({ connectionString: url, connectionTimeoutMillis: attemptTimeoutMs });
    try {
      await c.connect();
      await c.query('SELECT 1');
    } finally {
      await c.end().catch(() => undefined);
    }
  });
  const started = now();
  const seen = new Map(); // distinct error text -> first attempt number, count
  let attempts = 0;
  for (;;) {
    attempts++;
    try {
      await probe();
      if (attempts > 1) log(`[pg-ready] ${maskUrl(url)} answered on attempt ${attempts} after ${now() - started} ms`);
      return { attempts, elapsedMs: now() - started };
    } catch (e) {
      const key = `${e.code || 'ERR'}: ${String(e.message || e).split('\n')[0]}`;
      const prev = seen.get(key);
      seen.set(key, { first: prev ? prev.first : attempts, count: (prev ? prev.count : 0) + 1 });
      const elapsed = now() - started;
      const report = () => [...seen].map(([k, v]) => `  - ${k} (first at attempt ${v.first}, ${v.count}x)`).join('\n');
      if (!isTransient(e)) {
        throw new Error(`Postgres at ${maskUrl(url)} refused with a non-retryable error after ${attempts} attempt(s), ${elapsed} ms:\n${report()}\nThis is a configuration error (credentials, database name, host); retrying cannot fix it.`);
      }
      if (elapsed + intervalMs > timeoutMs) {
        throw new Error(`Postgres at ${maskUrl(url)} did not answer SELECT 1 within ${timeoutMs} ms (${attempts} attempt(s), ${elapsed} ms, per-attempt limit ${attemptTimeoutMs} ms):\n${report()}\nCheck that the service container is running and healthy and that the port is published (CI: services.postgres.ports; local: docker run -p 127.0.0.1:5433:5432).`);
      }
      await sleep(intervalMs);
    }
  }
}

/**
 * Server-side evidence for the next "timeout exceeded when trying to connect": a client-side timeout cannot say whether the SERVER was slow to start a session. With these settings the server
 * log (CI prints service container logs at the end of the job) carries one line per connection with its fork/auth/setup durations (PostgreSQL 18+; plain `on` before), every lock wait,
 * and every statement over 2 s. Logging only, applied to the throw-away CI server; no behavioural setting changes.
 */
async function enableServerDiagnostics(url, log = (m) => process.stdout.write(`${m}\n`)) {
  const { Client } = require('pg');
  const c = new Client({ connectionString: url, connectionTimeoutMillis: 5000 });
  await c.connect();
  try {
    const major = Number((await c.query('SHOW server_version_num')).rows[0].server_version_num) >= 180000;
    await c.query(`ALTER SYSTEM SET log_connections = '${major ? 'setup_durations' : 'on'}'`);
    await c.query('ALTER SYSTEM SET log_lock_waits = on');
    await c.query("ALTER SYSTEM SET log_min_duration_statement = '2s'");
    await c.query('SELECT pg_reload_conf()');
    log(`[pg-ready] server diagnostics on (log_connections=${major ? 'setup_durations' : 'on'}, log_lock_waits, log_min_duration_statement=2s)`);
  } finally {
    await c.end().catch(() => undefined);
  }
}

module.exports = { waitForPostgres, assertConsistentTestDatabase, enableServerDiagnostics, maskUrl, isTransient, DEFAULT_ADMIN };

if (require.main === module) {
  (async () => {
    const c = assertConsistentTestDatabase();
    const r = await waitForPostgres({ log: (m) => process.stdout.write(`${m}\n`) });
    process.stdout.write(`[pg-ready] ${maskUrl(process.env.KX_TEST_ADMIN_URL || DEFAULT_ADMIN)} ready (${r.attempts} attempt(s), ${r.elapsedMs} ms; tests connect to ${c.testHostPort}, ${c.mode} database)\n`);
    if (process.argv.includes('--server-diagnostics')) await enableServerDiagnostics(process.env.KX_TEST_ADMIN_URL || DEFAULT_ADMIN);
  })().catch((e) => {
    process.stderr.write(`::error::${String(e.message).split('\n')[0]}\n${e.message}\n`);
    process.exit(1);
  });
}
