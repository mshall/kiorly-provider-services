#!/usr/bin/env node
// B6 release ledger (W263, AH-C2 B6, G13 cases G and H). Design: docs/B6_RELEASE_LEDGER.md. Additive, append-only, TEST only, DRY-RUN by default for writes.
//   node scripts/release-ledger.mjs ensure [--apply]
//   node scripts/release-ledger.mjs record-migrations --service <s> [--only-dir <migrations dir>] [--apply]
//   node scripts/release-ledger.mjs record-image --service <s> --name <n> --tag <pinned sha> [--digest sha256:<64 hex>] [--release-id <r>] [--by <text>] [--apply]
//   node scripts/release-ledger.mjs snapshot [--out <file>] [--compact]      (compact: one short string per migration row, for the ~24 KB SSM output cap)
//   node scripts/release-ledger.mjs compare --before <a.json> --after <b.json> [--expect-unchanged s1,s2] [--expect-changed s1,s2]     (pure, no database)
// Environment (database commands): KX_ENV=test (anything else refuses), DATABASE_URL (never printed; only the database name is).
// Exit codes: 0 ok, 3 refused (not TEST, missing or invalid input), 6 ledger violation found by compare, 7 database or apply failure.
// The ledger table lives in its own schema `kiorly_release`, outside `public`: Prisma (migrate diff, drift checks) and provider-migrate.mjs (counts public tables) never see it.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCHEMA = 'kiorly_release';
export const TABLE = `${SCHEMA}.service_ledger`;
export const PINNED_TAG = /^[0-9a-f]{7,40}(-(provider|provider-svc|marketplace|provider-migrate))?$/;
export const COMPACT_CK = 12;
const SERVICE_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{1,99}$/;
const DIGEST_RE = /^(sha256:[0-9a-f]{64})?$/;
const RELEASE_RE = /^[A-Za-z0-9._:-]{0,80}$/;
const BY_RE = /^[\x20-\x7e]{0,120}$/;

export const ENSURE_SQL = [
  `create schema if not exists ${SCHEMA}`,
  `create table if not exists ${TABLE} (
    id bigint generated always as identity primary key,
    service text not null check (service ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
    kind text not null check (kind in ('migration','image')),
    name text not null,
    ref text not null,
    digest text not null default '',
    release_id text not null default '',
    recorded_by text not null default '',
    recorded_at timestamptz not null default now(),
    unique (service, kind, name, ref, digest, release_id)
  )`,
  `create or replace function ${SCHEMA}.forbid_change() returns trigger language plpgsql as $f$ begin raise exception '${TABLE} is append-only (B6)'; end $f$`,
  `drop trigger if exists service_ledger_no_row_change on ${TABLE}`,
  `create trigger service_ledger_no_row_change before update or delete on ${TABLE} for each row execute function ${SCHEMA}.forbid_change()`,
  `drop trigger if exists service_ledger_no_truncate on ${TABLE}`,
  `create trigger service_ledger_no_truncate before truncate on ${TABLE} for each statement execute function ${SCHEMA}.forbid_change()`,
];

const say = (m) => process.stdout.write(`${m}\n`);
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const dbName = (url) => { try { return decodeURIComponent(new URL(url).pathname.replace(/^\//, '')) || '(none)'; } catch { return '(unparsable)'; } };
const scrubWith = (url) => (t) => (url ? String(t).split(url).join('<DATABASE_URL>') : String(t));

/** Minimal flag parser: `--key value` and boolean `--key`. */
export function parseArgs(argv) {
  const out = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const key = a.slice(2);
    if (key === 'apply') { out.flags.apply = true; continue; }
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) { out.flags[key] = ''; continue; }
    out.flags[key] = v; i += 1;
  }
  return out;
}

/** @returns {string[]} problems with a record-image request (empty = valid) */
export function validateImageRequest(f) {
  const errs = [];
  if (!SERVICE_RE.test(f.service ?? '')) errs.push('service must match [a-z0-9][a-z0-9-]{1,39}');
  if (!NAME_RE.test(f.name ?? '')) errs.push('name is missing or invalid');
  if (!PINNED_TAG.test(f.tag ?? '')) errs.push('tag must be a pinned commit sha (7-40 hex, optional -provider, -provider-svc, -marketplace or -provider-migrate); latest and branch names are refused');
  if (!DIGEST_RE.test(f.digest ?? '')) errs.push('digest must be empty or sha256:<64 hex>');
  if (!RELEASE_RE.test(f['release-id'] ?? '')) errs.push('release-id has invalid characters');
  if (!BY_RE.test(f.by ?? '')) errs.push('by must be printable ASCII, at most 120 characters');
  return errs;
}

const stableRows = (rows) => rows.map((r) => ({ id: String(r.id), service: r.service, kind: r.kind, name: r.name, ref: r.ref, digest: r.digest, releaseId: r.releaseId, recordedBy: r.recordedBy, recordedAt: r.recordedAt }));

/** Current pin per service and image name: the image row with the highest id. */
export function currentPins(rows) {
  const best = new Map();
  for (const r of rows ?? []) {
    if (r.kind !== 'image') continue;
    const k = `${r.service}\u0000${r.name}`;
    const cur = best.get(k);
    if (!cur || BigInt(r.id) > BigInt(cur.id)) best.set(k, r);
  }
  const out = {};
  for (const r of best.values()) { out[r.service] ??= {}; out[r.service][r.name] = { tag: r.ref, digest: r.digest, releaseId: r.releaseId }; }
  return out;
}

/** Build a snapshot object from observed rows. Pure (unit tested). */
export function buildSnapshot({ database, takenAt, prismaLedger, serviceLedger, compact = false }) {
  const full = [...prismaLedger].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).map((r) => ({ name: r.name, checksum: r.checksum ?? '', finished: !!r.finished, rolledBack: !!r.rolledBack }));
  // compact (for the SSM output cap of about 24 KB): one string per row, name|first 12 checksum characters|c clean, u unfinished, r rolled back
  const pl = compact ? full.map((r) => `${r.name}|${r.checksum.slice(0, COMPACT_CK)}|${r.rolledBack ? 'r' : r.finished ? 'c' : 'u'}`) : full;
  const sl = serviceLedger === null ? null : stableRows(serviceLedger).sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
  return {
    schemaVersion: 1,
    compact,
    database,
    takenAt,
    installed: sl !== null,
    prismaLedger: pl,
    prismaLedgerSha256: sha256(JSON.stringify(pl)),
    serviceLedger: sl,
    serviceLedgerSha256: sl === null ? null : sha256(JSON.stringify(sl.map(({ recordedAt, ...r }) => r))),
    currentPins: sl === null ? {} : currentPins(sl),
  };
}

/** Rows of either snapshot form as {name, ck, finished, rolledBack}; checksums are cut to the shortest length present so a compact and a full snapshot compare. */
export function normalizePrisma(snap, ckLen = Infinity) {
  return snap.prismaLedger.map((r) => {
    if (typeof r === 'string') { const [name, ck, f] = r.split('|'); return { name, ck: ck.slice(0, ckLen), finished: f === 'c', rolledBack: f === 'r' }; }
    return { name: r.name, ck: r.checksum.slice(0, ckLen), finished: r.finished, rolledBack: r.rolledBack };
  });
}
const ckLenOf = (a, b) => (a.compact || b.compact ? COMPACT_CK : Infinity);

/**
 * Compare two snapshots. Pure. Violation codes: LEDGER_SHRUNK, CHECKSUM_CHANGED, ROW_NOT_CLEAN, SERVICE_LEDGER_REWRITTEN, EXPECT_UNCHANGED_VIOLATED, EXPECT_CHANGED_VIOLATED.
 * @returns {{ ok: boolean, violations: {code: string, detail: string}[], newPrismaRows: string[], newServiceRows: object[] }}
 */
export function compareSnapshots(before, after, { expectUnchanged = [], expectChanged = [] } = {}) {
  const v = [];
  const add = (code, detail) => v.push({ code, detail });
  const L = ckLenOf(before, after);
  const bp = normalizePrisma(before, L); const ap = normalizePrisma(after, L);
  const afterByName = new Map(ap.map((r) => [r.name, r]));
  for (const b of bp) {
    const a = afterByName.get(b.name);
    if (!a) { add('LEDGER_SHRUNK', `migration ${b.name} was in the ledger before and is gone`); continue; }
    if (a.ck !== b.ck) add('CHECKSUM_CHANGED', `migration ${b.name}: checksum differs`);
  }
  for (const a of ap) if (!a.finished || a.rolledBack) add('ROW_NOT_CLEAN', `migration ${a.name} is unfinished or rolled back`);
  const newPrismaRows = ap.filter((a) => !bp.some((b) => b.name === a.name)).map((a) => a.name);
  let newServiceRows = [];
  if (before.serviceLedger !== null) {
    if (after.serviceLedger === null) add('SERVICE_LEDGER_REWRITTEN', 'the service ledger existed before and is not installed after');
    else {
      const afterById = new Map(after.serviceLedger.map((r) => [String(r.id), r]));
      for (const b of before.serviceLedger) {
        const a = afterById.get(String(b.id));
        if (!a || JSON.stringify(a) !== JSON.stringify(b)) add('SERVICE_LEDGER_REWRITTEN', `service ledger row ${b.id} (${b.service} ${b.kind} ${b.name}) is missing or changed`);
      }
    }
  }
  if (after.serviceLedger !== null) {
    const beforeIds = new Set((before.serviceLedger ?? []).map((r) => String(r.id)));
    newServiceRows = after.serviceLedger.filter((r) => !beforeIds.has(String(r.id)));
  }
  for (const s of expectUnchanged) {
    const added = newServiceRows.filter((r) => r.service === s);
    if (added.length) add('EXPECT_UNCHANGED_VIOLATED', `service ${s} gained ${added.length} ledger row(s)`);
    if (JSON.stringify(before.currentPins?.[s] ?? {}) !== JSON.stringify(after.currentPins?.[s] ?? {})) add('EXPECT_UNCHANGED_VIOLATED', `service ${s} current pin changed`);
  }
  for (const s of expectChanged) if (!newServiceRows.some((r) => r.service === s)) add('EXPECT_CHANGED_VIOLATED', `service ${s} gained no ledger row`);
  return { ok: v.length === 0, violations: v, newPrismaRows, newServiceRows };
}

async function connect(url) {
  const { default: pg } = await import('pg');
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 15000 });
  await c.connect();
  return c;
}

async function readState(c) {
  const hasPrisma = (await c.query("select to_regclass('public._prisma_migrations') is not null as x")).rows[0].x;
  const prismaLedger = hasPrisma
    ? (await c.query('select migration_name as name, checksum, finished_at is not null as finished, rolled_back_at is not null as "rolledBack" from public._prisma_migrations')).rows
    : [];
  const installed = (await c.query(`select to_regclass('${TABLE}') is not null as x`)).rows[0].x;
  const serviceLedger = installed
    ? (await c.query(`select id::text as id, service, kind, name, ref, digest, release_id as "releaseId", recorded_by as "recordedBy", to_char(recorded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "recordedAt" from ${TABLE} order by id`)).rows
    : null;
  return { hasPrisma, installed, prismaLedger, serviceLedger };
}

const list = (s) => String(s ?? '').split(',').map((x) => x.trim()).filter(Boolean);

async function cmdCompare(f) {
  if (!f.before || !f.after) { say('RELEASE_LEDGER status=REFUSED reason=--before and --after are required'); return 3; }
  let a; let b;
  try { a = JSON.parse(readFileSync(f.before, 'utf8')); b = JSON.parse(readFileSync(f.after, 'utf8')); } catch { say('RELEASE_LEDGER status=REFUSED reason=a snapshot file is missing or not JSON'); return 3; }
  if (a?.schemaVersion !== 1 || b?.schemaVersion !== 1) { say('RELEASE_LEDGER status=REFUSED reason=snapshot schemaVersion must be 1'); return 3; }
  const r = compareSnapshots(a, b, { expectUnchanged: list(f['expect-unchanged']), expectChanged: list(f['expect-changed']) });
  say(`RELEASE_LEDGER compare status=${r.ok ? 'OK' : 'VIOLATION'} violations=${r.violations.length} newMigrations=${r.newPrismaRows.length} newServiceRows=${r.newServiceRows.length} prismaLedgerSame=${JSON.stringify(normalizePrisma(a, ckLenOf(a, b))) === JSON.stringify(normalizePrisma(b, ckLenOf(a, b)))}`);
  for (const x of r.violations) say(`  ${x.code}: ${x.detail}`);
  return r.ok ? 0 : 6;
}

export async function main(argv, env = process.env) {
  const { _: [cmd], flags: f } = parseArgs(argv);
  if (cmd === 'compare') return cmdCompare(f);
  if (!['ensure', 'record-migrations', 'record-image', 'snapshot'].includes(cmd)) { say('RELEASE_LEDGER status=REFUSED reason=usage: ensure | record-migrations | record-image | snapshot | compare'); return 3; }
  if ((env.KX_ENV ?? '').trim() !== 'test') { say('RELEASE_LEDGER status=REFUSED reason=KX_ENV must be test (this tool is TEST only)'); return 3; }
  const url = (env.DATABASE_URL ?? '').trim();
  if (!url) { say('RELEASE_LEDGER status=REFUSED reason=DATABASE_URL is not set'); return 3; }
  const apply = f.apply === true;
  const database = dbName(url);
  const scrub = scrubWith(url);
  let image = null;
  if (cmd === 'record-image') {
    image = f;
    const errs = validateImageRequest(f);
    if (errs.length) { say(`RELEASE_LEDGER status=REFUSED reason=${JSON.stringify(errs.join('; '))}`); return 3; }
  }
  let onlyNames = null;
  if (cmd === 'record-migrations') {
    if (!SERVICE_RE.test(f.service ?? '')) { say('RELEASE_LEDGER status=REFUSED reason=--service is required (lower-case name)'); return 3; }
    if (f['only-dir'] !== undefined) {
      const d = resolve(f['only-dir']);
      if (!f['only-dir'] || !existsSync(d)) { say('RELEASE_LEDGER status=REFUSED reason=--only-dir not found'); return 3; }
      onlyNames = new Set(readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name));
    }
  }
  let c;
  try { c = await connect(url); } catch (e) { say(`RELEASE_LEDGER status=REFUSED database=${database} reason=cannot connect (${String(e?.code ?? e?.name ?? 'error')})`); return 3; }
  try {
    const st = await readState(c);
    if (cmd === 'snapshot') {
      const snap = buildSnapshot({ database, takenAt: new Date().toISOString(), prismaLedger: st.prismaLedger, serviceLedger: st.serviceLedger, compact: f.compact !== undefined });
      const text = `${f.compact !== undefined ? JSON.stringify(snap) : JSON.stringify(snap, null, 2)}\n`;
      if (f.out) { writeFileSync(f.out, text); say(`RELEASE_LEDGER snapshot status=OK database=${database} prismaRows=${snap.prismaLedger.length} serviceRows=${snap.serviceLedger?.length ?? 'not-installed'} compact=${snap.compact} prismaLedgerSha256=${snap.prismaLedgerSha256} out=${f.out}`); } else process.stdout.write(text);
      return 0;
    }
    if (cmd === 'ensure') {
      if (!apply) { say(`RELEASE_LEDGER ensure status=${st.installed ? 'ALREADY_INSTALLED' : 'PLANNED'} database=${database} mode=dry-run`); return 0; }
      for (const sql of ENSURE_SQL) await c.query(sql);
      say(`RELEASE_LEDGER ensure status=INSTALLED database=${database} mode=apply wasInstalled=${st.installed}`);
      return 0;
    }
    if (!st.installed && !apply) { say(`RELEASE_LEDGER ${cmd} status=PLANNED database=${database} mode=dry-run note="ledger not installed: run ensure --apply first"`); return 0; }
    if (!st.installed) { say(`RELEASE_LEDGER ${cmd} status=REFUSED database=${database} reason="ledger not installed: run ensure --apply first"`); return 3; }
    if (cmd === 'record-migrations') {
      const rows = st.prismaLedger.filter((r) => r.finished && !r.rolledBack && (!onlyNames || onlyNames.has(r.name)));
      const known = new Set(st.serviceLedger.filter((r) => r.service === f.service && r.kind === 'migration').map((r) => `${r.name}\u0000${r.ref}`));
      const fresh = rows.filter((r) => !known.has(`${r.name}\u0000${r.checksum ?? ''}`));
      if (!apply) { say(`RELEASE_LEDGER record-migrations status=PLANNED database=${database} service=${f.service} candidates=${rows.length} new=${fresh.length} mode=dry-run`); return 0; }
      let inserted = 0;
      await c.query('begin');
      try {
        for (const r of fresh) {
          const res = await c.query(`insert into ${TABLE} (service, kind, name, ref, recorded_by) values ($1,'migration',$2,$3,$4) on conflict do nothing`, [f.service, r.name, r.checksum ?? '', String(f.by ?? '')]);
          inserted += res.rowCount;
        }
        await c.query('commit');
      } catch (e) { await c.query('rollback').catch(() => {}); throw e; }
      say(`RELEASE_LEDGER record-migrations status=RECORDED database=${database} service=${f.service} candidates=${rows.length} inserted=${inserted} mode=apply`);
      return 0;
    }
    // record-image
    const dup = st.serviceLedger.some((r) => r.service === image.service && r.kind === 'image' && r.name === image.name && r.ref === image.tag && r.digest === (image.digest ?? '') && r.releaseId === (image['release-id'] ?? ''));
    if (!apply) { say(`RELEASE_LEDGER record-image status=PLANNED database=${database} service=${image.service} name=${image.name} tag=${image.tag} alreadyRecorded=${dup} mode=dry-run`); return 0; }
    const res = await c.query(`insert into ${TABLE} (service, kind, name, ref, digest, release_id, recorded_by) values ($1,'image',$2,$3,$4,$5,$6) on conflict do nothing`, [image.service, image.name, image.tag, image.digest ?? '', image['release-id'] ?? '', image.by ?? '']);
    say(`RELEASE_LEDGER record-image status=RECORDED database=${database} service=${image.service} name=${image.name} tag=${image.tag} inserted=${res.rowCount} mode=apply`);
    return 0;
  } catch (e) {
    say(`RELEASE_LEDGER ${cmd} status=ERROR database=${database} reason=${JSON.stringify(scrub(String(e?.message ?? e)).slice(0, 300))}`);
    return 7;
  } finally { await c.end().catch(() => {}); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { say(`RELEASE_LEDGER status=ERROR reason=${scrubWith(process.env.DATABASE_URL ?? '')(String(e?.message ?? e)).slice(0, 300)}`); process.exit(7); });
