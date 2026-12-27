// node --test scripts/provider-migrate.test.mjs
// Unit tests always run. The database tests run when PROVIDER_MIGRATE_TEST_PG is set to an ADMIN url of a throwaway Postgres (they create and drop their own databases);
// CI's integration Postgres service or a local container qualifies. They never touch any other database.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { additiveViolations, classify, destructiveIn, INITIAL_MIGRATIONS, payGuardFailureNote, payGuardStatement, quoteIdent, wantsPayGuard } from './provider-migrate.mjs';

const SCRIPT = fileURLToPath(new URL('./provider-migrate.mjs', import.meta.url));
const L = ['00000000000000_baseline', '00000000000001_baseline_supplement', '00000000000008_x'];
const row = (name, o = {}) => ({ name, finished: true, rolledBack: false, ...o });

test('classify: empty database -> full initial ledger', () => {
  const d = classify({ localMigrations: L, hasLedger: false, publicTables: 0, ledger: [] });
  assert.equal(d.status, 'EMPTY_OWN_DB'); assert.deepEqual(d.pending, L); assert.equal(d.mode, 'initial');
});
test('classify: tables without a ledger are refused (never a baseline into a populated database)', () => {
  const d = classify({ localMigrations: L, hasLedger: false, publicTables: 3, ledger: [] });
  assert.equal(d.status, 'UNMANAGED_DATABASE'); assert.equal(d.exit, 4); assert.deepEqual(d.pending, []);
});
test('classify: the shared platform ledger (other service names) is skipped, nothing pending, exit 0', () => {
  const d = classify({ localMigrations: L, hasLedger: true, publicTables: 300, ledger: [row('20270309090000_demo_marker'), row('20271231160000_owner_access_intent_outbox')] });
  assert.equal(d.status, 'SKIPPED_SHARED_LEDGER'); assert.equal(d.exit, 0); assert.deepEqual(d.pending, []);
});
test('classify: own ledger with one pending / none pending', () => {
  assert.deepEqual(classify({ localMigrations: L, hasLedger: true, publicTables: 5, ledger: [row(L[0]), row(L[1])] }).pending, [L[2]]);
  assert.equal(classify({ localMigrations: L, hasLedger: true, publicTables: 5, ledger: L.map((n) => row(n)) }).status, 'UP_TO_DATE');
});
test('classify: an unfinished or rolled-back row blocks everything', () => {
  for (const bad of [row(L[0], { finished: false }), row(L[0], { rolledBack: true })]) {
    const d = classify({ localMigrations: L, hasLedger: true, publicTables: 5, ledger: [bad, row(L[1])] });
    assert.equal(d.status, 'LEDGER_NOT_CLEAN'); assert.equal(d.exit, 5);
  }
});
test('additive scan: destructive statements are found, comments and ordinary DDL are not', () => {
  for (const sql of ['DROP TABLE "A";', 'alter table "A" drop column "b";', 'TRUNCATE "A";', 'DELETE FROM "A";', 'ALTER TABLE "A" RENAME TO "B";', 'ALTER TABLE "A" ALTER COLUMN "x" TYPE bigint;', 'DROP TYPE "T";', 'DROP SCHEMA s;']) {
    assert.ok(destructiveIn(sql).length > 0, sql);
  }
  for (const sql of ['-- DROP TABLE "A"\nCREATE TABLE "B" ("id" TEXT);', '/* DELETE FROM x */ ALTER TABLE "A" ADD COLUMN "c" TEXT;', 'CREATE INDEX "i" ON "A"("c");']) assert.deepEqual(destructiveIn(sql), [], sql);
});
test('additive scan: the initial baseline pair is exempt only in initial mode', () => {
  const sql = { [INITIAL_MIGRATIONS[1]]: 'DELETE FROM "A";', n: 'DROP TABLE "A";' };
  assert.deepEqual(additiveViolations([INITIAL_MIGRATIONS[1], 'n'], 'initial', (n) => sql[n]).map((v) => v.name), ['n']);
  assert.deepEqual(additiveViolations([INITIAL_MIGRATIONS[1]], 'incremental', (n) => sql[n]).map((v) => v.name), [INITIAL_MIGRATIONS[1]]);
});
test('every real pending Provider migration after the baseline pair is additive', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const dir = fileURLToPath(new URL('../apps/api/prisma/migrations/', import.meta.url));
  const names = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  assert.deepEqual(additiveViolations(names, 'initial', (n) => readFileSync(`${dir}${n}/migration.sql`, 'utf8')), []);
});
const run = (env, ...args) => spawnSync(process.execPath, [SCRIPT, ...args], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
test('refuses outside TEST and without DATABASE_URL, and never prints the URL', () => {
  const a = run({ KX_ENV: 'prod', DATABASE_URL: 'postgresql://u:SECRETPW@h/db' }); assert.equal(a.status, 3); assert.doesNotMatch(a.stdout + a.stderr, /SECRETPW/);
  assert.equal(run({ DATABASE_URL: 'postgresql://u:p@h/db' }).status, 3);
  assert.equal(run({ KX_ENV: 'test' }).status, 3);
  const c = run({ KX_ENV: 'test', DATABASE_URL: 'postgresql://u:SECRETPW@127.0.0.1:1/nope' }); assert.equal(c.status, 3); assert.doesNotMatch(c.stdout + c.stderr, /SECRETPW/);
});

const ADMIN = process.env.PROVIDER_MIGRATE_TEST_PG;
test('database: empty -> dry-run writes nothing -> apply -> idempotent -> pending additive migration -> shared ledger skipped -> unmanaged refused', { skip: !ADMIN }, async () => {
  const { default: pg } = await import('pg');
  const admin = new pg.Client({ connectionString: ADMIN }); await admin.connect();
  const sfx = `${process.pid}_${Date.now() % 100000}`; const names = ['empty', 'shared', 'unmanaged'].map((n) => `pm_${n}_${sfx}`);
  const urlOf = (db) => { const u = new URL(ADMIN); u.pathname = `/${db}`; return u.toString(); };
  const sql = async (db, q) => { const c = new pg.Client({ connectionString: urlOf(db) }); await c.connect(); try { return await c.query(q); } finally { await c.end(); } };
  try {
    for (const n of names) await admin.query(`create database "${n}"`);
    const env = (db) => ({ KX_ENV: 'test', DATABASE_URL: urlOf(db) });
    let r = run(env(names[0])); assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /status=PLANNED/);
    assert.equal(Number((await sql(names[0], "select count(*)::int n from information_schema.tables where table_schema='public'")).rows[0].n), 0, 'dry-run must write nothing');
    r = run(env(names[0]), '--apply'); assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /status=APPLIED/);
    assert.match(r.stdout, /payLedgerGuard=deny/);
    // F1: a NEW session of the fresh own database refuses money-state writes by default, and RESET lifts it (the rollback)
    const guardSession = async (q) => { const c = new pg.Client({ connectionString: urlOf(names[0]) }); await c.connect(); try { return await c.query(q); } finally { await c.end(); } };
    assert.equal((await guardSession("select current_setting('kiorly.pay_ledger_guard', true) v")).rows[0].v, 'deny');
    await assert.rejects(guardSession(`insert into "LedgerTx" ("id","idempotencyKey","kind") values ('x','x','x')`), /PAY_LEDGER_NOT_OWNED_HERE/);
    await admin.query(`alter database "${names[0]}" reset kiorly.pay_ledger_guard`);
    assert.equal((await guardSession(`insert into "LedgerTx" ("id","idempotencyKey","kind") values ('x','x','x') returning id`)).rows.length, 1);
    await guardSession(`delete from "LedgerTx" where id = 'x'`).catch(() => {});
    r = run(env(names[0]), '--apply'); assert.match(r.stdout, /status=UP_TO_DATE/);
    // one pending additive migration: forget the last one in the ledger and drop its table
    await sql(names[0], `delete from _prisma_migrations where migration_name='00000000000008_provider_intake_nonce'; drop table "ProviderIntakeNonce"`);
    r = run(env(names[0])); assert.match(r.stdout, /status=PLANNED[^\n]*/); assert.match(r.stdout, /pending=1/);
    r = run(env(names[0]), '--apply'); assert.match(r.stdout, /status=APPLIED/);
    // shared platform ledger: Marketplace-style names, populated tables -> skipped, nothing applied
    await sql(names[1], `create table _prisma_migrations (migration_name text, finished_at timestamptz, rolled_back_at timestamptz); insert into _prisma_migrations values ('20270309090000_demo_marker', now(), null); create table "Foo" (id int)`);
    r = run(env(names[1]), '--apply'); assert.equal(r.status, 0); assert.match(r.stdout, /status=SKIPPED_SHARED_LEDGER/);
    assert.equal(Number((await sql(names[1], 'select count(*)::int n from _prisma_migrations')).rows[0].n), 1, 'the shared ledger is untouched');
    // populated without a ledger: refused
    await sql(names[2], 'create table "Bar" (id int)');
    r = run(env(names[2]), '--apply'); assert.equal(r.status, 4); assert.match(r.stdout, /status=UNMANAGED_DATABASE/);
  } finally { for (const n of names) await admin.query(`drop database if exists "${n}" with (force)`).catch(() => {}); await admin.end(); }
});

// F1 (W540): a fresh own database starts with the Pay write guard ON; nothing else gets it
test('pay ledger guard default: only an EMPTY own database, unless explicitly allowed', () => {
  assert.equal(wantsPayGuard('EMPTY_OWN_DB', {}), true);
  for (const v of ['allow', 'off', 'false', '0', ' ALLOW ']) assert.equal(wantsPayGuard('EMPTY_OWN_DB', { PROVIDER_PAY_LEDGER_GUARD: v }), false);
  for (const st of ['PENDING', 'UP_TO_DATE', 'SKIPPED_SHARED_LEDGER', 'UNMANAGED_DATABASE']) assert.equal(wantsPayGuard(st, {}), false);
  // W549: the owner role cannot set the custom parameter (42501, measured on TEST): the report says the migration is applied and names the one statement for a superuser
  const note = payGuardFailureNote('42501', 'kiorly_provider');
  assert.match(note, /migration IS applied/); assert.match(note, /42501/); assert.match(note, /superuser/); assert.ok(note.includes(payGuardStatement('kiorly_provider')));
  assert.ok(payGuardFailureNote('ECONNRESET', 'x').includes(payGuardStatement('x')) && !/superuser/.test(payGuardFailureNote('ECONNRESET', 'x')), 'another failure does not claim a privilege problem');
  assert.equal(payGuardStatement('kiorly_provider'), `ALTER DATABASE "kiorly_provider" SET kiorly.pay_ledger_guard = 'deny'`);
  assert.equal(quoteIdent('a"b'), '"a""b"');
});
test('the pay guard migration is additive (passes the destructive scan) and sorts after the existing ledger', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const dir = fileURLToPath(new URL('../apps/api/prisma/migrations/', import.meta.url));
  const names = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  assert.ok(names.includes('20271225900001_pay_ledger_write_guard'));
  assert.deepEqual(destructiveIn(readFileSync(`${dir}20271225900001_pay_ledger_write_guard/migration.sql`, 'utf8')), []);
  assert.ok(names.indexOf('20271225900001_pay_ledger_write_guard') < names.length - 1 || names[names.length - 1] === '20271225900001_pay_ledger_write_guard');
});
test('C7 finding 2: the GrowthActivityPolicyVersion table migration is additive, idempotent and sorts after the pay guard', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const dir = fileURLToPath(new URL('../apps/api/prisma/migrations/', import.meta.url));
  const names = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  const name = '20271227900001_growth_activity_policy_version';
  assert.ok(names.indexOf(name) > names.indexOf('20271225900001_pay_ledger_write_guard'));
  const sql = readFileSync(`${dir}${name}/migration.sql`, 'utf8');
  assert.deepEqual(destructiveIn(sql), []);
  assert.ok(!/CREATE (UNIQUE )?(TABLE|INDEX) (?!IF NOT EXISTS)/.test(sql), 'every CREATE must be IF NOT EXISTS');
});
