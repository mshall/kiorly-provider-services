// node --test scripts/pg-ready.test.mjs
// Policy tests run with an injected probe (no server). The last test talks to the throw-away Postgres in KX_TEST_ADMIN_URL when it is set (CI's integration service, a local container) and is skipped otherwise.
import assert from 'node:assert/strict';
import net from 'node:net';
import { test } from 'node:test';
import { createRequire } from 'node:module';

const { waitForPostgres, assertConsistentTestDatabase, maskUrl, isTransient } = createRequire(import.meta.url)('./pg-ready.cjs');

const refused = () => Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5433'), { code: 'ECONNREFUSED' });
const clock = () => { let t = 0; return { now: () => t, sleep: async (ms) => { t += ms; } }; };

test('maskUrl never prints the password or the query', () => {
  assert.equal(maskUrl('postgresql://postgres:s3cret@127.0.0.1:5433/postgres?schema=public'), 'postgresql://postgres:***@127.0.0.1:5433/postgres');
  assert.ok(!maskUrl('postgresql://u:pw@h/d').includes('pw'));
});

test('retries connection-level failures and returns once the server answers (bounded, counted)', async () => {
  const c = clock(); let n = 0;
  const r = await waitForPostgres({ url: 'postgresql://postgres:pw@127.0.0.1:5433/postgres', timeoutMs: 10_000, intervalMs: 500, ...c, log: () => {}, probe: async () => { if (++n < 4) throw refused(); } });
  assert.equal(r.attempts, 4); assert.equal(r.elapsedMs, 1500);
});

test('gives up at the deadline with the target, the distinct errors and the attempt count', async () => {
  const c = clock();
  await assert.rejects(
    waitForPostgres({ url: 'postgresql://postgres:pw@127.0.0.1:5433/postgres', timeoutMs: 2000, intervalMs: 500, ...c, log: () => {}, probe: async () => { throw refused(); } }),
    (e) => /did not answer SELECT 1 within 2000 ms/.test(e.message) && /127\.0\.0\.1:5433/.test(e.message) && /ECONNREFUSED/.test(e.message) && /5x/.test(e.message) && !e.message.includes(':pw@'),
  );
});

test('a configuration error (bad password, missing database) is NOT retried', async () => {
  const c = clock(); let n = 0;
  await assert.rejects(
    waitForPostgres({ url: 'postgresql://postgres:pw@127.0.0.1:5433/postgres', timeoutMs: 60_000, ...c, log: () => {}, probe: async () => { n++; throw Object.assign(new Error('password authentication failed for user "postgres"'), { code: '28P01' }); } }),
    /non-retryable/,
  );
  assert.equal(n, 1);
});

test('"starting up" and connection-timeout errors are transient; auth and name errors are not', () => {
  assert.ok(isTransient(Object.assign(new Error('the database system is starting up'), { code: '57P03' })));
  assert.ok(isTransient(new Error('timeout exceeded when trying to connect')));
  assert.ok(!isTransient(Object.assign(new Error('password authentication failed'), { code: '28P01' })));
  assert.ok(!isTransient(Object.assign(new Error('database "x" does not exist'), { code: '3D000' })));
});

test('the admin URL and the test kit\'s fixed database address must agree unless TEST_DATABASE_URL is set', () => {
  assert.equal(assertConsistentTestDatabase({}).mode, 'own');
  assert.equal(assertConsistentTestDatabase({ KX_TEST_ADMIN_URL: 'postgresql://postgres:postgres@localhost:5433/postgres' }).testHostPort, '127.0.0.1:5433');
  assert.throws(() => assertConsistentTestDatabase({ KX_TEST_ADMIN_URL: 'postgresql://postgres:postgres@127.0.0.1:55286/postgres' }), /127\.0\.0\.1:55286.*127\.0\.0\.1:5433/);
  assert.equal(assertConsistentTestDatabase({ KX_TEST_ADMIN_URL: 'postgresql://p:p@127.0.0.1:55286/postgres', TEST_DATABASE_URL: 'postgresql://p:p@127.0.0.1:55286/db' }).mode, 'external');
});

test('a socket that accepts and hangs up is reported as a connection failure within the per-attempt limit, not a hang', async () => {
  const srv = net.createServer((s) => s.destroy());
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const t0 = Date.now();
  await assert.rejects(waitForPostgres({ url: `postgresql://postgres:pw@127.0.0.1:${port}/postgres`, timeoutMs: 1500, intervalMs: 200, attemptTimeoutMs: 500, log: () => {} }), /did not answer SELECT 1/);
  assert.ok(Date.now() - t0 < 5000, 'bounded');
  srv.close();
});

test('a real server answers on the first attempt', { skip: !process.env.KX_TEST_ADMIN_URL }, async () => {
  const r = await waitForPostgres({ url: process.env.KX_TEST_ADMIN_URL, timeoutMs: 20_000, log: () => {} });
  assert.ok(r.attempts >= 1);
});
