// node --test scripts/release-ledger.test.mjs
// Unit tests always run. Database tests (incl. the emulated database halves of G13 cases G and H) run when RELEASE_LEDGER_TEST_PG is set to an ADMIN url of a throwaway
// Postgres (they create and drop their own databases and never touch any other). Design: docs/B6_RELEASE_LEDGER.md.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { additiveViolations } from './provider-migrate.mjs';
import { buildSnapshot, compareSnapshots, COMPACT_CK, currentPins, parseArgs, PINNED_TAG, validateImageRequest } from './release-ledger.mjs';

const SCRIPT = fileURLToPath(new URL('./release-ledger.mjs', import.meta.url));
const MIG_DIR = fileURLToPath(new URL('../apps/api/prisma/migrations/', import.meta.url));
const run = (env, ...args) => spawnSync(process.execPath, [SCRIPT, ...args], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });

const pr = (name, o = {}) => ({ name, checksum: `c-${name}`, finished: true, rolledBack: false, ...o });
const sr = (id, service, kind, name, ref, o = {}) => ({ id: String(id), service, kind, name, ref, digest: '', releaseId: '', recordedBy: '', recordedAt: `2026-12-26T00:00:0${id}.000000Z`, ...o });
const snap = (prismaLedger, serviceLedger = null) => buildSnapshot({ database: 'd', takenAt: 't', prismaLedger, serviceLedger });

test('parseArgs: flags with values, boolean --apply, positional command', () => {
  const a = parseArgs(['record-image', '--service', 'provider', '--apply', '--tag', 'abcdef12']);
  assert.deepEqual(a._, ['record-image']); assert.equal(a.flags.service, 'provider'); assert.equal(a.flags.apply, true); assert.equal(a.flags.tag, 'abcdef12');
});
test('validateImageRequest: pinned tags only, latest and branch names refused, bad digest refused', () => {
  const ok = { service: 'provider', name: 'platform-provider', tag: 'abcdef12-provider' };
  assert.deepEqual(validateImageRequest(ok), []);
  for (const tag of ['latest', 'main', '', 'ABCDEF12', 'abc', 'abcdef12-other']) assert.ok(validateImageRequest({ ...ok, tag }).length > 0, tag);
  assert.deepEqual(validateImageRequest({ ...ok, tag: 'abcdef12-provider-svc' }), [], 'the real TEST Provider build tag form <sha>-provider-svc');
  assert.ok(validateImageRequest({ ...ok, digest: 'sha256:xyz' }).length > 0);
  assert.ok(validateImageRequest({ ...ok, service: 'Provider!' }).length > 0);
  assert.ok(PINNED_TAG.test('0123456789abcdef0123456789abcdef01234567'));
});
test('currentPins: the highest id per service and image name wins, a rollback is a later row', () => {
  const rows = [sr(1, 'provider', 'image', 'platform-provider', 'aaaaaaa1'), sr(2, 'provider', 'image', 'platform-provider', 'bbbbbbb2'), sr(10, 'provider', 'image', 'platform-provider', 'aaaaaaa1', { releaseId: 'r3' }), sr(3, 'marketplace', 'image', 'platform', 'ccccccc3'), sr(4, 'provider', 'migration', 'm', 'x')];
  const p = currentPins(rows);
  assert.equal(p.provider['platform-provider'].tag, 'aaaaaaa1'); assert.equal(p.provider['platform-provider'].releaseId, 'r3'); assert.equal(p.marketplace.platform.tag, 'ccccccc3');
});
test('buildSnapshot: stable hash, order independent; service ledger null when not installed', () => {
  const a = snap([pr('b'), pr('a')]); const b = snap([pr('a'), pr('b')]);
  assert.equal(a.prismaLedgerSha256, b.prismaLedgerSha256); assert.equal(a.installed, false); assert.equal(a.serviceLedger, null); assert.equal(a.serviceLedgerSha256, null);
  assert.notEqual(a.prismaLedgerSha256, snap([pr('a'), pr('b'), pr('c')]).prismaLedgerSha256);
});
test('compare: identical ledgers are OK; growth is OK', () => {
  assert.equal(compareSnapshots(snap([pr('a')]), snap([pr('a')])).ok, true);
  const r = compareSnapshots(snap([pr('a')]), snap([pr('a'), pr('b')]));
  assert.equal(r.ok, true); assert.deepEqual(r.newPrismaRows, ['b']);
});
const codes = (r) => r.violations.map((x) => x.code);
test('compare negative controls: shrink, checksum change, unclean row, rewritten service row', () => {
  assert.deepEqual(codes(compareSnapshots(snap([pr('a'), pr('b')]), snap([pr('a')]))), ['LEDGER_SHRUNK']);
  assert.deepEqual(codes(compareSnapshots(snap([pr('a')]), snap([pr('a', { checksum: 'other' })]))), ['CHECKSUM_CHANGED']);
  assert.deepEqual(codes(compareSnapshots(snap([pr('a')]), snap([pr('a', { finished: false })]))), ['ROW_NOT_CLEAN']);
  assert.deepEqual(codes(compareSnapshots(snap([pr('a')]), snap([pr('a', { rolledBack: true })]))), ['ROW_NOT_CLEAN']);
  const s1 = snap([pr('a')], [sr(1, 'provider', 'image', 'p', 'aaaaaaa1')]);
  assert.deepEqual(codes(compareSnapshots(s1, snap([pr('a')], []))), ['SERVICE_LEDGER_REWRITTEN']);
  assert.deepEqual(codes(compareSnapshots(s1, snap([pr('a')], [sr(1, 'provider', 'image', 'p', 'zzzzzzz9')]))), ['SERVICE_LEDGER_REWRITTEN']);
  assert.deepEqual(codes(compareSnapshots(s1, snap([pr('a')], null))), ['SERVICE_LEDGER_REWRITTEN']);
});
test('compare: expect-unchanged and expect-changed per service', () => {
  const before = snap([pr('a')], [sr(1, 'provider', 'image', 'p', 'aaaaaaa1'), sr(2, 'marketplace', 'image', 'm', 'bbbbbbb2')]);
  const after = snap([pr('a')], [sr(1, 'provider', 'image', 'p', 'aaaaaaa1'), sr(2, 'marketplace', 'image', 'm', 'bbbbbbb2'), sr(3, 'marketplace', 'image', 'm', 'ccccccc3')]);
  assert.equal(compareSnapshots(before, after, { expectUnchanged: ['provider'], expectChanged: ['marketplace'] }).ok, true);
  assert.deepEqual(codes(compareSnapshots(before, after, { expectUnchanged: ['marketplace'] })), ['EXPECT_UNCHANGED_VIOLATED', 'EXPECT_UNCHANGED_VIOLATED']);
  assert.deepEqual(codes(compareSnapshots(before, after, { expectChanged: ['provider'] })), ['EXPECT_CHANGED_VIOLATED']);
});
test('compact snapshots (SSM output cap): same verdicts as full, mixed compact and full compare, tampering is still caught', () => {
  const rows = [pr('a', { checksum: 'a'.repeat(64) }), pr('b', { checksum: 'b'.repeat(64) })];
  const mk = (r, compact, sl = null) => buildSnapshot({ database: 'd', takenAt: 't', prismaLedger: r, serviceLedger: sl, compact });
  const c0 = mk(rows, true); assert.equal(c0.compact, true); assert.equal(c0.prismaLedger[0], `a|${'a'.repeat(COMPACT_CK)}|c`);
  assert.ok(JSON.stringify(c0).length < JSON.stringify(mk(rows, false)).length);
  assert.equal(compareSnapshots(c0, mk([...rows, pr('c')], true)).ok, true);
  assert.equal(compareSnapshots(mk(rows, false), mk([...rows, pr('c')], true)).ok, true, 'full before, compact after');
  assert.deepEqual(codes(compareSnapshots(c0, mk([rows[0]], true))), ['LEDGER_SHRUNK']);
  assert.deepEqual(codes(compareSnapshots(c0, mk([rows[0], { ...rows[1], checksum: `x${'b'.repeat(63)}` }], true))), ['CHECKSUM_CHANGED']);
  assert.deepEqual(codes(compareSnapshots(c0, mk([rows[0], { ...rows[1], finished: false }], true))), ['ROW_NOT_CLEAN']);
  assert.deepEqual(codes(compareSnapshots(c0, mk([rows[0], { ...rows[1], rolledBack: true }], true))), ['ROW_NOT_CLEAN']);
  // 230 rows (the TEST platform ledger size) stay far below the 24 KB SSM output cap
  const big = Array.from({ length: 230 }, (_, i) => pr(`2027123116${String(i).padStart(4, '0')}_owner_access_intent_outbox`, { checksum: 'f'.repeat(64) }));
  assert.ok(JSON.stringify(mk(big, true)).length < 18000, String(JSON.stringify(mk(big, true)).length));
});
test('compare CLI: exit 0 on OK, 6 on a violation, 3 on a missing file; works without a database or KX_ENV', () => {
  const d = mkdtempSync(join(tmpdir(), 'rl-'));
  try {
    const f = (n, s) => { const p = join(d, n); writeFileSync(p, JSON.stringify(s)); return p; };
    const a = f('a.json', snap([pr('a'), pr('b')])); const ok = f('ok.json', snap([pr('a'), pr('b'), pr('c')])); const bad = f('bad.json', snap([pr('a')]));
    assert.equal(run({}, 'compare', '--before', a, '--after', ok).status, 0);
    const r = run({}, 'compare', '--before', a, '--after', bad); assert.equal(r.status, 6); assert.match(r.stdout, /LEDGER_SHRUNK/);
    assert.equal(run({}, 'compare', '--before', a, '--after', join(d, 'nope.json')).status, 3);
  } finally { rmSync(d, { recursive: true, force: true }); }
});
test('refuses outside TEST and without DATABASE_URL, never prints the URL, unknown command refused', () => {
  const a = run({ KX_ENV: 'prod', DATABASE_URL: 'postgresql://u:SECRETPW@h/db' }, 'snapshot'); assert.equal(a.status, 3); assert.doesNotMatch(a.stdout + a.stderr, /SECRETPW/);
  assert.equal(run({ DATABASE_URL: 'postgresql://u:p@h/db' }, 'snapshot').status, 3);
  assert.equal(run({ KX_ENV: 'test' }, 'ensure').status, 3);
  assert.equal(run({ KX_ENV: 'test', DATABASE_URL: 'x' }, 'frobnicate').status, 3);
  const c = run({ KX_ENV: 'test', DATABASE_URL: 'postgresql://u:SECRETPW@127.0.0.1:1/nope' }, 'snapshot'); assert.equal(c.status, 3); assert.doesNotMatch(c.stdout + c.stderr, /SECRETPW/);
  const d = run({ KX_ENV: 'test', DATABASE_URL: 'postgresql://u:p@h/db' }, 'record-image', '--service', 'provider', '--name', 'platform-provider', '--tag', 'latest'); assert.equal(d.status, 3);
});

// ---------------------------------------------------------------- database tests (private throwaway Postgres)
const ADMIN = process.env.RELEASE_LEDGER_TEST_PG;
const dbTest = (name, fn) => test(name, { skip: ADMIN ? false : 'RELEASE_LEDGER_TEST_PG not set' }, fn);
let counter = 0;
async function withDb(fn) {
  const { default: pg } = await import('pg');
  const admin = new pg.Client({ connectionString: ADMIN }); await admin.connect();
  const name = `rl_${process.pid}_${Date.now()}_${counter++}`;
  await admin.query(`create database ${name}`);
  const u = new URL(ADMIN); u.pathname = `/${name}`; const url = u.toString();
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try { return await fn({ url, c }); } finally { await c.end().catch(() => {}); await admin.query(`drop database if exists ${name} with (force)`); await admin.end(); }
}
const env = (url) => ({ KX_ENV: 'test', DATABASE_URL: url });
const PRISMA_TABLE = `create table _prisma_migrations (id varchar(36) primary key, checksum varchar(64) not null, finished_at timestamptz, migration_name varchar(255) not null, logs text, rolled_back_at timestamptz, started_at timestamptz not null default now(), applied_steps_count integer not null default 0)`;
/** What `prisma migrate deploy` does for one migration: run the SQL, write the ledger row (checksum = sha256 of migration.sql, as Prisma does). */
async function applyMigration(c, dirName, sql) {
  if (!(await c.query("select to_regclass('public._prisma_migrations') is not null as x")).rows[0].x) await c.query(PRISMA_TABLE);
  await c.query(sql);
  await c.query('insert into _prisma_migrations (id, checksum, finished_at, migration_name, applied_steps_count) values ($1,$2,now(),$3,1)', [createHash('sha256').update(dirName).digest('hex').slice(0, 36), createHash('sha256').update(sql).digest('hex'), dirName]);
}
const snapshotVia = (url, out) => { const r = run(env(url), 'snapshot', '--out', out); assert.equal(r.status, 0, r.stdout + r.stderr); return JSON.parse(readFileSync(out, 'utf8')); };

dbTest('ensure: dry-run writes nothing; apply installs; second apply is idempotent; ledger lives outside public', async () => {
  await withDb(async ({ url, c }) => {
    assert.match(run(env(url), 'ensure').stdout, /status=PLANNED/);
    assert.equal((await c.query("select to_regclass('kiorly_release.service_ledger') is not null as x")).rows[0].x, false);
    assert.match(run(env(url), 'ensure', '--apply').stdout, /status=INSTALLED/);
    assert.match(run(env(url), 'ensure', '--apply').stdout, /wasInstalled=true/);
    assert.match(run(env(url), 'ensure').stdout, /ALREADY_INSTALLED/);
    assert.equal((await c.query("select count(*)::int as n from information_schema.tables where table_schema='public'")).rows[0].n, 0);
  });
});
dbTest('append-only: UPDATE, DELETE and TRUNCATE are refused by the database', async () => {
  await withDb(async ({ url, c }) => {
    run(env(url), 'ensure', '--apply');
    assert.match(run(env(url), 'record-image', '--service', 'provider', '--name', 'platform-provider', '--tag', 'abcdef12-provider', '--apply').stdout, /inserted=1/);
    for (const sql of ["update kiorly_release.service_ledger set ref='zzzzzzz9'", 'delete from kiorly_release.service_ledger', 'truncate kiorly_release.service_ledger']) await assert.rejects(() => c.query(sql), /append-only/, sql);
    assert.equal((await c.query('select count(*)::int as n from kiorly_release.service_ledger')).rows[0].n, 1);
  });
});
dbTest('record-image and record-migrations: dry-run writes nothing, apply is idempotent, needs ensure first', async () => {
  await withDb(async ({ url, c }) => {
    await applyMigration(c, '20260101000000_a', 'create table a (id int)');
    assert.match(run(env(url), 'record-migrations', '--service', 'provider').stdout, /PLANNED/);
    const early = run(env(url), 'record-migrations', '--service', 'provider', '--apply'); assert.equal(early.status, 3); assert.match(early.stdout, /run ensure/);
    run(env(url), 'ensure', '--apply');
    assert.match(run(env(url), 'record-migrations', '--service', 'provider').stdout, /new=1/);
    assert.match(run(env(url), 'record-migrations', '--service', 'provider', '--apply').stdout, /inserted=1/);
    assert.match(run(env(url), 'record-migrations', '--service', 'provider', '--apply').stdout, /inserted=0/);
    const img = ['record-image', '--service', 'marketplace', '--name', 'platform', '--tag', 'abcdef12', '--digest', `sha256:${'a'.repeat(64)}`, '--release-id', 'rel-1'];
    assert.match(run(env(url), ...img).stdout, /PLANNED.*alreadyRecorded=false/);
    assert.match(run(env(url), ...img, '--apply').stdout, /inserted=1/);
    assert.match(run(env(url), ...img, '--apply').stdout, /inserted=0/);
    assert.equal((await c.query('select count(*)::int as n from kiorly_release.service_ledger')).rows[0].n, 2);
  });
});
dbTest('shared ledger: only the Provider\'s own migration names are recorded with --only-dir', async () => {
  await withDb(async ({ url, c }) => {
    const own = readdirSync(MIG_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    await applyMigration(c, '20261119135817_init', 'create table marketplace_only (id int)');
    await applyMigration(c, own[2], 'create table provider_side (id int)');
    run(env(url), 'ensure', '--apply');
    assert.match(run(env(url), 'record-migrations', '--service', 'provider', '--only-dir', MIG_DIR, '--apply').stdout, /candidates=1 inserted=1/);
    assert.equal((await c.query("select name from kiorly_release.service_ledger where service='provider'")).rows[0].name, own[2]);
    assert.match(run(env(url), 'record-migrations', '--service', 'platform', '--apply').stdout, /candidates=2 inserted=2/);
  });
});
dbTest('snapshot --compact via the CLI is accepted by compare against a full snapshot', async () => {
  await withDb(async ({ url, c }) => {
    const d = mkdtempSync(join(tmpdir(), 'rl-'));
    try {
      await applyMigration(c, '20260101000000_a', 'create table a (id int)');
      const full = snapshotVia(url, join(d, 'f.json'));
      const r = run(env(url), 'snapshot', '--compact', '--out', join(d, 'c.json')); assert.equal(r.status, 0); assert.match(r.stdout, /compact=true/);
      const cmp = run({}, 'compare', '--before', join(d, 'f.json'), '--after', join(d, 'c.json')); assert.equal(cmp.status, 0, cmp.stdout); assert.match(cmp.stdout, /prismaLedgerSame=true/);
      assert.equal(full.compact, false);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
dbTest('snapshot works before the ledger is installed and when the Prisma ledger table is absent', async () => {
  await withDb(async ({ url }) => {
    const d = mkdtempSync(join(tmpdir(), 'rl-'));
    try { const s = snapshotVia(url, join(d, 's.json')); assert.equal(s.installed, false); assert.deepEqual(s.prismaLedger, []); assert.equal(s.serviceLedger, null); } finally { rmSync(d, { recursive: true, force: true }); }
  });
});

// Emulation of the database halves of G13 cases G and H (docs/B6_RELEASE_LEDGER.md, section Emulation). Container ids, readiness and the Marketplace boot-migrate are window-only.
dbTest('EMULATION case G + H (database halves): additive release, older image on the migrated schema, failing release refused, recovery recorded; ledger only grows', async () => {
  await withDb(async ({ url, c }) => {
    const d = mkdtempSync(join(tmpdir(), 'rl-'));
    try {
      const own = readdirSync(MIG_DIR, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
      // step 1: the Provider's real migrations on an empty own database, as `prisma migrate deploy` would; OLD image pin recorded
      for (const n of own) await applyMigration(c, n, readFileSync(join(MIG_DIR, n, 'migration.sql'), 'utf8'));
      run(env(url), 'ensure', '--apply');
      assert.match(run(env(url), 'record-migrations', '--service', 'provider', '--apply').stdout, new RegExp(`inserted=${own.length}`));
      const OLD = 'aaaaaaa1-provider'; const NEW = 'bbbbbbb2-provider';
      const pin = (tag, rel) => run(env(url), 'record-image', '--service', 'provider', '--name', 'platform-provider', '--tag', tag, '--release-id', rel, '--apply');
      assert.match(pin(OLD, 'rel-old').stdout, /inserted=1/);
      const s0 = snapshotVia(url, join(d, 's0.json'));
      // marketplace pin recorded too, to prove the other service stays untouched through the provider cases
      assert.match(run(env(url), 'record-image', '--service', 'marketplace', '--name', 'platform', '--tag', 'ccccccc3', '--release-id', 'rel-m', '--apply').stdout, /inserted=1/);
      const s0b = snapshotVia(url, join(d, 's0b.json'));
      // step 2: NEW release = an additive migration + the NEW pin
      const newMig = '20270101000000_b6_emulated_additive';
      const newSql = 'create table b6_emulated_additive (id int primary key, note text);';
      assert.deepEqual(additiveViolations([newMig], 'incremental', () => newSql), []);
      await applyMigration(c, newMig, newSql);
      assert.match(run(env(url), 'record-migrations', '--service', 'provider', '--apply').stdout, /inserted=1/);
      assert.match(pin(NEW, 'rel-new').stdout, /inserted=1/);
      const s1 = snapshotVia(url, join(d, 's1.json'));
      const up = compareSnapshots(s0b, s1, { expectUnchanged: ['marketplace'], expectChanged: ['provider'] });
      assert.equal(up.ok, true, JSON.stringify(up.violations)); assert.deepEqual(up.newPrismaRows, [newMig]);
      // step 3 (case G): the OLDER image runs on the migrated schema: it only reads what it knew (old tables), and its migrate step reports nothing pending
      assert.equal((await c.query('select count(*)::int as n from "DemoMarker"')).rows[0].n, 0); // an old-image read of a table it knows still works on the migrated schema
      const oldStep = spawnSync(process.execPath, [fileURLToPath(new URL('./provider-migrate.mjs', import.meta.url))], { env: { PATH: process.env.PATH, ...env(url) }, encoding: 'utf8' });
      assert.match(oldStep.stdout, /status=UP_TO_DATE/); assert.equal(oldStep.status, 0); // its own ledger is a subset of the migrated one: nothing pending, nothing written
      const s2 = snapshotVia(url, join(d, 's2.json'));
      const g = compareSnapshots(s1, s2);
      assert.equal(g.ok, true); assert.equal(s1.prismaLedgerSha256, s2.prismaLedgerSha256, 'ledger identical after the older image ran'); assert.deepEqual(g.newPrismaRows, []); assert.deepEqual(g.newServiceRows, []);
      // step 4 (case H): a failing release carries a destructive migration; the additive gate refuses it, nothing is applied
      const bad = additiveViolations(['20270102000000_bad'], 'incremental', () => 'ALTER TABLE b6_emulated_additive DROP COLUMN note;');
      assert.equal(bad.length, 1);
      const s3 = snapshotVia(url, join(d, 's3.json'));
      assert.equal(compareSnapshots(s2, s3).ok, true); assert.equal(s2.prismaLedgerSha256, s3.prismaLedgerSha256);
      // step 5: recovery is a re-release of the previous pin: a LATER row with the OLD tag; nothing shrank
      assert.match(pin(OLD, 'rel-recover').stdout, /inserted=1/);
      const s4 = snapshotVia(url, join(d, 's4.json'));
      const rec = compareSnapshots(s3, s4, { expectUnchanged: ['marketplace'], expectChanged: ['provider'] });
      assert.equal(rec.ok, true, JSON.stringify(rec.violations));
      assert.equal(s4.currentPins.provider['platform-provider'].tag, OLD); assert.equal(s4.currentPins.provider['platform-provider'].releaseId, 'rel-recover');
      assert.equal(compareSnapshots(s0, s4, { expectChanged: ['provider'] }).ok, true); // end to end: only grew
      // negative control on the real database: a forbidden manual delete would be caught by the database, a restored smaller snapshot by compare
      assert.ok(codes(compareSnapshots(s4, s0)).includes('LEDGER_SHRUNK'));
      assert.equal(compareSnapshots(s4, s0).ok, false);
      // the Prisma-visible schema (public) never contains the release ledger
      assert.equal((await c.query("select count(*)::int as n from information_schema.tables where table_schema='public' and table_name like '%service_ledger%'")).rows[0].n, 0);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
