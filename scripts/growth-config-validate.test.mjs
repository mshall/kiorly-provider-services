// node --test scripts/growth-config-validate.test.mjs
// AH-C2 criterion 7: migration 20271227900002 validates "GrowthConfigVersion_approver_required_check" (created NOT VALID by a history migration) only when no row violates it.
// The static tests always run. The database tests run when GROWTH_VALIDATE_TEST_PG is set to an ADMIN url of a throwaway Postgres (they create and drop their own databases, synthetic rows only).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { destructiveIn } from './provider-migrate.mjs';

const NAME = '20271227900002_growth_config_version_validate_approver_check';
const CON = 'GrowthConfigVersion_approver_required_check';
const dir = fileURLToPath(new URL('../apps/api/prisma/migrations/', import.meta.url));
const SQL = readFileSync(`${dir}${NAME}/migration.sql`, 'utf8');
const SCRIPT = fileURLToPath(new URL('./provider-migrate.mjs', import.meta.url));

test('migration is additive, sorts after the previous one, counts before it validates, and never edits data', () => {
  const names = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  assert.ok(names.indexOf(NAME) > names.indexOf('20271227900001_growth_activity_policy_version'));
  assert.deepEqual(destructiveIn(SQL), []);
  const code = SQL.replace(/--[^\n]*/g, '');
  assert.ok(code.indexOf('count(*)') < code.indexOf('RAISE EXCEPTION') && code.indexOf('RAISE EXCEPTION') < code.indexOf('VALIDATE CONSTRAINT'), 'count, then raise, then validate');
  assert.ok(!/\b(UPDATE|DELETE|INSERT|DROP|TRUNCATE)\b/i.test(code), 'no data change, no drop');
  assert.equal((code.match(/VALIDATE CONSTRAINT/g) ?? []).length, 1);
});

const ADMIN = process.env.GROWTH_VALIDATE_TEST_PG;
test('database: validates on a fresh and on a conforming database, fails loudly on a violating row, then validates once fixed', { skip: !ADMIN }, async () => {
  const { default: pg } = await import('pg');
  const admin = new pg.Client({ connectionString: ADMIN }); await admin.connect();
  const db = `gcv_${process.pid}_${Date.now() % 100000}`;
  const urlOf = (d) => { const u = new URL(ADMIN); u.pathname = `/${d}`; return u.toString(); };
  const c = new pg.Client({ connectionString: urlOf(db) });
  const validated = async () => (await c.query('select convalidated v from pg_constraint where conname = $1', [CON])).rows[0].v;
  const ins = (id, status, approvedBy, ticket) => c.query(
    `insert into "GrowthConfigVersion" ("id","kind","version","status","payload","createdBy","checksum","approvedBy","ticket") values ($1,'k',nextval('gcv_seq'),$2,'{}','synthetic','x',$3,$4)`, [id, status, approvedBy, ticket]);
  try {
    await admin.query(`create database "${db}"`);
    // fresh database: the whole ledger applies, including this migration, on an empty table
    const r = spawnSync(process.execPath, [SCRIPT, '--apply'], { env: { PATH: process.env.PATH, KX_ENV: 'test', DATABASE_URL: urlOf(db) }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    await c.connect(); await c.query('create temp sequence gcv_seq');
    assert.equal(await validated(), true, 'fresh database ends validated');
    assert.equal((await c.query('select count(*)::int n from _prisma_migrations where migration_name = $1 and finished_at is not null', [NAME])).rows[0].n, 1);

    // back to the legacy shape: NOT VALID. Conforming rows (incl. NULL ticket on a DRAFT, PROPOSED_DEFAULT without approver, approved with approver) -> validates
    const legacy = async () => {
      await c.query(`alter table "GrowthConfigVersion" drop constraint "${CON}"`);
    };
    const readd = () => c.query(`alter table "GrowthConfigVersion" add constraint "${CON}" CHECK (((status <> ALL (ARRAY['APPROVED'::text, 'ACTIVE'::text, 'SUPERSEDED'::text, 'ROLLED_BACK'::text])) OR ("approvedBy" IS NOT NULL) OR (ticket = 'PROPOSED_DEFAULT'::text))) NOT VALID`);
    await legacy(); await ins('ok1', 'DRAFT', null, null); await ins('ok2', 'SUPERSEDED', null, 'PROPOSED_DEFAULT'); await ins('ok3', 'APPROVED', 'someone', null); await ins('ok4', 'ROLLED_BACK', null, null) /* NULL ticket: the CHECK evaluates to NULL, which passes */; await readd();
    assert.equal(await validated(), false);
    await c.query(SQL);
    assert.equal(await validated(), true, 'conforming rows validate');
    await c.query(SQL); // idempotent: already validated is a no-op

    // violating legacy rows (inserted while the constraint is absent, then re-added NOT VALID)
    await legacy(); await ins('bad1', 'SUPERSEDED', null, 'OTHER'); await ins('bad2', 'APPROVED', null, 'OTHER'); await readd();
    await assert.rejects(c.query(SQL), (e) => {
      assert.equal(e.code, '23514');
      assert.match(e.message, /GROWTH_CONFIG_APPROVER_CHECK_VIOLATED: 2 row\(s\)/);
      assert.doesNotMatch(e.message, /bad1|bad2|synthetic/, 'count only, no row values');
      return true;
    });
    assert.equal(await validated(), false, 'a violation leaves the constraint NOT VALID and changes nothing');
    assert.equal((await c.query('select count(*)::int n from "GrowthConfigVersion"')).rows[0].n, 6, 'no row was touched');

    // the owner retires the rows (synthetic delete here); the same migration then passes
    await c.query("set session_replication_role = replica"); // scratch superuser only: the table's immutability triggers refuse a normal delete
    await c.query(`delete from "GrowthConfigVersion" where id in ('bad1','bad2')`); await c.query('reset session_replication_role');
    await c.query(SQL);
    assert.equal(await validated(), true);
  } finally { await c.end().catch(() => {}); await admin.query(`drop database if exists "${db}" with (force)`).catch(() => {}); await admin.end(); }
});
