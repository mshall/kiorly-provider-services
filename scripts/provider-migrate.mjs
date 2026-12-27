#!/usr/bin/env node
// Guarded Provider schema migration step (W189, AH-C2 R3). One-shot, idempotent, additive-only, TEST only. DRY-RUN by default.
//   node scripts/provider-migrate.mjs            plan only: reads the database, writes nothing
//   node scripts/provider-migrate.mjs --apply    applies the pending Provider migrations with `prisma7 migrate deploy` (cwd apps/api), then re-reads the ledger
// Environment: KX_ENV=test (anything else refuses), DATABASE_URL (from the host env file via the deploy tooling; NEVER printed, only the database name is).
// The Provider owns its own migrations and its own `_prisma_migrations` ledger in its own database (AH-C2). While the Provider still shares the platform database,
// that database holds the Marketplace's single ledger: this step then does NOTHING (status SKIPPED_SHARED_LEDGER) and never runs the Provider baseline into it.
// Exit codes: 0 ok (UP_TO_DATE, PLANNED, APPLIED, SKIPPED_SHARED_LEDGER), 3 refused (not TEST / missing input), 4 unmanaged database, 5 ledger not clean,
// 6 non-additive pending migration, 7 apply or verification failed.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Initial schema of an EMPTY own database: it contains stored-function bodies with DELETE statements and is exempt from the additive scan (by name, only in EMPTY_OWN_DB mode). */
export const INITIAL_MIGRATIONS = ['00000000000000_baseline', '00000000000001_baseline_supplement'];
/** Statements that are never allowed in a pending migration (expand now, contract later in a separately approved step). */
export const DESTRUCTIVE = [
  /\bDROP\s+TABLE\b/i, /\bDROP\s+COLUMN\b/i, /\bDROP\s+SCHEMA\b/i, /\bDROP\s+DATABASE\b/i, /\bTRUNCATE\b/i, /\bDELETE\s+FROM\b/i,
  /\bALTER\s+TABLE\b[^;]*\bRENAME\b/i, /\bDROP\s+TYPE\b/i, /\bALTER\s+COLUMN\b[^;]*\bTYPE\b/i,
];
const strip = (sql) => sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');

/** @returns {string[]} the destructive patterns found in one migration's SQL (comments ignored) */
export function destructiveIn(sql) { const s = strip(sql); return DESTRUCTIVE.filter((r) => r.test(s)).map((r) => r.source); }

/**
 * Decide what to do from the observed database state. Pure function (unit tested).
 * @param {{ localMigrations: string[], hasLedger: boolean, publicTables: number, ledger: {name: string, finished: boolean, rolledBack: boolean}[] }} s
 */
export function classify(s) {
  const local = [...s.localMigrations].sort();
  if (!s.hasLedger) {
    if (s.publicTables > 0) return { status: 'UNMANAGED_DATABASE', exit: 4, pending: [], mode: 'none', reason: 'tables exist but there is no _prisma_migrations ledger: refusing to run a baseline into a populated database' };
    return { status: 'EMPTY_OWN_DB', exit: 0, pending: local, mode: 'initial', reason: 'empty database: the full Provider ledger is created' };
  }
  const bad = s.ledger.filter((r) => !r.finished || r.rolledBack);
  if (bad.length) return { status: 'LEDGER_NOT_CLEAN', exit: 5, pending: [], mode: 'none', reason: `${bad.length} unfinished or rolled-back ledger row(s): resolve by hand, never auto-apply` };
  const applied = new Set(s.ledger.map((r) => r.name));
  const overlap = local.filter((n) => applied.has(n));
  if (applied.size > 0 && overlap.length === 0) return { status: 'SKIPPED_SHARED_LEDGER', exit: 0, pending: [], mode: 'none', reason: 'the ledger holds none of the Provider migration names: this database carries another service\'s ledger (shared platform database); nothing is applied here' };
  const pending = local.filter((n) => !applied.has(n));
  return pending.length ? { status: 'PENDING', exit: 0, pending, mode: 'incremental', reason: `${pending.length} pending` } : { status: 'UP_TO_DATE', exit: 0, pending: [], mode: 'none', reason: 'nothing pending' };
}

/** Additive gate over the pending migrations. @returns {{name: string, patterns: string[]}[]} violations */
export function additiveViolations(pending, mode, readSql) {
  const out = [];
  for (const n of pending) {
    if (mode === 'initial' && INITIAL_MIGRATIONS.includes(n)) continue;
    const p = destructiveIn(readSql(n));
    if (p.length) out.push({ name: n, patterns: p });
  }
  return out;
}

/** F1 (W540): the Pay ledger has one owner. A freshly created own Provider database starts with the Pay write guard ON (the row triggers of migration 20271225900001 refuse money-state writes). Rollback: ALTER DATABASE <db> RESET kiorly.pay_ledger_guard. */
export const PAY_GUARD_SETTING = 'kiorly.pay_ledger_guard';
export const quoteIdent = (n) => `"${String(n).replace(/"/g, '""')}"`;
export const payGuardStatement = (database) => `ALTER DATABASE ${quoteIdent(database)} SET ${PAY_GUARD_SETTING} = 'deny'`;
/** Only an EMPTY own database gets the default, and only unless PROVIDER_PAY_LEDGER_GUARD says allow/off (an explicit, recorded decision). */
/** The own-database owner role may not set a custom parameter (SQLSTATE 42501: only a superuser can; measured on TEST, W547). The migration is already applied then, so say exactly what to run. */
export const payGuardFailureNote = (code, database) => (String(code) === '42501'
  ? `the migration IS applied; the database owner role may not set a custom parameter (SQLSTATE 42501, only a superuser can). Run this one statement as a superuser: ${payGuardStatement(database)}`
  : `the migration IS applied; the guard could not be set (${String(code)}); set it as a database administrator: ${payGuardStatement(database)}`);
export const wantsPayGuard = (status, env) => status === 'EMPTY_OWN_DB' && !['allow', 'off', 'false', '0'].includes(String(env.PROVIDER_PAY_LEDGER_GUARD ?? '').trim().toLowerCase());

const dbName = (url) => { try { return decodeURIComponent(new URL(url).pathname.replace(/^\//, '')) || '(none)'; } catch { return '(unparsable)'; } };
const say = (m) => process.stdout.write(`${m}\n`);

async function readState(url, local) {
  const { default: pg } = await import('pg');
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 15000 });
  try {
    await c.connect();
    const hasLedger = (await c.query("select to_regclass('public._prisma_migrations') is not null as x")).rows[0].x;
    const publicTables = Number((await c.query("select count(*)::int as n from information_schema.tables where table_schema='public' and table_type='BASE TABLE' and table_name <> '_prisma_migrations'")).rows[0].n);
    const ledger = hasLedger ? (await c.query('select migration_name as name, finished_at is not null as finished, rolled_back_at is not null as "rolledBack" from _prisma_migrations')).rows : [];
    return { localMigrations: local, hasLedger, publicTables, ledger };
  } finally { await c.end().catch(() => {}); }
}

export async function main(argv, env = process.env) {
  const apply = argv.includes('--apply');
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const dir = join(root, 'apps/api/prisma/migrations');
  if ((env.KX_ENV ?? '').trim() !== 'test') { say('PROVIDER_MIGRATE status=REFUSED reason=KX_ENV must be test (this step is TEST only)'); return 3; }
  if (!(env.DATABASE_URL ?? '').trim()) { say('PROVIDER_MIGRATE status=REFUSED reason=DATABASE_URL is not set'); return 3; }
  if (!existsSync(dir)) { say('PROVIDER_MIGRATE status=REFUSED reason=migrations directory not found'); return 3; }
  const local = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  const database = dbName(env.DATABASE_URL);
  let state;
  try { state = await readState(env.DATABASE_URL, local); } catch (e) { say(`PROVIDER_MIGRATE status=REFUSED database=${database} reason=cannot read the database (${String(e?.code ?? e?.name ?? 'error')})`); return 3; }
  const d = classify(state);
  const line = (status, extra = '') => say(`PROVIDER_MIGRATE status=${status} database=${database} local=${local.length} applied=${state.ledger.length} pending=${d.pending.length} mode=${apply ? 'apply' : 'dry-run'}${extra}`);
  if (d.exit !== 0 || d.status === 'SKIPPED_SHARED_LEDGER' || d.status === 'UP_TO_DATE') { line(d.status, ` reason=${JSON.stringify(d.reason)}`); return d.exit; }
  const readSql = (n) => readFileSync(join(dir, n, 'migration.sql'), 'utf8');
  const viol = additiveViolations(d.pending, d.mode, readSql);
  if (viol.length) { line('NOT_ADDITIVE', ` offending=${viol.map((v) => v.name).join(',')}`); for (const v of viol) say(`  ${v.name}: ${v.patterns.join(' | ')}`); return 6; }
  for (const n of d.pending) say(`  pending: ${n}`);
  if (!apply) { line('PLANNED', ' (dry-run: nothing written; pass --apply)'); return 0; }
  const r = spawnSync('npx', ['prisma7', 'migrate', 'deploy'], { cwd: join(root, 'apps/api'), env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  // prisma output can echo the datasource: print only a scrubbed tail
  const scrub = (t) => String(t).split(env.DATABASE_URL).join('<DATABASE_URL>').split('\n').slice(-8).join('\n');
  if (r.status !== 0) { line('APPLY_FAILED', ` exit=${r.status}`); say(scrub(r.stderr || r.stdout)); return 7; }
  const after = classify(await readState(env.DATABASE_URL, local));
  if (after.pending.length) { line('VERIFY_FAILED', ` stillPending=${after.pending.length}`); return 7; }
  if (wantsPayGuard(d.status, env)) {
    const { default: pg } = await import('pg');
    const c = new pg.Client({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 15000 });
    try { await c.connect(); await c.query(payGuardStatement((await c.query('select current_database() as d')).rows[0].d)); } catch (e) { const code = String(e?.code ?? e?.name ?? 'error'); line('PAY_GUARD_FAILED', ` reason=${JSON.stringify(code)}`); say(`  ${payGuardFailureNote(code, database)}`); return 7; } finally { await c.end().catch(() => {}); }
    say(`PROVIDER_MIGRATE payLedgerGuard=deny database=${database} (set as the database default; new sessions pick it up; rollback: ALTER DATABASE ... RESET ${PAY_GUARD_SETTING})`);
  }
  line('APPLIED');
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { say(`PROVIDER_MIGRATE status=ERROR reason=${String(e?.message ?? e).split(process.env.DATABASE_URL ?? '\u0000').join('<DATABASE_URL>')}`); process.exit(7); });
