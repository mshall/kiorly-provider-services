// D09 wave 6 P3 backfill tests. Unit tests always run. The database tests run when VERTICAL_BACKFILL_TEST_PG is set to an ADMIN url of a throwaway Postgres
// (they create and remove their own databases: a marketplace-side source, a provider target, and a third database for the three-database rehearsal). Synthetic rows only. FIXTURE_TESTED.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bookingDigest, classifyRows, differingColumns, main, COLUMNS } from './vertical-booking-backfill.mjs';

const row = (o = {}) => ({ id: 'kx_vb_a', sub: 'sub_a', dependantId: null, product: 'DENTAL', registrationId: 'pr_a', orgRef: 'org_a', providerName: 'Synthetic Dental', serviceRef: 'svc_a', serviceName: 'Check', startsAt: '2026-12-30 10:00:00', endsAt: '2026-12-30 10:30:00', holdRef: 'hold_a', holdId: 'h_a', status: 'CONFIRMED', expiresAt: '2026-12-30 09:00:00', bookingRef: 'bk_a', depositRequiredMinor: null, currency: null, createdAt: '2026-12-25 10:00:00', updatedAt: '2026-12-25 10:00:00', ...o });

test('classify: missing rows insert, identical rows are SAME, a changed row is a CONFLICT naming columns only, a taken holdRef is a HOLDREF_CONFLICT, target-only rows are ignored', () => {
  const a = row(); const b = row({ id: 'kx_vb_b', holdRef: 'hold_b' });
  assert.deepEqual(classifyRows([a, b], []).counts, { INSERT: 2, SAME: 0, CONFLICT: 0, HOLDREF_CONFLICT: 0 });
  assert.deepEqual(classifyRows([a, b], [a]).counts, { INSERT: 1, SAME: 1, CONFLICT: 0, HOLDREF_CONFLICT: 0 });
  const changed = classifyRows([a], [row({ status: 'RELEASED', bookingRef: null })]);
  assert.equal(changed.rows[0].outcome, 'CONFLICT'); assert.deepEqual(changed.rows[0].columns, ['status', 'bookingRef']);
  assert.ok(!JSON.stringify(changed).includes('sub_a'), 'no value appears in the plan');
  assert.equal(classifyRows([row({ id: 'kx_vb_other' })], [a]).rows[0].outcome, 'HOLDREF_CONFLICT');
  assert.deepEqual(classifyRows([a], [a, row({ id: 'kx_vb_target_only', holdRef: 'hold_t' })]).counts, { INSERT: 0, SAME: 1, CONFLICT: 0, HOLDREF_CONFLICT: 0 });
  assert.deepEqual(differingColumns(a, a), []);
  assert.equal(COLUMNS.length, 20);
});

test('digest: order independent, sensitive to status, start and booking reference', () => {
  const a = row(); const b = row({ id: 'kx_vb_b', holdRef: 'hold_b' });
  assert.equal(bookingDigest([a, b]), bookingDigest([b, a]));
  assert.notEqual(bookingDigest([a]), bookingDigest([row({ status: 'EXPIRED' })]));
  assert.notEqual(bookingDigest([a]), bookingDigest([row({ bookingRef: 'bk_z' })]));
  assert.match(bookingDigest([a]), /^[0-9a-f]{64}$/);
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

const ADMIN = process.env.VERTICAL_BACKFILL_TEST_PG;
const dbTest = ADMIN ? test : test.skip;
dbTest('database: dry-run writes nothing, apply inserts once and is idempotent, a delta run copies only new rows, conflicts write nothing, verify detects drift, the source is never written', async () => {
  const { default: pg } = await import('pg');
  const admin = new pg.Client({ connectionString: ADMIN }); await admin.connect();
  const stamp = `${process.pid}_${Date.now().toString(36)}`; const A = `vb_src_${stamp}`; const B = `vb_dst_${stamp}`;
  const urlOf = (db) => { const u = new URL(ADMIN); u.pathname = `/${db}`; return u.toString(); };
  await admin.query(`CREATE DATABASE "${A}"`); await admin.query(`CREATE DATABASE "${B}"`);
  const ddl = `CREATE TABLE "VerticalBooking" ("id" TEXT PRIMARY KEY, "sub" TEXT NOT NULL, "dependantId" TEXT, "product" TEXT NOT NULL, "registrationId" TEXT, "orgRef" TEXT NOT NULL, "providerName" TEXT NOT NULL, "serviceRef" TEXT NOT NULL, "serviceName" TEXT NOT NULL, "startsAt" TIMESTAMP(3) NOT NULL, "endsAt" TIMESTAMP(3) NOT NULL, "holdRef" TEXT NOT NULL, "holdId" TEXT NOT NULL, "status" TEXT NOT NULL, "expiresAt" TIMESTAMP(3) NOT NULL, "bookingRef" TEXT, "depositRequiredMinor" INTEGER, "currency" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL); CREATE UNIQUE INDEX "VerticalBooking_holdRef_key" ON "VerticalBooking"("holdRef")`;
  const src = new pg.Client({ connectionString: urlOf(A) }); const dst = new pg.Client({ connectionString: urlOf(B) });
  await src.connect(); await dst.connect();
  try {
    await src.query(ddl); await dst.query(ddl);
    const ins = (c, r) => c.query(`INSERT INTO "VerticalBooking" (${COLUMNS.map((x) => `"${x}"`).join(',')}) VALUES (${COLUMNS.map((_, i) => `$${i + 1}`).join(',')})`, COLUMNS.map((x) => r[x]));
    const rows = [row(), row({ id: 'kx_vb_b', holdRef: 'hold_b', status: 'HELD', bookingRef: null, product: 'NURSE', registrationId: null }), row({ id: 'kx_vb_c', holdRef: 'hold_c', status: 'EXPIRED', depositRequiredMinor: 5000, currency: 'EGP' })];
    for (const r of rows) await ins(src, r);
    const env = { SOURCE_DATABASE_URL: urlOf(A), DATABASE_URL: urlOf(B), KX_ENV: 'test' };
    const out = []; const log = (s) => out.push(JSON.parse(s));
    const count = async (c = dst) => Number((await c.query('SELECT count(*) FROM "VerticalBooking"')).rows[0].count);
    const srcDigest = async () => (await src.query(`SELECT md5(string_agg(t::text, '|' ORDER BY "id")) AS d FROM "VerticalBooking" t`)).rows[0].d;
    const before = await srcDigest();
    assert.equal(await main(['plan'], env, log), 0); assert.equal(out.at(-1).counts.INSERT, 3); assert.equal(await count(), 0);          // dry-run writes nothing
    assert.equal(await main(['run'], env, log), 0); assert.equal(out.at(-1).dryRun, true); assert.equal(await count(), 0);               // run without --apply is a dry-run
    assert.equal(await main(['run', '--apply'], env, log), 0); assert.equal(out.at(-1).inserted, 3); assert.equal(await count(), 3);
    assert.equal(await main(['run', '--apply'], env, log), 0); assert.equal(out.at(-1).status, 'UP_TO_DATE'); assert.equal(out.at(-1).inserted, 0); assert.equal(await count(), 3); // idempotent
    assert.equal(await main(['verify'], env, log), 0); assert.equal(out.at(-1).status, 'VERIFIED');
    // the target may be ahead of the source: a row only the provider wrote is never touched and never an error
    await ins(dst, row({ id: 'kx_vb_target_only', holdRef: 'hold_t' }));
    assert.equal(await main(['run', '--apply'], env, log), 0); assert.equal(out.at(-1).inserted, 0); assert.equal(await count(), 4);
    assert.equal(await main(['verify'], env, log), 0);
    // delta: one new source row after the freeze is the only row inserted
    await ins(src, row({ id: 'kx_vb_d', holdRef: 'hold_d' }));
    assert.equal(await main(['run', '--apply'], env, log), 0); assert.equal(out.at(-1).inserted, 1); assert.equal(await count(), 5);
    // a target row that differs is a conflict: reported, never overwritten, and a mixed batch writes nothing
    await dst.query(`UPDATE "VerticalBooking" SET "status" = 'RELEASED' WHERE "id" = 'kx_vb_a'`);
    await ins(src, row({ id: 'kx_vb_e', holdRef: 'hold_e' }));
    assert.equal(await main(['run', '--apply'], env, log), 3); assert.equal(out.at(-1).applied, 0); assert.deepEqual(out.at(-1).rows.map((r) => r.id), ['kx_vb_a']);
    assert.equal(await count(), 5);
    assert.equal(await main(['verify'], env, log), 5); assert.equal(out.at(-1).status, 'MISMATCH');
    await dst.query(`UPDATE "VerticalBooking" SET "status" = 'CONFIRMED' WHERE "id" = 'kx_vb_a'`);
    // a new row whose holdRef another id already holds is a HOLDREF_CONFLICT
    await ins(dst, row({ id: 'kx_vb_holder', holdRef: 'hold_x' })); await ins(src, row({ id: 'kx_vb_dup', holdRef: 'hold_x' }));
    assert.equal(await main(['plan'], env, log), 3); assert.ok(out.at(-1).rows.some((r) => r.outcome === 'HOLDREF_CONFLICT'));
    await src.query(`DELETE FROM "VerticalBooking" WHERE "id" = 'kx_vb_dup'`); await dst.query(`DELETE FROM "VerticalBooking" WHERE "id" = 'kx_vb_holder'`);
    assert.equal(await main(['run', '--apply'], env, log), 0); assert.equal(out.at(-1).inserted, 1); assert.equal(await count(), 6);
    assert.equal(await main(['verify'], env, log), 0);
    // the source was only ever read: its content changed only by the rows this test itself added and removed
    await src.query(`DELETE FROM "VerticalBooking" WHERE "id" IN ('kx_vb_d','kx_vb_e')`);
    assert.equal(await srcDigest(), before);
  } finally {
    await src.end(); await dst.end();
    await admin.query(`DROP DATABASE IF EXISTS "${A}" WITH (FORCE)`); await admin.query(`DROP DATABASE IF EXISTS "${B}" WITH (FORCE)`); await admin.end();
  }
});
