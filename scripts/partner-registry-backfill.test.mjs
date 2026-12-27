// F-01 / D10 backfill tests. Unit tests always run. The database tests run when PARTNER_BACKFILL_TEST_PG is set to an ADMIN url of a throwaway Postgres
// (they create and remove their own two databases). Synthetic rows and a synthetic key only. FIXTURE_TESTED.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { classifyRows, decryptsUnder, differingColumns, main, registryDigest, COLUMNS } from './partner-registry-backfill.mjs';

const KEY = randomBytes(32).toString('base64');
const enc = (plain, keyB64 = KEY) => { const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', Buffer.from(keyB64, 'base64'), iv); const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]); return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.'); };
const CS = enc('cs'); const WS = enc('ws'); // fixed ciphertexts: encryption is randomised, equal rows must share them
const row = (o = {}) => ({ id: 'pr_pharmacy_a', kind: 'PHARMACY', name: 'Synthetic Pharmacy', baseUrl: 'https://p.example.test', clientKey: 'ck_a', clientSecretEnc: CS, webhookSecretEnc: WS, active: true, labRegistrationId: null, createdAt: '2026-12-25 10:00:00', updatedAt: '2026-12-25 10:00:00', ...o });

test('classify: missing rows insert, identical rows are SAME, a changed row is a CONFLICT naming columns only, a taken client key is a KEY_CONFLICT', () => {
  const a = row(); const b = row({ id: 'pr_lab_b', kind: 'LAB', clientKey: 'ck_b' });
  assert.deepEqual(classifyRows([a, b], []).counts, { INSERT: 2, SAME: 0, CONFLICT: 0, KEY_CONFLICT: 0 });
  assert.deepEqual(classifyRows([a, b], [a]).counts, { INSERT: 1, SAME: 1, CONFLICT: 0, KEY_CONFLICT: 0 });
  const changed = classifyRows([a], [row({ webhookSecretEnc: enc('other'), name: 'Renamed' })]);
  assert.equal(changed.rows[0].outcome, 'CONFLICT'); assert.deepEqual(changed.rows[0].columns, ['name', 'webhookSecretEnc']);
  assert.ok(!JSON.stringify(changed).includes('v1.'), 'a ciphertext never appears in the plan');
  const key = classifyRows([row({ id: 'pr_other' })], [a]);
  assert.equal(key.rows[0].outcome, 'KEY_CONFLICT');
  assert.deepEqual(differingColumns(a, a), []);
  assert.deepEqual(COLUMNS.slice(0, 2), ['id', 'kind']);
});

test('digest: order independent, sensitive to key, active flag and ciphertext, never contains a ciphertext', () => {
  const a = row(); const b = row({ id: 'pr_lab_b', clientKey: 'ck_b' });
  assert.equal(registryDigest([a, b]), registryDigest([b, a]));
  assert.notEqual(registryDigest([a]), registryDigest([row({ active: false })]));
  assert.notEqual(registryDigest([a]), registryDigest([row({ clientSecretEnc: enc('cs2') })]));
  assert.match(registryDigest([a]), /^[0-9a-f]{64}$/);
});

test('decryptsUnder: right key yes, other key no, garbage no', () => {
  const e = enc('x');
  assert.equal(decryptsUnder(e, KEY), true);
  assert.equal(decryptsUnder(e, randomBytes(32).toString('base64')), false);
  assert.equal(decryptsUnder('not-a-ciphertext', KEY), false);
  assert.equal(decryptsUnder('', KEY), false);
});

test('main: usage, missing input, shared database is a no-op, --apply refuses outside TEST (no connection is made)', async () => {
  const out = []; const log = (s) => out.push(s);
  assert.equal(await main([], {}, log), 2);
  assert.equal(await main(['plan'], {}, log), 2);
  const same = { SOURCE_DATABASE_URL: 'postgresql://u:p@127.0.0.1:1/shared', DATABASE_URL: 'postgresql://u:p@127.0.0.1:1/shared' };
  assert.equal(await main(['run', '--apply'], { ...same }, log), 0);
  assert.match(out.at(-1), /SHARED_DATABASE/);
  assert.ok(!out.join('\n').includes('u:p'), 'no connection string is printed');
  const diff = { SOURCE_DATABASE_URL: 'postgresql://u:p@127.0.0.1:1/a', DATABASE_URL: 'postgresql://u:p@127.0.0.1:1/b' };
  assert.equal(await main(['run', '--apply'], { ...diff }, log), 4);
  assert.match(out.at(-1), /KX_ENV=test/);
});

const ADMIN = process.env.PARTNER_BACKFILL_TEST_PG;
const dbTest = ADMIN ? test : test.skip;
dbTest('database: dry-run writes nothing, apply inserts once and is idempotent, conflicts and undecryptable rows write nothing, verify detects drift', async () => {
  const { default: pg } = await import('pg');
  const admin = new pg.Client({ connectionString: ADMIN }); await admin.connect();
  const stamp = `${process.pid}_${Date.now().toString(36)}`; const A = `pr_src_${stamp}`; const B = `pr_dst_${stamp}`;
  const urlOf = (db) => { const u = new URL(ADMIN); u.pathname = `/${db}`; return u.toString(); };
  await admin.query(`CREATE DATABASE "${A}"`); await admin.query(`CREATE DATABASE "${B}"`);
  const ddl = `CREATE TABLE "PartnerRegistration" ("id" TEXT PRIMARY KEY, "kind" TEXT NOT NULL, "name" TEXT NOT NULL, "baseUrl" TEXT NOT NULL, "clientKey" TEXT NOT NULL UNIQUE, "clientSecretEnc" TEXT NOT NULL, "webhookSecretEnc" TEXT NOT NULL, "active" BOOLEAN NOT NULL DEFAULT true, "labRegistrationId" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL)`;
  const src = new pg.Client({ connectionString: urlOf(A) }); const dst = new pg.Client({ connectionString: urlOf(B) });
  await src.connect(); await dst.connect();
  try {
    await src.query(ddl); await dst.query(ddl);
    const ins = (c, r) => c.query(`INSERT INTO "PartnerRegistration" (${COLUMNS.map((x) => `"${x}"`).join(',')}) VALUES (${COLUMNS.map((_, i) => `$${i + 1}`).join(',')})`, COLUMNS.map((x) => r[x]));
    const rows = [row(), row({ id: 'pr_lab_b', kind: 'LAB', clientKey: 'ck_b', active: false }), row({ id: 'pr_nurse_c', kind: 'LAB_NURSE', clientKey: 'ck_c', webhookSecretEnc: '', labRegistrationId: 'pr_lab_b' })];
    for (const r of rows) await ins(src, r);
    const env = { SOURCE_DATABASE_URL: urlOf(A), DATABASE_URL: urlOf(B), KX_ENV: 'test', FIELD_ENCRYPTION_KEY: KEY };
    const out = []; const log = (s) => out.push(JSON.parse(s)); const count = async () => Number((await dst.query('SELECT count(*) FROM "PartnerRegistration"')).rows[0].count);
    assert.equal(await main(['plan'], env, log), 0); assert.equal(out.at(-1).counts.INSERT, 3); assert.equal(await count(), 0);          // dry-run writes nothing
    assert.equal(await main(['run'], env, log), 0); assert.equal(out.at(-1).dryRun, true); assert.equal(await count(), 0);               // run without --apply is a dry-run
    assert.equal(await main(['run', '--apply'], env, log), 0); assert.equal(out.at(-1).inserted, 3); assert.equal(await count(), 3);
    assert.equal(await main(['run', '--apply'], env, log), 0); assert.equal(out.at(-1).status, 'UP_TO_DATE'); assert.equal(out.at(-1).inserted, 0); assert.equal(await count(), 3); // idempotent
    assert.equal(await main(['verify'], env, log), 0); assert.equal(out.at(-1).status, 'VERIFIED');
    // a target row that differs is a conflict: reported, never overwritten, and a mixed batch writes nothing
    await dst.query(`UPDATE "PartnerRegistration" SET "webhookSecretEnc" = $1 WHERE "id" = 'pr_pharmacy_a'`, [enc('tampered')]);
    await ins(src, row({ id: 'pr_new_d', clientKey: 'ck_d' }));
    assert.equal(await main(['run', '--apply'], env, log), 3); assert.equal(out.at(-1).applied, 0); assert.deepEqual(out.at(-1).rows.map((r) => r.id), ['pr_pharmacy_a']);
    assert.equal(await count(), 3);
    assert.equal(await main(['verify'], env, log), 5); assert.equal(out.at(-1).status, 'MISMATCH');
    // a new row whose client key another id already holds is a KEY_CONFLICT
    await dst.query(`UPDATE "PartnerRegistration" SET "webhookSecretEnc" = $1 WHERE "id" = 'pr_pharmacy_a'`, [rows[0].webhookSecretEnc]);
    await ins(dst, row({ id: 'pr_holder', clientKey: 'ck_e' })); await ins(src, row({ id: 'pr_dup_key', clientKey: 'ck_e' }));
    assert.equal(await main(['plan'], env, log), 3); assert.ok(out.at(-1).rows.some((r) => r.outcome === 'KEY_CONFLICT'));
    await src.query(`DELETE FROM "PartnerRegistration" WHERE "id" = 'pr_dup_key'`); await dst.query(`DELETE FROM "PartnerRegistration" WHERE "id" = 'pr_holder'`);
    // ciphertext this service's key cannot open is refused before any write
    assert.equal(await main(['run', '--apply'], { ...env, FIELD_ENCRYPTION_KEY: randomBytes(32).toString('base64') }, log), 4); assert.equal(out.at(-1).status, 'UNDECRYPTABLE'); assert.equal(await count(), 3);
    assert.equal(await main(['run', '--apply'], env, log), 0); assert.equal(out.at(-1).inserted, 1); assert.equal(await count(), 4);
    assert.equal(await main(['verify'], env, log), 0);
  } finally {
    await src.end(); await dst.end();
    await admin.query(`DROP DATABASE IF EXISTS "${A}" WITH (FORCE)`); await admin.query(`DROP DATABASE IF EXISTS "${B}" WITH (FORCE)`); await admin.end();
  }
});
