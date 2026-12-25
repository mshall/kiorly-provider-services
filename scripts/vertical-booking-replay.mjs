#!/usr/bin/env node
// Vertical booking rollback REPLAY (D09 wave 6 step P5 gate G4, W532). After a restore of a pre-deletion backup of the Marketplace copy of VerticalBooking, this tool replays the
// transactions the PROVIDER (the owner) took AFTER the backup into the restored table with a NEWER-WINS upsert: a row missing from the restored copy is inserted, a row that the owner
// changed later is updated, a row the restored copy already has at the same or a newer version is never touched. DRY-RUN by default, IDEMPOTENT (a second run changes nothing),
// DETERMINISTIC (rows in id order, same input, same output and digest), never writes to the SOURCE (read-only session by construction), tenant-isolated, never prints a value.
//   node scripts/vertical-booking-replay.mjs plan   [--since <ISO>] [--org <orgRef>]                    classify every source row against the restored copy, write nothing
//   node scripts/vertical-booking-replay.mjs run    [--since <ISO>] [--org <orgRef>] --apply --confirm-target <database name>   write (one transaction)
//   node scripts/vertical-booking-replay.mjs verify [--since <ISO>] [--org <orgRef>]                    every source row exists in the restored copy at the same or a newer version
// Environment: KX_ENV=test for --apply (KX_ENV=live additionally needs P5_LIVE_GATE_RECORD, the recorded LIVE gate: no LIVE write exists without it), REPLAY_SOURCE_URL (the OWNER table: the provider database, read only) and REPLAY_TARGET_URL (the RESTORED copy, the only database that can be written, and only with --apply).
// Never reads the process environment for anything else; never prints a connection string (an error message is scrubbed).
// Version = `updatedAt` (the table has no version column). Per source row (compared with the restored row of the same id):
//   INSERT             the id is missing in the restored copy and its holdRef is free
//   UPDATE             the source `updatedAt` is STRICTLY newer and the row differs: the mutable columns are replaced, the identity columns must already be equal
//   SAME               identical
//   KEPT_TARGET_NEWER  the restored copy is newer than the source: kept, reported, never an error (a later write on the restored side is never overwritten)
//   Conflicts (exit 3, apply writes NOTHING, the rows are named by id and the COLUMN NAMES only):
//   TENANT_MISMATCH    same id but an identity column differs (sub, dependantId, product, registrationId, orgRef, holdRef, holdId, createdAt): a row never changes tenant
//   HOLDREF_CONFLICT   the unique holdRef is held by another id in the restored copy
//   SAME_VERSION_DIFFERENT  same `updatedAt`, different content: ambiguous, never overwritten
//   STATE_REGRESSION   a newer source row would move a terminal state (CONFIRMED, EXPIRED, RELEASED) back to HELD
//   BACKUP_GAP         with --since: a source row older than the backup is missing in the restored copy (the backup is incomplete)
// The write is also guarded INSIDE the statement (`ON CONFLICT ... DO UPDATE ... WHERE restored.updatedAt < source.updatedAt AND identity equal AND no regression`), so a restored row that
// changed between the plan and the write is still never overwritten with an older version.
// Exit codes: 0 ok (PLANNED, APPLIED, UP_TO_DATE, VERIFIED), 2 usage / missing input, 3 conflicts, 4 refused (same database, table missing, environment not authorised, write not confirmed), 5 verification failed.
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const COLUMNS = ['id', 'sub', 'dependantId', 'product', 'registrationId', 'orgRef', 'providerName', 'serviceRef', 'serviceName', 'startsAt', 'endsAt', 'holdRef', 'holdId', 'status', 'expiresAt', 'bookingRef', 'depositRequiredMinor', 'currency', 'createdAt', 'updatedAt'];
/** The columns that name WHO and WHAT the row is: a replay never changes them. */
export const IDENTITY = ['sub', 'dependantId', 'product', 'registrationId', 'orgRef', 'holdRef', 'holdId', 'createdAt'];
const MUTABLE = COLUMNS.filter((c) => c !== 'id' && !IDENTITY.includes(c));
const TERMINAL = ['CONFIRMED', 'EXPIRED', 'RELEASED'];
const TIMESTAMPS = new Set(['startsAt', 'endsAt', 'expiresAt', 'createdAt', 'updatedAt']);
const norm = (v) => (v instanceof Date ? v.toISOString() : v ?? null);
/** Milliseconds of a server timestamp text (`2026-12-25 10:00:00.5`, UTC, no zone) or a Date; NaN when unparseable. */
export const tsMs = (v) => (v instanceof Date ? v.getTime() : Date.parse(`${String(v).replace(' ', 'T')}${/[zZ]|[+-]\d\d(:?\d\d)?$/.test(String(v)) ? '' : 'Z'}`));
const cmpId = (x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);

export function differingColumns(a, b) { return COLUMNS.filter((c) => (TIMESTAMPS.has(c) ? tsMs(norm(a[c])) !== tsMs(norm(b[c])) : String(norm(a[c])) !== String(norm(b[c])))); }

/**
 * Classify the source (owner) rows against the restored rows. Pure (unit tested).
 * @param {object[]} source rows of the owner table (already limited to a tenant when `--org` is used)
 * @param {object[]} target rows of the restored copy
 * @param {{ since?: number }} [opt] since = backup time in ms: source rows not newer than it must already exist in the restored copy
 */
export function classifyReplay(source, target, opt = {}) {
  const byId = new Map(target.map((r) => [r.id, r]));
  const byHold = new Map(target.map((r) => [r.holdRef, r]));
  const rows = [...source].sort(cmpId).map((s) => {
    const t = byId.get(s.id);
    const sv = tsMs(s.updatedAt);
    if (!t) {
      if (opt.since !== undefined && sv <= opt.since) return { id: s.id, outcome: 'BACKUP_GAP', columns: [] };
      const holder = byHold.get(s.holdRef);
      if (holder && holder.id !== s.id) return { id: s.id, outcome: 'HOLDREF_CONFLICT', columns: ['holdRef'] };
      return { id: s.id, outcome: 'INSERT' };
    }
    const diff = differingColumns(s, t);
    const tenant = diff.filter((c) => IDENTITY.includes(c));
    if (tenant.length) return { id: s.id, outcome: 'TENANT_MISMATCH', columns: tenant };
    if (!diff.length) return { id: s.id, outcome: 'SAME' };
    const tv = tsMs(t.updatedAt);
    if (sv < tv) return { id: s.id, outcome: 'KEPT_TARGET_NEWER' };
    if (sv === tv) return { id: s.id, outcome: 'SAME_VERSION_DIFFERENT', columns: diff };
    if (TERMINAL.includes(t.status) && s.status === 'HELD') return { id: s.id, outcome: 'STATE_REGRESSION', columns: ['status'] };
    return { id: s.id, outcome: 'UPDATE', columns: diff };
  });
  const counts = { INSERT: 0, UPDATE: 0, SAME: 0, KEPT_TARGET_NEWER: 0, TENANT_MISMATCH: 0, HOLDREF_CONFLICT: 0, SAME_VERSION_DIFFERENT: 0, STATE_REGRESSION: 0, BACKUP_GAP: 0 };
  for (const r of rows) counts[r.outcome]++;
  const conflicts = counts.TENANT_MISMATCH + counts.HOLDREF_CONFLICT + counts.SAME_VERSION_DIFFERENT + counts.STATE_REGRESSION + counts.BACKUP_GAP;
  return { rows, counts, conflicts };
}

/** Digest of the planned change set (id, outcome, source version): the same input always gives the same digest, so two operators can compare a dry-run. */
export function planDigest(rows, source) {
  const v = new Map(source.map((r) => [r.id, String(norm(r.updatedAt))]));
  const h = createHash('sha256');
  for (const r of rows.filter((x) => x.outcome === 'INSERT' || x.outcome === 'UPDATE')) h.update(`${r.id}|${r.outcome}|${v.get(r.id)}\n`);
  return h.digest('hex');
}

const q = (id) => `"${id.replace(/"/g, '""')}"`;
const COLS_SQL = COLUMNS.map(q).join(', ');
/** The newer-wins upsert. The WHERE is the last line of defence: it holds even when the restored row changed after the plan was read. */
export const APPLY_SQL = `INSERT INTO "VerticalBooking" (${COLS_SQL}) VALUES (${COLUMNS.map((_, i) => `$${i + 1}`).join(', ')})
ON CONFLICT ("id") DO UPDATE SET ${MUTABLE.map((c) => `${q(c)} = EXCLUDED.${q(c)}`).join(', ')}
WHERE "VerticalBooking"."updatedAt" < EXCLUDED."updatedAt"
  AND ${IDENTITY.map((c) => `"VerticalBooking".${q(c)} IS NOT DISTINCT FROM EXCLUDED.${q(c)}`).join(' AND ')}
  AND NOT ("VerticalBooking"."status" IN ('CONFIRMED', 'EXPIRED', 'RELEASED') AND EXCLUDED."status" = 'HELD')`;

const dbKey = (s) => { const x = new URL(s); return `${x.hostname}:${x.port || 5432}${x.pathname}`; };
const dbName = (s) => decodeURIComponent(new URL(s).pathname.slice(1));
const scrub = (m) => String(m ?? '').replace(/postgres(ql)?:\/\/\S+/g, '<url>');

async function readTable(client, org) {
  const t = await client.query(`SELECT to_regclass('public."VerticalBooking"') AS t`);
  if (!t.rows[0].t) return null;
  // timestamps come back as the server sent them (no Date round trip); order and the optional tenant filter are in SQL so the read is the same on every run
  const where = org ? ' WHERE "orgRef" = $1' : '';
  return (await client.query(`SELECT ${COLUMNS.map((c) => (TIMESTAMPS.has(c) ? `${q(c)}::text AS ${q(c)}` : q(c))).join(', ')} FROM "VerticalBooking"${where} ORDER BY "id"`, org ? [org] : [])).rows;
}

function parseArgs(argv) {
  const opt = { cmd: argv[0], apply: false, since: undefined, org: undefined, confirm: undefined, bad: undefined };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') opt.apply = true;
    else if (a === '--since') opt.since = argv[++i];
    else if (a === '--org') opt.org = argv[++i];
    else if (a === '--confirm-target') opt.confirm = argv[++i];
    else opt.bad = a;
  }
  return opt;
}

export async function main(argv = process.argv.slice(2), env = process.env, log = console.log) {
  const o = parseArgs(argv);
  if (!['plan', 'run', 'verify'].includes(o.cmd) || o.bad) { log('usage: vertical-booking-replay.mjs plan|run|verify [--since <ISO time of the backup>] [--org <orgRef>] [--apply --confirm-target <restored database name>]'); return 2; }
  if (o.since !== undefined && Number.isNaN(tsMs(o.since))) { log('--since must be an ISO time'); return 2; }
  if (o.org !== undefined && !o.org) { log('--org needs a value'); return 2; }
  const src = env.REPLAY_SOURCE_URL; const dst = env.REPLAY_TARGET_URL;
  if (!src || !dst) { log('REPLAY_SOURCE_URL (the owner, read only) and REPLAY_TARGET_URL (the restored copy) are required'); return 2; }
  if (dbKey(src) === dbKey(dst)) { log(JSON.stringify({ status: 'REFUSED', reason: 'SAME_DATABASE', note: 'the owner and the restored copy must be different databases; a replay never targets the owner' })); return 4; }
  if (o.cmd !== 'run' && (o.apply || o.confirm)) { log('--apply only belongs to run'); return 2; }
  const since = o.since === undefined ? undefined : tsMs(o.since);
  const { default: pg } = await import('pg');
  const a = new pg.Client({ connectionString: src }); const b = new pg.Client({ connectionString: dst });
  await a.connect(); await b.connect();
  try {
    await a.query('SET default_transaction_read_only = on'); // the owner is never written, by construction
    if ((await a.query('SHOW transaction_read_only')).rows[0].transaction_read_only !== 'on') { log('refused: the source session is not read only'); return 4; }
    const source = await readTable(a, o.org);
    if (!source) { log(JSON.stringify({ status: 'REFUSED', reason: 'SOURCE_TABLE_MISSING' })); return 4; }
    const target = await readTable(b, undefined);
    if (!target) { log(JSON.stringify({ status: 'REFUSED', reason: 'TARGET_TABLE_MISSING', note: 'restore the backup first' })); return 4; }
    const plan = classifyReplay(source, target, { since });
    const base = { scope: o.org ? 'ORG' : 'ALL', source: source.length, restored: target.length, counts: plan.counts };
    const changes = plan.rows.filter((r) => r.outcome === 'INSERT' || r.outcome === 'UPDATE');
    const digest = planDigest(plan.rows, source);
    if (o.cmd === 'verify') {
      const bad = plan.rows.filter((r) => r.outcome !== 'SAME' && r.outcome !== 'KEPT_TARGET_NEWER').map((r) => ({ id: r.id, outcome: r.outcome, ...(r.columns ? { columns: r.columns } : {}) }));
      log(JSON.stringify({ status: bad.length ? 'MISMATCH' : 'VERIFIED', ...base, rows: bad }));
      return bad.length ? 5 : 0;
    }
    if (o.cmd === 'plan' || !o.apply) {
      log(JSON.stringify({ status: plan.conflicts ? 'CONFLICTS' : 'PLANNED', dryRun: true, ...base, digest, rows: plan.rows.filter((r) => r.outcome !== 'SAME') }));
      return plan.conflicts ? 3 : 0;
    }
    // like the backfill: a write needs KX_ENV=test; a LIVE write also needs the recorded P5 gate record (P5_LIVE_GATE_RECORD), which only the owner of the LIVE gate can name
    if (env.KX_ENV !== 'test' && !(env.KX_ENV === 'live' && env.P5_LIVE_GATE_RECORD)) { log(JSON.stringify({ status: 'REFUSED', reason: 'ENVIRONMENT_NOT_AUTHORISED', note: 'write needs KX_ENV=test, or KX_ENV=live with P5_LIVE_GATE_RECORD naming the recorded gate' })); return 4; }
    if (o.confirm !== dbName(dst)) { log(JSON.stringify({ status: 'REFUSED', reason: 'WRITE_NOT_CONFIRMED', note: 'pass --confirm-target with the exact name of the restored database' })); return 4; }
    if (plan.conflicts) { log(JSON.stringify({ status: 'CONFLICTS', applied: 0, ...base, digest, rows: plan.rows.filter((r) => !['SAME', 'INSERT', 'UPDATE', 'KEPT_TARGET_NEWER'].includes(r.outcome)) })); return 3; }
    const todo = new Set(changes.map((r) => r.id));
    let written = 0;
    await b.query('BEGIN');
    try {
      for (const r of source.filter((x) => todo.has(x.id))) written += (await b.query(APPLY_SQL, COLUMNS.map((c) => r[c]))).rowCount ?? 0;
      if (written !== todo.size) throw Object.assign(new Error(`the restored copy changed during the replay (${written} of ${todo.size} rows written); nothing was kept`), { code: 'RACE' });
      await b.query('COMMIT');
    } catch (e) {
      await b.query('ROLLBACK');
      if (e.code === 'RACE') { log(JSON.stringify({ status: 'ABORTED', applied: 0, reason: 'RESTORED_COPY_CHANGED', ...base, digest })); return 3; }
      throw e;
    }
    log(JSON.stringify({ status: todo.size ? 'APPLIED' : 'UP_TO_DATE', written, ...base, digest }));
    return 0;
  } finally { await a.end(); await b.end(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().then((c) => process.exit(c), (e) => { console.error(scrub(e?.message ?? e)); process.exit(1); });
