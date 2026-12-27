#!/usr/bin/env node
// Vertical booking backfill (D09 wave 6 step P3, W528): copies VerticalBooking rows from the database that used to own them (the Marketplace's) into the PROVIDER database, which is the
// owner from now on. One-shot, IDEMPOTENT, additive (INSERT only), DRY-RUN by default, TEST only. The source is read only and never changed. Never prints a connection string; rows are
// named by id only (no sub, no organisation, no reference value is ever printed).
//   node scripts/vertical-booking-backfill.mjs plan                  classify every source row against the target, write nothing
//   node scripts/vertical-booking-backfill.mjs run   --apply         insert the MISSING rows (one transaction); an existing row is never updated
//   node scripts/vertical-booking-backfill.mjs verify                every source row exists identically in the target (counts, per-column equality, digest)
// Environment: SOURCE_DATABASE_URL (read only), DATABASE_URL (the provider database), KX_ENV=test for --apply (anything else refuses).
// Row outcomes: INSERT (missing in target), SAME (identical), CONFLICT (same id, different content: reported with the differing COLUMN NAMES, never overwritten), HOLDREF_CONFLICT (the unique
// holdRef is already used by another id: never overwritten). Any conflict exits 3 and --apply writes nothing. A row that only EXISTS in the target (written by the provider after the
// switch) is never touched and never an error: the target may be ahead of the source.
// While both services still share ONE database the source and the target are the same database: the table is already where the provider reads it (status SHARED_DATABASE, nothing to copy).
// Re-run after the freeze of provider writes to copy the delta: the run is insert-only, so a repeat inserts 0 rows when nothing is new.
// Exit codes: 0 ok (PLANNED, APPLIED, UP_TO_DATE, VERIFIED, SHARED_DATABASE), 2 usage / missing input, 3 conflicts, 4 refused (not TEST, table missing), 5 verification failed.
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const COLUMNS = ['id', 'sub', 'dependantId', 'product', 'registrationId', 'orgRef', 'providerName', 'serviceRef', 'serviceName', 'startsAt', 'endsAt', 'holdRef', 'holdId', 'status', 'expiresAt', 'bookingRef', 'depositRequiredMinor', 'currency', 'createdAt', 'updatedAt'];
const TIMESTAMPS = new Set(['startsAt', 'endsAt', 'expiresAt', 'createdAt', 'updatedAt']);
/** Timestamps are read as the server's text (`::text`), so equal rows compare equal byte for byte; a Date (a caller's own rows) is normalised to ISO. */
const norm = (v) => (v instanceof Date ? v.toISOString() : v ?? null);

/** Columns whose value differs between two rows (names only). `updatedAt` is compared like any other column. */
export function differingColumns(a, b) { return COLUMNS.filter((c) => String(norm(a[c])) !== String(norm(b[c]))); }

/**
 * Classify the source rows against the target rows. Pure (unit tested).
 * @returns {{ rows: { id: string, outcome: 'INSERT'|'SAME'|'CONFLICT'|'HOLDREF_CONFLICT', columns?: string[] }[], counts: Record<string, number> }}
 */
export function classifyRows(source, target) {
  const byId = new Map(target.map((r) => [r.id, r]));
  const byHold = new Map(target.map((r) => [r.holdRef, r]));
  const rows = [...source].sort((x, y) => (x.id < y.id ? -1 : 1)).map((s) => {
    const t = byId.get(s.id);
    if (t) { const columns = differingColumns(s, t); return columns.length ? { id: s.id, outcome: 'CONFLICT', columns } : { id: s.id, outcome: 'SAME' }; }
    if (byHold.has(s.holdRef)) return { id: s.id, outcome: 'HOLDREF_CONFLICT', columns: ['holdRef'] };
    return { id: s.id, outcome: 'INSERT' };
  });
  const counts = { INSERT: 0, SAME: 0, CONFLICT: 0, HOLDREF_CONFLICT: 0 };
  for (const r of rows) counts[r.outcome]++;
  return { rows, counts };
}

/** Digest of the table as the verify step compares it: id, account, product, organisation, holdRef, status, start and booking reference (the plan's digest set). Never printed with values. */
export function bookingDigest(rows) {
  const h = createHash('sha256');
  for (const r of [...rows].sort((x, y) => (x.id < y.id ? -1 : 1))) h.update([r.id, r.sub, r.product, r.orgRef, r.holdRef, r.status, norm(r.startsAt), r.bookingRef ?? ''].join('|')).update('\n');
  return h.digest('hex');
}

const q = (id) => `"${id.replace(/"/g, '""')}"`;
const COLS_SQL = COLUMNS.map(q).join(', ');
const sameDatabase = (a, b) => { const u = (s) => { const x = new URL(s); return `${x.hostname}:${x.port || 5432}${x.pathname}`; }; return u(a) === u(b); };
const dbName = (s) => new URL(s).pathname.slice(1);

async function readTable(client) {
  const t = await client.query(`SELECT to_regclass('public."VerticalBooking"') AS t`);
  if (!t.rows[0].t) return null;
  // timestamps come back as the server sent them (no Date round trip) so a copy is byte-exact
  return (await client.query(`SELECT ${COLUMNS.map((c) => (TIMESTAMPS.has(c) ? `${q(c)}::text AS ${q(c)}` : q(c))).join(', ')} FROM "VerticalBooking" ORDER BY "id"`)).rows;
}

export async function main(argv = process.argv.slice(2), env = process.env, log = console.log) {
  const cmd = argv[0]; const flag = (n) => argv.includes(`--${n}`);
  if (!['plan', 'run', 'verify'].includes(cmd)) { log('usage: vertical-booking-backfill.mjs plan|run|verify [--apply]'); return 2; }
  const src = env.SOURCE_DATABASE_URL; const dst = env.DATABASE_URL;
  if (!src || !dst) { log('SOURCE_DATABASE_URL and DATABASE_URL are required'); return 2; }
  if (sameDatabase(src, dst)) { log(JSON.stringify({ status: 'SHARED_DATABASE', note: 'source and target are the same database: the table is already where the provider reads it, nothing to copy', database: dbName(dst) })); return 0; }
  if (flag('apply') && env.KX_ENV !== 'test') { log('refused: --apply needs KX_ENV=test (live data moves only through the owner gate)'); return 4; }
  const { default: pg } = await import('pg');
  const a = new pg.Client({ connectionString: src }); const b = new pg.Client({ connectionString: dst });
  await a.connect(); await b.connect();
  try {
    await a.query('SET default_transaction_read_only = on'); // the source is never written, by construction
    const source = await readTable(a);
    if (!source) { log('refused: the source has no VerticalBooking table'); return 4; }
    const target = await readTable(b);
    if (!target) { log('refused: the target has no VerticalBooking table (run the provider migrations first)'); return 4; }
    if (cmd === 'verify') {
      const t = new Map(target.map((r) => [r.id, r]));
      const missing = source.filter((r) => !t.has(r.id)).map((r) => r.id);
      const differ = source.filter((r) => t.has(r.id) && differingColumns(r, t.get(r.id)).length).map((r) => r.id);
      const ok = !missing.length && !differ.length && bookingDigest(source) === bookingDigest(source.map((r) => t.get(r.id)).filter(Boolean));
      log(JSON.stringify({ status: ok ? 'VERIFIED' : 'MISMATCH', source: source.length, target: target.length, missing, differ, digest: bookingDigest(source) }));
      return ok ? 0 : 5;
    }
    const plan = classifyRows(source, target);
    const conflicts = plan.counts.CONFLICT + plan.counts.HOLDREF_CONFLICT;
    if (cmd === 'plan' || !flag('apply')) { log(JSON.stringify({ status: conflicts ? 'CONFLICTS' : 'PLANNED', dryRun: true, counts: plan.counts, rows: plan.rows.filter((r) => r.outcome !== 'SAME') })); return conflicts ? 3 : 0; }
    if (conflicts) { log(JSON.stringify({ status: 'CONFLICTS', applied: 0, counts: plan.counts, rows: plan.rows.filter((r) => r.outcome.endsWith('CONFLICT')) })); return 3; }
    const todo = new Set(plan.rows.filter((r) => r.outcome === 'INSERT').map((r) => r.id));
    let inserted = 0;
    await b.query('BEGIN');
    try {
      for (const r of source.filter((x) => todo.has(x.id))) {
        const res = await b.query(`INSERT INTO "VerticalBooking" (${COLS_SQL}) VALUES (${COLUMNS.map((_, i) => `$${i + 1}`).join(', ')}) ON CONFLICT DO NOTHING`, COLUMNS.map((c) => r[c]));
        inserted += res.rowCount ?? 0;
      }
      await b.query('COMMIT');
    } catch (e) { await b.query('ROLLBACK'); throw e; }
    log(JSON.stringify({ status: todo.size ? 'APPLIED' : 'UP_TO_DATE', inserted, counts: plan.counts }));
    return 0;
  } finally { await a.end(); await b.end(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().then((c) => process.exit(c), (e) => { console.error(String(e?.message ?? e).replace(/postgres(ql)?:\/\/\S+/g, '<url>')); process.exit(1); });
