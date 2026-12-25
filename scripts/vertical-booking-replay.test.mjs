// D09 wave 6 P5 gate G4 (W532): the rollback replay tool. Unit tests always run. The database tests run when REPLAY_TEST_PG is set to an ADMIN url of a throwaway Postgres
// (they create and remove their own databases). Synthetic rows only. FIXTURE_TESTED. The same suites are then run against MUTATED copies of the tool (kill-mutation checks):
// every mutant of the comparison logic, the tenant guard, the write guard and the dry-run default must make a suite fail, otherwise the suite does not prove that behaviour.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as real from './vertical-booking-replay.mjs';

const SELF = fileURLToPath(new URL('./vertical-booking-replay.mjs', import.meta.url));
const row = (o = {}) => ({ id: 'kx_vb_a', sub: 'sub_a', dependantId: null, product: 'DENTAL', registrationId: 'pr_a', orgRef: 'org_a', providerName: 'Synthetic Dental', serviceRef: 'svc_a', serviceName: 'Check', startsAt: '2026-12-30 10:00:00', endsAt: '2026-12-30 10:30:00', holdRef: 'hold_a', holdId: 'h_a', status: 'HELD', expiresAt: '2026-12-30 09:00:00', bookingRef: null, depositRequiredMinor: null, currency: null, createdAt: '2026-12-25 10:00:00', updatedAt: '2026-12-25 10:00:00', ...o });
const at = (hh) => `2026-12-25 ${hh}:00:00`;

/** Pure logic checks (no database). Throws on the first failure. */
export function logicChecks(m) {
  const { classifyReplay: c } = m;
  const one = (s, t, opt) => c([s], t, opt).rows[0];
  const base = row({ updatedAt: at('10') });
  assert.equal(one(base, []).outcome, 'INSERT');
  assert.equal(one(base, [base]).outcome, 'SAME');
  // newer-wins: strictly newer updates, older is kept, equal-but-different is a conflict (never overwritten)
  const newer = row({ status: 'CONFIRMED', bookingRef: 'bk', updatedAt: at('11') });
  const u = one(newer, [base]); assert.equal(u.outcome, 'UPDATE'); assert.deepEqual(u.columns, ['status', 'bookingRef', 'updatedAt']);
  assert.equal(one(base, [newer]).outcome, 'KEPT_TARGET_NEWER');
  assert.equal(one(row({ status: 'CONFIRMED' }), [base]).outcome, 'SAME_VERSION_DIFFERENT');
  assert.equal(c([row({ status: 'CONFIRMED' })], [base]).conflicts, 1);
  // a row never changes tenant: any identity column difference is TENANT_MISMATCH even when the source is newer
  for (const [k, v] of [['sub', 'sub_other'], ['orgRef', 'org_b'], ['product', 'NURSE'], ['holdRef', 'hold_z'], ['holdId', 'h_z'], ['dependantId', 'dep_1'], ['registrationId', 'pr_z'], ['createdAt', at('09')]]) {
    const r = one(row({ [k]: v, updatedAt: at('12') }), [base]);
    assert.equal(r.outcome, 'TENANT_MISMATCH', `identity column ${k}`); assert.deepEqual(r.columns, [k]);
  }
  // the unique holdRef held by another id, a terminal state going back to HELD, and a backup that misses an old row
  assert.equal(one(row({ id: 'kx_vb_other' }), [base]).outcome, 'HOLDREF_CONFLICT');
  assert.equal(one(row({ status: 'HELD', updatedAt: at('12') }), [row({ status: 'CONFIRMED', updatedAt: at('11') })]).outcome, 'STATE_REGRESSION');
  assert.equal(one(row({ status: 'CONFIRMED', updatedAt: at('12') }), [row({ status: 'HELD', updatedAt: at('11') })]).outcome, 'UPDATE');
  const since = real.tsMs(at('11'));
  assert.equal(one(base, [], { since }).outcome, 'BACKUP_GAP');                                  // older than the backup and missing: the backup is incomplete
  assert.equal(one(row({ updatedAt: at('12') }), [], { since }).outcome, 'INSERT');              // created after the backup: replayed
  // no value appears in a plan; determinism: shuffled input, same output and digest
  const a = row({ id: 'kx_vb_1', holdRef: 'h1', updatedAt: at('12') }); const b = row({ id: 'kx_vb_2', holdRef: 'h2', updatedAt: at('12') }); const d = row({ id: 'kx_vb_3', holdRef: 'h3', updatedAt: at('12') });
  assert.deepEqual(c([d, a, b], []).rows.map((r) => r.id), ['kx_vb_1', 'kx_vb_2', 'kx_vb_3']);
  assert.equal(m.planDigest(c([d, a, b], []).rows, [d, a, b]), m.planDigest(c([a, b, d], []).rows, [a, b, d]));
  assert.notEqual(m.planDigest(c([a], []).rows, [a]), m.planDigest(c([a, b], []).rows, [a, b]));
  assert.ok(!JSON.stringify(c([row({ sub: 'sub_secret', status: 'CONFIRMED', updatedAt: at('12') })], [base])).includes('sub_secret'));
  // timestamp texts of different precision compare as times, not as strings
  assert.equal(m.tsMs('2026-12-25 10:00:00.5') > m.tsMs('2026-12-25 10:00:00'), true);
  assert.equal(m.tsMs('2026-12-25 10:00:00.5') < m.tsMs('2026-12-25 10:00:01'), true);
  assert.equal(one(row({ updatedAt: '2026-12-25 10:00:00.5', status: 'CONFIRMED' }), [row({ updatedAt: '2026-12-25 10:00:00' })]).outcome, 'UPDATE');
  assert.equal(m.COLUMNS.length, 20);
}

test('logic: newer-wins classification, tenant guard, conflicts, determinism', () => logicChecks(real));

test('main: usage, missing input, same database refused, apply flag only on run (no connection is made)', async () => {
  const out = []; const log = (s) => out.push(s);
  assert.equal(await real.main([], {}, log), 2);
  assert.equal(await real.main(['plan'], {}, log), 2);
  assert.equal(await real.main(['plan', '--bogus'], { REPLAY_SOURCE_URL: 'postgresql://u:p@127.0.0.1:1/a', REPLAY_TARGET_URL: 'postgresql://u:p@127.0.0.1:1/b' }, log), 2);
  assert.equal(await real.main(['plan', '--since', 'not-a-time'], { REPLAY_SOURCE_URL: 'postgresql://u:p@127.0.0.1:1/a', REPLAY_TARGET_URL: 'postgresql://u:p@127.0.0.1:1/b' }, log), 2);
  const same = { REPLAY_SOURCE_URL: 'postgresql://u:p@127.0.0.1:1/shared', REPLAY_TARGET_URL: 'postgresql://u:p@127.0.0.1:1/shared' };
  assert.equal(await real.main(['run', '--apply', '--confirm-target', 'shared'], same, log), 4);
  assert.match(out.at(-1), /SAME_DATABASE/);
  assert.equal(await real.main(['verify', '--apply'], { REPLAY_SOURCE_URL: 'postgresql://u:p@127.0.0.1:1/a', REPLAY_TARGET_URL: 'postgresql://u:p@127.0.0.1:1/b' }, log), 2);
  assert.ok(!out.join('\n').includes('u:p'), 'no connection string is printed');
});

const ADMIN = process.env.REPLAY_TEST_PG;
const dbTest = ADMIN ? test : test.skip;
const DDL = `CREATE TABLE "VerticalBooking" ("id" TEXT PRIMARY KEY, "sub" TEXT NOT NULL, "dependantId" TEXT, "product" TEXT NOT NULL, "registrationId" TEXT, "orgRef" TEXT NOT NULL, "providerName" TEXT NOT NULL, "serviceRef" TEXT NOT NULL, "serviceName" TEXT NOT NULL, "startsAt" TIMESTAMP(3) NOT NULL, "endsAt" TIMESTAMP(3) NOT NULL, "holdRef" TEXT NOT NULL, "holdId" TEXT NOT NULL, "status" TEXT NOT NULL, "expiresAt" TIMESTAMP(3) NOT NULL, "bookingRef" TEXT, "depositRequiredMinor" INTEGER, "currency" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL); CREATE UNIQUE INDEX "VerticalBooking_holdRef_key" ON "VerticalBooking"("holdRef")`;

/** Database checks against a REAL PostgreSQL. `m` is the module under test (the real tool or a mutant). Throws on the first failure. */
export async function dbChecks(m, admin) {
  const { default: pg } = await import('pg');
  const stamp = `${process.pid}_${Math.random().toString(36).slice(2, 8)}`; const A = `rp_own_${stamp}`; const B = `rp_res_${stamp}`;
  const urlOf = (db) => { const u = new URL(admin); u.pathname = `/${db}`; return u.toString(); };
  const root = new pg.Client({ connectionString: admin }); await root.connect();
  await root.query(`CREATE DATABASE "${A}"`); await root.query(`CREATE DATABASE "${B}"`);
  const own = new pg.Client({ connectionString: urlOf(A) }); const res = new pg.Client({ connectionString: urlOf(B) });
  await own.connect(); await res.connect();
  try {
    await own.query(DDL); await res.query(DDL);
    // any write to the OWNER table raises: a tool that writes the source fails here, not silently
    await own.query(`CREATE FUNCTION no_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'the owner table was written'; END $$`);
    const ins = (c, r) => c.query(`INSERT INTO "VerticalBooking" (${m.COLUMNS.map((x) => `"${x}"`).join(',')}) VALUES (${m.COLUMNS.map((_, i) => `$${i + 1}`).join(',')})`, m.COLUMNS.map((x) => r[x]));
    const T0 = '2026-12-25T12:00:00Z';
    // restored copy = the backup at 12:00; the owner has everything plus what happened after it
    const a = row({ id: 'kx_vb_a', holdRef: 'ha', updatedAt: at('10') });                                     // unchanged
    const b = row({ id: 'kx_vb_b', holdRef: 'hb', updatedAt: at('10') });                                     // confirmed in the owner at 13:00
    const c = row({ id: 'kx_vb_c', holdRef: 'hc', updatedAt: at('10') });                                     // the restored copy is NEWER (a later write there)
    for (const r of [a, b, c]) await ins(res, r);
    await res.query(`UPDATE "VerticalBooking" SET "status" = 'RELEASED', "updatedAt" = $1 WHERE "id" = 'kx_vb_c'`, [at('14')]);
    const bNew = row({ id: 'kx_vb_b', holdRef: 'hb', status: 'CONFIRMED', bookingRef: 'bk_b', updatedAt: at('13') });
    const d = row({ id: 'kx_vb_d', holdRef: 'hd', status: 'CONFIRMED', bookingRef: 'bk_d', updatedAt: at('13') });                // org_a, created after the backup
    const e = row({ id: 'kx_vb_e', holdRef: 'he', orgRef: 'org_b', sub: 'sub_b', registrationId: 'pr_b', updatedAt: at('13') });  // another tenant, created after the backup
    for (const r of [a, bNew, c, d, e]) await ins(own, r);
    await own.query(`CREATE TRIGGER no_write BEFORE INSERT OR UPDATE OR DELETE ON "VerticalBooking" FOR EACH ROW EXECUTE FUNCTION no_write()`);
    const env = { REPLAY_SOURCE_URL: urlOf(A), REPLAY_TARGET_URL: urlOf(B), KX_ENV: 'test' };
    const out = []; const log = (s) => out.push(JSON.parse(s)); const last = () => out.at(-1);
    const snap = async (cl = res) => (await cl.query(`SELECT md5(string_agg(t::text, '|' ORDER BY "id")) AS d, count(*)::int AS n FROM "VerticalBooking" t`)).rows[0];
    const get = async (id) => (await res.query(`SELECT "status", "bookingRef" FROM "VerticalBooking" WHERE "id" = $1`, [id])).rows[0];
    const before = await snap(); const ownBefore = await snap(own);

    // dry run: the default, writes nothing, deterministic digest, no value in the output
    assert.equal(await m.main(['plan', '--since', T0], env, log), 0);
    assert.deepEqual(last().counts, { INSERT: 2, UPDATE: 1, SAME: 1, KEPT_TARGET_NEWER: 1, TENANT_MISMATCH: 0, HOLDREF_CONFLICT: 0, SAME_VERSION_DIFFERENT: 0, STATE_REGRESSION: 0, BACKUP_GAP: 0 });
    const digest = last().digest; assert.deepEqual(await snap(), before);
    assert.ok(!JSON.stringify(last()).includes('sub_a') && !JSON.stringify(last()).includes('bk_b'), 'no value is printed');
    assert.equal(await m.main(['run', '--since', T0], env, log), 0); assert.equal(last().dryRun, true); assert.deepEqual(await snap(), before);   // run without --apply is a dry run
    assert.equal(await m.main(['plan', '--since', T0], env, log), 0); assert.equal(last().digest, digest);                                      // deterministic
    // a write needs an authorised environment: unset or a LIVE write without the recorded gate is refused
    for (const bad of [{ KX_ENV: undefined }, { KX_ENV: 'live' }, { KX_ENV: 'prod' }]) { assert.equal(await m.main(['run', '--apply', '--confirm-target', B, '--since', T0], { ...env, ...bad }, log), 4); assert.equal(last().reason, 'ENVIRONMENT_NOT_AUTHORISED'); assert.deepEqual(await snap(), before); }
    // a write needs the restored database named exactly
    assert.equal(await m.main(['run', '--apply', '--since', T0], env, log), 4); assert.equal(last().reason, 'WRITE_NOT_CONFIRMED'); assert.deepEqual(await snap(), before);
    assert.equal(await m.main(['run', '--apply', '--confirm-target', A, '--since', T0], env, log), 4); assert.deepEqual(await snap(), before);       // the OWNER name is not the restored database
    // the replay never targets the owner itself
    assert.equal(await m.main(['run', '--apply', '--confirm-target', A], { REPLAY_SOURCE_URL: urlOf(A), REPLAY_TARGET_URL: urlOf(A), KX_ENV: 'test' }, log), 4); assert.equal(last().reason, 'SAME_DATABASE');
    // tenant isolation: replaying org_a writes nothing of org_b
    assert.equal(await m.main(['run', '--apply', '--confirm-target', B, '--since', T0, '--org', 'org_a'], env, log), 0);
    assert.equal(last().status, 'APPLIED'); assert.equal(last().written, 2);                                                                     // b updated, d inserted
    assert.deepEqual(await get('kx_vb_b'), { status: 'CONFIRMED', bookingRef: 'bk_b' });
    assert.equal((await res.query(`SELECT count(*)::int AS n FROM "VerticalBooking" WHERE "orgRef" = 'org_b'`)).rows[0].n, 0, 'the other tenant is not replayed');
    assert.deepEqual(await get('kx_vb_c'), { status: 'RELEASED', bookingRef: null });                                                            // newer restored row never overwritten
    // the rest, idempotent, verified
    assert.equal(await m.main(['run', '--apply', '--confirm-target', B, '--since', T0], env, log), 0); assert.equal(last().written, 1);            // e
    assert.equal(await m.main(['run', '--apply', '--confirm-target', B, '--since', T0], env, log), 0); assert.equal(last().status, 'UP_TO_DATE'); assert.equal(last().written, 0);
    assert.equal(await m.main(['verify', '--since', T0], env, log), 0); assert.equal(last().status, 'VERIFIED');
    assert.equal((await snap()).n, 5);
    // the owner was only ever read
    assert.deepEqual(await snap(own), ownBefore);

    // conflicts: reported by id and column names, apply writes nothing (not even the clean rows)
    await res.query(`UPDATE "VerticalBooking" SET "sub" = 'sub_other' WHERE "id" = 'kx_vb_d'`);                                                      // tenant mismatch
    await res.query(`DELETE FROM "VerticalBooking" WHERE "id" = 'kx_vb_a'`); await ins(res, row({ id: 'kx_vb_squatter', holdRef: 'ha', updatedAt: at('10') })); // holdRef held by another id
    const afterConf = await snap();
    assert.equal(await m.main(['plan'], env, log), 3);
    assert.equal(last().counts.TENANT_MISMATCH, 1); assert.equal(last().counts.HOLDREF_CONFLICT, 1); assert.deepEqual(last().rows.find((r) => r.outcome === 'TENANT_MISMATCH').columns, ['sub']);
    assert.equal(await m.main(['run', '--apply', '--confirm-target', B], env, log), 3); assert.equal(last().applied, 0); assert.deepEqual(await snap(), afterConf);
    assert.equal(await m.main(['verify'], env, log), 5);
    await res.query(`DELETE FROM "VerticalBooking" WHERE "id" = 'kx_vb_squatter'`); await res.query(`UPDATE "VerticalBooking" SET "sub" = 'sub_a' WHERE "id" = 'kx_vb_d'`);
    // a backup that misses a row older than itself is a conflict (the backup is incomplete), not a silent insert; without a backup time the same row is simply replayed
    assert.equal(await m.main(['plan', '--since', T0], env, log), 3); assert.equal(last().counts.BACKUP_GAP, 1); assert.deepEqual(last().rows.filter((r) => r.outcome === 'BACKUP_GAP').map((r) => r.id), ['kx_vb_a']);
    assert.equal(await m.main(['plan'], env, log), 0); assert.equal(last().counts.INSERT, 1);
    // a restored row that carries a different state at the SAME version is ambiguous: reported, never overwritten
    await res.query(`UPDATE "VerticalBooking" SET "status" = 'RELEASED' WHERE "id" = 'kx_vb_e'`);
    assert.equal(await m.main(['plan'], env, log), 3); assert.equal(last().counts.SAME_VERSION_DIFFERENT, 1);
    await res.query(`UPDATE "VerticalBooking" SET "status" = 'HELD' WHERE "id" = 'kx_vb_e'`);

    // the write guard INSIDE the statement (the last line of defence when the restored row changed after the plan was read)
    const sql = async (r) => (await res.query(m.APPLY_SQL, m.COLUMNS.map((x) => r[x]))).rowCount;
    await ins(res, row({ id: 'kx_vb_g', holdRef: 'hg', status: 'CONFIRMED', updatedAt: at('11') }));
    assert.equal(await sql(row({ id: 'kx_vb_g', holdRef: 'hg', status: 'CONFIRMED', bookingRef: 'x', updatedAt: at('10') })), 0, 'an older version never overwrites');
    assert.equal(await sql(row({ id: 'kx_vb_g', holdRef: 'hg', status: 'CONFIRMED', bookingRef: 'x', updatedAt: at('11') })), 0, 'the same version never overwrites');
    assert.equal(await sql(row({ id: 'kx_vb_g', holdRef: 'hg', sub: 'sub_other', status: 'CONFIRMED', updatedAt: at('15') })), 0, 'a newer row of another tenant never overwrites');
    assert.equal(await sql(row({ id: 'kx_vb_g', holdRef: 'hg', status: 'HELD', updatedAt: at('15') })), 0, 'a terminal state never goes back to HELD');
    assert.deepEqual(await get('kx_vb_g'), { status: 'CONFIRMED', bookingRef: null });
    assert.equal(await sql(row({ id: 'kx_vb_g', holdRef: 'hg', status: 'CONFIRMED', bookingRef: 'x', updatedAt: at('15') })), 1, 'a newer version of the same tenant is written');
    assert.deepEqual(await get('kx_vb_g'), { status: 'CONFIRMED', bookingRef: 'x' });
  } finally {
    await own.end(); await res.end();
    await root.query(`DROP DATABASE IF EXISTS "${A}" WITH (FORCE)`); await root.query(`DROP DATABASE IF EXISTS "${B}" WITH (FORCE)`); await root.end();
  }
}

dbTest('database: dry-run default, confirmed write only, newer-wins, tenant isolation, idempotence, conflicts write nothing, the owner is never written', async () => dbChecks(real, ADMIN));

/**
 * Kill-mutation checks. Each mutant changes ONE thing in a copy of the tool; its suite must FAIL. `once` makes sure the text exists exactly once, so a refactor of the tool cannot
 * turn a mutant into a no-op that "survives" or "dies" for the wrong reason.
 */
const MUTANTS = [
  // comparison logic (no database needed)
  ['logic', 'older source overwrites (sv < tv becomes sv > tv)', 'if (sv < tv) return', 'if (sv > tv) return'],
  ['logic', 'equal versions are kept instead of conflicting', 'if (sv === tv) return', 'if (false) return'],
  ['logic', 'equal version counted as older (sv < tv becomes sv <= tv)', 'if (sv < tv) return', 'if (sv <= tv) return'],
  ['logic', 'tenant change allowed', 'if (tenant.length) return', 'if (false) return'],
  ['logic', 'state regression allowed', "if (TERMINAL.includes(t.status) && s.status === 'HELD') return", 'if (false) return'],
  ['logic', 'holdRef collision ignored', 'if (holder && holder.id !== s.id) return', 'if (false) return'],
  ['logic', 'backup gap ignored', 'sv <= opt.since', 'false'],
  ['logic', 'rows no longer sorted (non deterministic)', '[...source].sort(cmpId).map', '[...source].map'],
  ['logic', 'versions compared as text', 'const sv = tsMs(s.updatedAt);', 'const sv = String(s.updatedAt);'],
  ['logic', 'identity list loses sub', "export const IDENTITY = ['sub', ", "export const IDENTITY = ["],
  ['logic', 'identity list loses orgRef', "'registrationId', 'orgRef', 'holdRef', 'holdId', 'createdAt'];", "'registrationId', 'holdRef', 'holdId', 'createdAt'];"],
  // write path (needs the database)
  ['db', 'the environment is not checked', "if (env.KX_ENV !== 'test' && !(env.KX_ENV === 'live' && env.P5_LIVE_GATE_RECORD))", 'if (false)'],
  ['db', 'a LIVE write needs no recorded gate', "!(env.KX_ENV === 'live' && env.P5_LIVE_GATE_RECORD)", "!(env.KX_ENV === 'live')"],
  ['db', 'the write is not confirmed by name', 'if (o.confirm !== dbName(dst))', 'if (false)'],
  ['db', 'run writes without --apply', "if (o.cmd === 'plan' || !o.apply)", "if (o.cmd === 'plan')"],
  ['db', 'conflicts do not stop the write', 'if (plan.conflicts) { log(JSON.stringify({ status: \'CONFLICTS\', applied: 0', 'if (false) { log(JSON.stringify({ status: \'CONFLICTS\', applied: 0'],
  ['db', 'the same database is allowed', 'if (dbKey(src) === dbKey(dst))', 'if (false)'],
  ['db', 'the tenant filter is dropped', "const where = org ? ' WHERE \"orgRef\" = $1' : '';", "const where = '';"],
  ['db', 'SQL: older version overwrites', 'WHERE "VerticalBooking"."updatedAt" < EXCLUDED."updatedAt"', 'WHERE "VerticalBooking"."updatedAt" > EXCLUDED."updatedAt"'],
  ['db', 'SQL: same version overwrites', 'WHERE "VerticalBooking"."updatedAt" < EXCLUDED."updatedAt"', 'WHERE "VerticalBooking"."updatedAt" <= EXCLUDED."updatedAt"'],
  ['db', 'SQL: no version guard at all', 'WHERE "VerticalBooking"."updatedAt" < EXCLUDED."updatedAt"\n  AND ', 'WHERE '],
  ['db', 'SQL: tenant guard removed', "${IDENTITY.map((c) => `\"VerticalBooking\".${q(c)} IS NOT DISTINCT FROM EXCLUDED.${q(c)}`).join(' AND ')}", 'TRUE'],
  ['db', 'SQL: state regression guard removed', "AND NOT (\"VerticalBooking\".\"status\" IN ('CONFIRMED', 'EXPIRED', 'RELEASED') AND EXCLUDED.\"status\" = 'HELD')", ''],
  ['db', 'the source session is not made read only', "await a.query('SET default_transaction_read_only = on');", ''],
];

async function mutant(from, to) {
  const src = readFileSync(SELF, 'utf8');
  const n = src.split(from).length - 1;
  assert.equal(n, 1, `the mutation target must occur exactly once (found ${n}): ${from}`);
  const file = fileURLToPath(new URL(`./.mut-replay-${process.pid}-${Math.random().toString(36).slice(2, 8)}.mjs`, import.meta.url));
  writeFileSync(file, src.replace(from, () => to));
  try { return { mod: await import(pathToFileURL(file).href), file }; } catch (e) { rmSync(file, { force: true }); throw e; }
}

for (const [kind, name, from, to] of MUTANTS) {
  const t = kind === 'db' && !ADMIN ? test.skip : test;
  t(`mutant killed (${kind}): ${name}`, async () => {
    const { mod, file } = await mutant(from, to);
    try {
      let survived = false;
      try { if (kind === 'logic') logicChecks(mod); else await dbChecks(mod, ADMIN); survived = true; } catch { /* the suite failed: the mutant is killed */ }
      assert.equal(survived, false, `mutant survived: ${name}`);
    } finally { rmSync(file, { force: true }); }
  });
}
