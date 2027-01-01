#!/usr/bin/env node
// AH-C2 group-wide COPY / VERIFY / REPLAY for the PROVIDER-owned table group (N5, W546). Generalises the one-table rollback replay of W532 (`vertical-booking-replay.mjs`):
//   copy    SOURCE `platform` (read only)          -> TARGET `kiorly_provider`   the forward copy of cutover step 4 (idempotent, newer-wins, nothing is deleted)
//   replay  SOURCE `kiorly_provider` (read only)    -> TARGET `platform`          the rollback: rows the Provider wrote after the cutover go back with a NEWER-WINS upsert
//   verify  SOURCE and TARGET, no writes            --mode equal    count + digest per table are EQUAL (after copy)
//                                                   --mode covered  every source row exists in the target at the same or a newer version (after replay)
// DRY-RUN by default (`--apply` and `--confirm-target <exact target database name>` write, in ONE transaction, parents before children), IDEMPOTENT (a second run changes nothing),
// DETERMINISTIC (tables in foreign-key order then name, rows in key order, same input gives the same digest), never writes the SOURCE (read-only session, verified), never changes
// tenant (an identity column that differs is a conflict), never prints a row value (ids = primary key values, and COLUMN NAMES only), never prints a connection string.
//   node scripts/provider-group-sync.mjs copy|replay [--map <model-databases.json> --group PROVIDER | --tables A,B,C] [--exclude A,B] [--kernel] [--as-of <ISO>] [--since <ISO>] [--apply --confirm-target <db>]
//   node scripts/provider-group-sync.mjs verify      [same table options] [--mode equal|covered] [--as-of <ISO>] [--since <ISO> (covered only)]
//   node scripts/provider-group-sync.mjs orphans     [same table options]  read-only check of SYNC_TARGET_URL (one database, no source or write needed): for every foreign key between two tables of the
//     T8-a orphan check (counts only)                                      selected group, taken from the PostgreSQL catalog (pg_constraint), count the child rows whose referencing columns are all non-null and
//                                                                          that have no parent row. One count per foreign key; table and column names only, never a row value or a row id. Exit 5 when the total is not 0.
// W549 (switch preparation): `--as-of T` (copy, verify) limits KERNEL tables that have `updatedAt` to source rows with updatedAt <= T (the write freeze time), so rows the other services of the shared database keep writing after the freeze
//   (KvState `svcport` nonces) cannot make a verification of the final delta fail forever. `--since T` (replay, verify covered) limits the same kernel tables to rows NEWER than T (the Provider's own writes after the cutover; older
//   kernel rows are copies and the platform may have purged them, which is not a backup gap). `--exclude A,B` removes tables from the list (the Provider-only tables that do not exist in `platform` when it is the target).
// Environment: SYNC_SOURCE_URL, SYNC_TARGET_URL; KX_ENV=test for --apply (KX_ENV=live additionally needs GROUP_SYNC_LIVE_GATE_RECORD, the recorded LIVE gate; no LIVE write exists without it).
// Per source row against the target row with the same primary key (version = `updatedAt`; a table without it has no version):
//   INSERT              missing in the target
//   UPDATE              the source version is STRICTLY newer and the row differs: the mutable columns are replaced
//   SAME                identical (compared as the server prints every column, so there is no JavaScript rounding)
//   TOUCH               same version, but only columns the owner stamps without moving `updatedAt` (TOUCH_COLUMNS) or the index unit (UNIT_COLUMNS, W621: `nextSlotAt` and `slotIndexedAt` move together, the later non-null `slotIndexedAt` wins both, equal or missing gives NULL for both) differ: only those columns are updated, in one statement (W549, W621)
//   KEPT_TARGET_NEWER   the target is newer (or, for an insert-only kernel table, differs): kept, reported, never an error
//   Conflicts (exit 3, apply writes NOTHING):
//   IDENTITY_MISMATCH   an identity column (tenant, owner, creation time) differs: a row never changes tenant
//   SAME_VERSION_DIFFERENT  same version (or no version column) but different content: ambiguous, never overwritten
//   STATE_REGRESSION    a newer source row would move a terminal state back (see STATE_GUARDS)
//   BACKUP_GAP          with --since: a source row not newer than that time is missing in the target
//   COLUMN_MISSING_IN_TARGET  the source has a column the target lacks: copying would lose data
// The write statement repeats the guards (`ON CONFLICT ... DO UPDATE ... WHERE target.updatedAt < source.updatedAt AND identity equal AND no regression`), so a target row that changed after
// the plan is never overwritten with an older version (the transaction rolls back: ABORTED). A unique or foreign key violation also rolls everything back and names the constraint only.
// Exit codes: 0 ok (PLANNED, APPLIED, UP_TO_DATE, VERIFIED, CLEAN), 2 usage / missing input, 3 conflicts or aborted, 4 refused (same database, table missing, environment not authorised, write not confirmed), 5 verification failed (MISMATCH or ORPHANS).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Columns that name WHO owns a row: a replay or copy never changes them (only those present in the table count). */
export const IDENTITY_NAMES = ['sub', 'dependantId', 'ownerSub', 'organizationId', 'orgRef', 'orgId', 'clinicId', 'tenantId', 'createdAt'];
/** Terminal states that must never go back to the initial state: { table: { column, terminal, initial } }. */
export const STATE_GUARDS = { VerticalBooking: { column: 'status', terminal: ['CONFIRMED', 'EXPIRED', 'RELEASED'], initial: 'HELD' } };
const VERSION = 'updatedAt';
/** Columns the owner service stamps WITHOUT moving `updatedAt` (indexing and sync times, measured on TEST: 7 of 15 `Provider` rows differ only in these two columns while the Provider runs). With the same version a difference that is
 *  confined to these columns is not ambiguous: the LATER time wins per column (TOUCH), an earlier or equal one is kept. Any other column that differs at the same version stays a conflict. */
export const TOUCH_COLUMNS = { Provider: ['syncedAt'] };
/** W621 (AH-C2 closure, class A): columns that are ONE unit and never move per column. `Provider.nextSlotAt` is derived from `slotIndexedAt` (the indexer writes both together), so a difference confined to the unit and the TOUCH columns
 *  is resolved as a whole: the side with the LATER non-null `stamp` supplies every column of the unit; equal stamps, or a missing stamp on either side, give NULL for the whole unit (the indexer then rebuilds it within a minute). */
export const UNIT_COLUMNS = { Provider: [{ stamp: 'slotIndexedAt', values: ['nextSlotAt'] }] };
const MAX_LISTED = 200;
const MAX_ROWS = 2_000_000;
const SEP = '\u001f';

const q = (id) => `"${String(id).replace(/"/g, '""')}"`;
const scrub = (m) => String(m ?? '').replace(/postgres(ql)?:\/\/\S+/g, '<url>');
const dbKey = (s) => { const x = new URL(s); return `${x.hostname}:${x.port || 5432}${x.pathname}`; };
const dbName = (s) => decodeURIComponent(new URL(s).pathname.slice(1));
/** Milliseconds of a server timestamp text (`2026-12-25 10:00:00.5`, UTC, with or without zone) or a Date; NaN when unparseable. */
export const tsMs = (v) => (v instanceof Date ? v.getTime() : Date.parse(`${String(v).replace(' ', 'T')}${/[zZ]|[+-]\d\d(:?\d\d)?$/.test(String(v)) ? '' : 'Z'}`));
const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
const keyOf = (spec, row) => spec.pk.map((c) => row[c]).join(SEP);
const isTs = (t) => /^timestamp/.test(t ?? '');
const unitCols = (u) => [u.stamp, ...u.values];
const sameValue = (spec, c, x, y) => (isTs(spec.types[c]) && x != null && y != null ? tsMs(x) === tsMs(y) : (x ?? null) === (y ?? null));

/** The value of every column of a unit after the rule: the side with the later non-null stamp wins as a whole; anything else gives NULL for the whole unit. Pure. */
export function resolveUnit(u, s, t) {
  const cols = unitCols(u);
  if (s[u.stamp] != null && t[u.stamp] != null && tsMs(s[u.stamp]) !== tsMs(t[u.stamp])) { const w = tsMs(s[u.stamp]) > tsMs(t[u.stamp]) ? s : t; return Object.fromEntries(cols.map((c) => [c, w[c] ?? null])); }
  return Object.fromEntries(cols.map((c) => [c, null]));
}

/** Columns whose values differ between two rows (timestamps compare as instants, everything else as the server text). */
export function differingColumns(spec, a, b) {
  return spec.cols.filter((c) => (isTs(spec.types[c]) && a[c] != null && b[c] != null ? tsMs(a[c]) !== tsMs(b[c]) : (a[c] ?? null) !== (b[c] ?? null)));
}

/**
 * Classify the source rows of ONE table against the target rows. Pure (unit tested).
 * @param {{name:string,pk:string[],cols:string[],types:Record<string,string>,version:boolean,identity:string[],insertOnly?:boolean,missingInTarget?:string[]}} spec
 * @param {Record<string,string|null>[]} source
 * @param {Record<string,string|null>[]} target
 * @param {{ since?: number }} [opt]
 */
export function classifyTable(spec, source, target, opt = {}) {
  const byKey = new Map(target.map((r) => [keyOf(spec, r), r]));
  const guard = STATE_GUARDS[spec.name];
  const rows = [...source].sort((x, y) => cmp(keyOf(spec, x), keyOf(spec, y))).map((s) => {
    const id = keyOf(spec, s);
    if (spec.missingInTarget?.length) return { id, outcome: 'COLUMN_MISSING_IN_TARGET', columns: spec.missingInTarget };
    const t = byKey.get(id);
    const sv = spec.version ? tsMs(s[VERSION]) : NaN;
    if (!t) {
      if (opt.since !== undefined && spec.version && sv <= opt.since) return { id, outcome: 'BACKUP_GAP', columns: [] };
      return { id, outcome: 'INSERT' };
    }
    const diff = differingColumns(spec, s, t);
    if (!diff.length) return { id, outcome: 'SAME' };
    if (spec.insertOnly) return { id, outcome: 'KEPT_TARGET_NEWER' };
    const ident = diff.filter((c) => spec.identity.includes(c));
    if (ident.length) return { id, outcome: 'IDENTITY_MISMATCH', columns: ident };
    // owner-stamped columns (TOUCH_COLUMNS): a difference confined to them is no conflict when the table has no version, or at the same version; the later stamp per column wins
    const touch = spec.touch ?? []; const units = spec.units ?? [];
    const tv = spec.version ? tsMs(t[VERSION]) : NaN;
    if ((touch.length || units.length) && diff.every((c) => touch.includes(c) || units.some((u) => unitCols(u).includes(c))) && (!spec.version || sv === tv)) {
      // W621: a unit that differs is resolved as a whole (never per column) and only when the result changes the target; the other touch columns keep the later stamp
      const ahead = units.filter((u) => unitCols(u).some((c) => diff.includes(c))).flatMap((u) => { const want = resolveUnit(u, s, t); return unitCols(u).some((c) => !sameValue(spec, c, want[c], t[c])) ? unitCols(u) : []; });
      ahead.push(...diff.filter((c) => touch.includes(c) && s[c] != null && (t[c] == null || tsMs(s[c]) > tsMs(t[c]))));
      return ahead.length ? { id, outcome: 'TOUCH', columns: ahead } : { id, outcome: 'KEPT_TARGET_NEWER' };
    }
    if (!spec.version) return { id, outcome: 'SAME_VERSION_DIFFERENT', columns: diff };
    if (sv < tv) return { id, outcome: 'KEPT_TARGET_NEWER' };
    if (sv === tv) return { id, outcome: 'SAME_VERSION_DIFFERENT', columns: diff };
    if (guard && guard.terminal.includes(t[guard.column]) && s[guard.column] === guard.initial) return { id, outcome: 'STATE_REGRESSION', columns: [guard.column] };
    return { id, outcome: 'UPDATE', columns: diff };
  });
  const counts = { INSERT: 0, UPDATE: 0, TOUCH: 0, SAME: 0, KEPT_TARGET_NEWER: 0, IDENTITY_MISMATCH: 0, SAME_VERSION_DIFFERENT: 0, STATE_REGRESSION: 0, BACKUP_GAP: 0, COLUMN_MISSING_IN_TARGET: 0 };
  for (const r of rows) counts[r.outcome]++;
  const conflicts = counts.IDENTITY_MISMATCH + counts.SAME_VERSION_DIFFERENT + counts.STATE_REGRESSION + counts.BACKUP_GAP + counts.COLUMN_MISSING_IN_TARGET;
  return { rows, counts, conflicts };
}

/** Order-independent digest of a table's rows (primary key and the hash of every column text), same on both sides when the rows are equal. */
export function tableDigest(spec, rows) {
  const h = createHash('sha256');
  for (const r of [...rows].sort((x, y) => cmp(keyOf(spec, x), keyOf(spec, y)))) h.update(`${keyOf(spec, r)}|${createHash('md5').update(spec.cols.map((c) => (r[c] == null ? '\u0002' : r[c])).join(SEP)).digest('hex')}\n`);
  return h.digest('hex');
}

/** Digest of the planned change set (table, key, outcome, source version): the same input always gives the same digest, so two operators can compare a dry-run. */
export function planDigest(plans) {
  const h = createHash('sha256');
  for (const p of plans) for (const r of p.plan.rows) if (r.outcome === 'INSERT' || r.outcome === 'UPDATE' || r.outcome === 'TOUCH') h.update(`${p.spec.name}|${r.id}|${r.outcome}|${p.versions.get(r.id) ?? ''}\n`);
  return h.digest('hex');
}

/** Foreign-key order: parents before children, ties by name; a cycle is appended by name (the transaction then needs deferrable constraints, else it aborts and names the constraint). */
export function fkOrder(names, edges) {
  const set = new Set(names); const deps = new Map(names.map((n) => [n, new Set()]));
  for (const [child, parent] of edges) if (set.has(child) && set.has(parent) && child !== parent) deps.get(child).add(parent);
  const out = []; const left = new Set(names);
  while (left.size) {
    const ready = [...left].filter((n) => [...deps.get(n)].every((d) => !left.has(d))).sort();
    if (!ready.length) { out.push(...[...left].sort()); break; }
    out.push(ready[0]); left.delete(ready[0]);
  }
  return out;
}

/** T8-a: the catalog of foreign keys of the `public` schema, read from `pg_constraint` (never a hard-coded table or column list). `child_columns[i]` references `parent_columns[i]`. */
export const FK_CATALOG_SQL = `SELECT con.conname AS name, child.relname AS child, parent.relname AS parent,
  ARRAY(SELECT a.attname::text FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord) JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum ORDER BY k.ord) AS child_columns,
  ARRAY(SELECT a.attname::text FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord) JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum ORDER BY k.ord) AS parent_columns
FROM pg_constraint con
JOIN pg_class child ON child.oid = con.conrelid
JOIN pg_namespace cn ON cn.oid = child.relnamespace AND cn.nspname = 'public'
JOIN pg_class parent ON parent.oid = con.confrelid
JOIN pg_namespace pn ON pn.oid = parent.relnamespace AND pn.nspname = 'public'
WHERE con.contype = 'f'
ORDER BY child.relname, con.conname`;

/** T8-a: the foreign keys whose child AND parent are both tables of the selected group, in a deterministic order. Pure: takes the catalog rows (`FK_CATALOG_SQL`) as data. */
export function groupForeignKeys(catalog, names) {
  const group = new Set(names);
  return catalog.filter((f) => group.has(f.child) && group.has(f.parent))
    .map((f) => ({ name: f.name, child: f.child, parent: f.parent, columns: [...f.child_columns], parentColumns: [...f.parent_columns] }))
    .sort((x, y) => cmp(x.child, y.child) || cmp(x.parent, y.parent) || cmp(x.columns.join(SEP), y.columns.join(SEP)) || cmp(x.name, y.name));
}

/** T8-a: one count of the orphan rows of ONE foreign key. A child row is an orphan when every referencing column is non-null (MATCH SIMPLE) and no parent row matches all column pairs. Counts only. */
export function orphanSql(fk) {
  if (!fk.columns?.length || fk.columns.length !== fk.parentColumns?.length) throw new Error(`foreign key ${fk.name ?? ''} has no complete column pairs`);
  const present = fk.columns.map((c) => `c.${q(c)} IS NOT NULL`).join(' AND ');
  const match = fk.columns.map((c, i) => `p.${q(fk.parentColumns[i])} = c.${q(c)}`).join(' AND ');
  return `SELECT count(*)::int AS n FROM ${q(fk.child)} c WHERE ${present} AND NOT EXISTS (SELECT 1 FROM ${q(fk.parent)} p WHERE ${match})`;
}

/** T8-a: the selected table names that are not among the tables present in the target (sorted, names only). A typo must never give a CLEAN check with fewer foreign keys. */
export function missingTables(names, present) {
  const have = new Set(present);
  return [...new Set(names)].filter((n) => !have.has(n)).sort();
}

/** T8-a: read-only orphan scan of the TARGET database (the database to check; SYNC_SOURCE_URL is not read). Prints one JSON line with per-foreign-key counts only; exits 5 when the total is not 0. */
async function scanOrphans(tables, dst, log) {
  const { default: pg } = await import('pg');
  const b = new pg.Client({ connectionString: dst });
  await b.connect();
  try {
    await b.query('SET default_transaction_read_only = on');
    if ((await b.query('SHOW transaction_read_only')).rows[0].transaction_read_only !== 'on') { log('refused: the checked session is not read only'); return 4; }
    const present = (await b.query(`SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public' WHERE c.relkind IN ('r', 'p')`)).rows.map((r) => r.name);
    const unknown = missingTables(tables.names, present);
    if (unknown.length) { log(JSON.stringify({ status: 'REFUSED', reason: 'TARGET_TABLE_MISSING', tables: unknown, note: 'a selected table is not in the checked database (typo?); no foreign key was counted' })); return 4; }
    const fks = groupForeignKeys((await b.query(FK_CATALOG_SQL)).rows, tables.names);
    const counts = [];
    for (const fk of fks) { const count = Number((await b.query(orphanSql(fk))).rows[0].n); counts.push({ child: fk.child, parent: fk.parent, columns: fk.columns, count }); }
    const orphans = counts.reduce((n, x) => n + x.count, 0);
    log(JSON.stringify({ status: orphans ? 'ORPHANS' : 'CLEAN', command: 'orphans', tables: tables.names.length, foreignKeys: counts.length, orphans, counts }));
    return orphans ? 5 : 0;
  } finally { await b.end(); }
}

/** The newer-wins upsert of one table. The WHERE is the last line of defence: it holds even when the target row changed after the plan was read. */
export function applySql(spec) {
  const cols = spec.cols; const put = cols.map((c, i) => `$${i + 1}::${spec.pgTypes[c]}`).join(', ');
  const head = `INSERT INTO ${q(spec.name)} (${cols.map(q).join(', ')}) OVERRIDING SYSTEM VALUE VALUES (${put})\nON CONFLICT (${spec.pk.map(q).join(', ')})`;
  const mutable = cols.filter((c) => !spec.pk.includes(c) && !spec.identity.includes(c));
  if (!spec.version || spec.insertOnly || !mutable.length) return `${head} DO NOTHING`;
  const t = q(spec.name); const guard = STATE_GUARDS[spec.name];
  const where = [`${t}.${q(VERSION)} < EXCLUDED.${q(VERSION)}`, ...spec.identity.map((c) => `${t}.${q(c)} IS NOT DISTINCT FROM EXCLUDED.${q(c)}`)];
  if (guard) where.push(`NOT (${t}.${q(guard.column)} IN (${guard.terminal.map((v) => `'${v.replace(/'/g, "''")}'`).join(', ')}) AND EXCLUDED.${q(guard.column)} = '${guard.initial.replace(/'/g, "''")}')`);
  return `${head} DO UPDATE SET ${mutable.map((c) => `${q(c)} = EXCLUDED.${q(c)}`).join(', ')}\nWHERE ${where.join('\n  AND ')}`;
}

/** The guarded update of TOUCH columns, in ONE statement: same primary key, still the planned version, and an earlier (or missing) stamp in the target. A unit (W621) listed in `cols` is written whole with the values of `resolveUnit`
 *  and guarded by the target values read at plan time (`target`), so a target row that changed after the plan is never overwritten. */
export function touchSql(spec, cols, row, target) {
  const params = []; const p = (v, type) => { params.push(v); return `$${params.length}::${type}`; };
  const t = q(spec.name);
  const units = (spec.units ?? []).filter((u) => unitCols(u).every((c) => cols.includes(c)));
  if (units.length && !target) throw new Error('a unit write needs the planned target row');
  const vals = { ...row }; for (const u of units) Object.assign(vals, resolveUnit(u, row, target));
  const inUnit = new Set(units.flatMap(unitCols)); const stamps = cols.filter((c) => !inUnit.has(c));
  const set = cols.map((c) => `${q(c)} = ${p(vals[c], spec.pgTypes[c])}`);
  const where = spec.pk.map((c) => `${t}.${q(c)} = ${p(row[c], spec.pgTypes[c])}`);
  if (spec.version) where.push(`${t}.${q(VERSION)} = ${p(row[VERSION], spec.pgTypes[VERSION])}`);
  for (const c of inUnit) where.push(`${t}.${q(c)} IS NOT DISTINCT FROM ${p(target[c] ?? null, spec.pgTypes[c])}`);
  if (stamps.length) where.push(`(${stamps.map((c) => `${t}.${q(c)} IS NULL OR ${t}.${q(c)} < ${p(row[c], spec.pgTypes[c])}`).join(' OR ')})`);
  return [`UPDATE ${t} SET ${set.join(', ')} WHERE ${where.join(' AND ')}`, params];
}

async function describe(c, name) {
  const t = await c.query('SELECT to_regclass($1) AS t', [`public.${q(name)}`]);
  if (!t.rows[0].t) return null;
  const cols = (await c.query(`SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, pg_get_serial_sequence($1, a.attname) AS seq FROM pg_attribute a WHERE a.attrelid = $2::regclass AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = '' ORDER BY a.attnum`, [q(name), `public.${q(name)}`])).rows;
  const pk = (await c.query(`SELECT a.attname AS name FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey) WHERE i.indrelid = $1::regclass AND i.indisprimary ORDER BY array_position(i.indkey::int2[], a.attnum)`, [`public.${q(name)}`])).rows.map((r) => r.name);
  return { cols, pk };
}

async function readRows(c, spec, filter) {
  const n = (await c.query(`SELECT count(*)::int AS n FROM ${q(spec.name)}${filter ? ` WHERE ${filter.sql}` : ''}`, filter ? filter.params : [])).rows[0].n;
  if (n > MAX_ROWS) throw Object.assign(new Error(`table ${spec.name} has ${n} rows (limit ${MAX_ROWS})`), { code: 'TOO_LARGE' });
  const sel = spec.cols.map((x) => `${q(x)}::text AS ${q(x)}`).join(', ');
  return (await c.query(`SELECT ${sel} FROM ${q(spec.name)}${filter ? ` WHERE ${filter.sql}` : ''} ORDER BY ${spec.pk.map(q).join(', ')}`, filter ? filter.params : [])).rows;
}

async function seqPos(c, seq) { const r = await c.query(`SELECT last_value::text AS v, is_called AS called FROM ${seq}`); return r.rows[0].called ? BigInt(r.rows[0].v) : BigInt(r.rows[0].v) - 1n; }

/** Table names from the ownership map (`{ Model: 'PROVIDER' | 'ALL' | ... }`) or an explicit list. */
export function resolveTables(o, read = (f) => JSON.parse(readFileSync(f, 'utf8'))) {
  const skip = new Set((o.exclude ?? '').split(',').filter(Boolean));
  const keep = (names) => names.filter((n) => !skip.has(n));
  if (o.tables) { const all = o.tables.split(',').filter(Boolean); if (!all.length) throw new Error('the selection resolved to 0 tables: --tables lists none'); const t = keep(all); return { names: [...new Set(t)].sort(), kernel: new Set(), group: new Set(t), excluded: [...skip].sort() }; }
  const map = read(o.map); const all = Object.entries(map).filter(([, v]) => v === (o.group ?? 'PROVIDER')).map(([k]) => k);
  if (!all.length) throw new Error(`the selection resolved to 0 tables: group ${o.group ?? 'PROVIDER'} has no models in map ${o.map} (${Object.keys(map).length} models read); the ownership map is apps/api/boundaries/generated/model-databases.json`);
  const group = keep(all);
  const kernel = o.kernel ? keep(Object.entries(map).filter(([, v]) => v === 'ALL').map(([k]) => k)) : [];
  const names = [...new Set([...group, ...kernel])].sort();
  return { names, kernel: new Set(kernel), group: new Set(group), excluded: [...skip].sort() };
}

function parseArgs(argv) {
  const opt = { cmd: argv[0], apply: false, kernel: false, since: undefined, asOf: undefined, exclude: undefined, confirm: undefined, map: undefined, group: undefined, tables: undefined, mode: 'equal', bad: undefined };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') opt.apply = true; else if (a === '--kernel') opt.kernel = true;
    else if (['--since', '--as-of', '--exclude', '--confirm-target', '--map', '--group', '--tables', '--mode'].includes(a)) { const k = { '--since': 'since', '--as-of': 'asOf', '--exclude': 'exclude', '--confirm-target': 'confirm', '--map': 'map', '--group': 'group', '--tables': 'tables', '--mode': 'mode' }[a]; const v = argv[i + 1]; if (v === undefined || v.startsWith('--')) opt.bad = a; else opt[k] = v; i++; }
    else opt.bad = a;
  }
  return opt;
}

export async function main(argv = process.argv.slice(2), env = process.env, log = console.log, read) {
  const o = parseArgs(argv);
  if (!['copy', 'replay', 'verify', 'orphans'].includes(o.cmd) || o.bad || (!o.map && !o.tables) || !['equal', 'covered'].includes(o.mode)) { log('usage: provider-group-sync.mjs copy|replay|verify|orphans (--map <model-databases.json> [--group PROVIDER] | --tables A,B) [--exclude A,B] [--kernel] [--as-of <ISO>] [--since <ISO>] [--mode equal|covered] [--apply --confirm-target <target database name>]'); return 2; }
  if (o.since !== undefined && (Number.isNaN(tsMs(o.since)) || !(o.cmd === 'replay' || (o.cmd === 'verify' && o.mode === 'covered')))) { log('--since must be an ISO time and belongs to replay and verify --mode covered (the cutover time)'); return 2; }
  if (o.asOf !== undefined && (Number.isNaN(tsMs(o.asOf)) || o.cmd === 'replay')) { log('--as-of must be an ISO time and belongs to copy and verify (the write freeze time)'); return 2; }
  if (o.asOf !== undefined && o.since !== undefined) { log('--as-of and --since exclude each other'); return 2; }
  if (o.cmd === 'replay' && o.since === undefined) { log('replay needs --since <ISO cutover time>'); return 2; }
  if (o.cmd === 'verify' && (o.apply || o.confirm)) { log('--apply only belongs to copy and replay'); return 2; }
  if (o.cmd === 'orphans' && (o.apply || o.confirm || o.asOf !== undefined || o.since !== undefined || o.mode !== 'equal')) { log('orphans is a read-only count: --apply, --confirm-target, --mode, --as-of and --since do not belong to it'); return 2; }
  const src = env.SYNC_SOURCE_URL; const dst = env.SYNC_TARGET_URL;
  if (o.cmd === 'orphans') {
    if (!dst) { log('SYNC_TARGET_URL (the database to check, read only) is required for orphans'); return 2; }
  } else {
    if (!src || !dst) { log('SYNC_SOURCE_URL (read only) and SYNC_TARGET_URL are required'); return 2; }
    if (dbKey(src) === dbKey(dst)) { log(JSON.stringify({ status: 'REFUSED', reason: 'SAME_DATABASE', note: 'the source and the target must be different databases' })); return 4; }
  }
  let tables; try { tables = resolveTables(o, read); } catch (e) { log(`cannot read the table list: ${scrub(e.message)} (map tried: ${o.map ?? '(--tables)'}; the ownership map is apps/api/boundaries/generated/model-databases.json)`); return 2; }
  if (!tables.names.length) { log(`the selection resolved to 0 tables after --exclude (${tables.excluded.length} excluded); group ${o.group ?? 'PROVIDER'} in map ${o.map ?? '(--tables)'}; the ownership map is apps/api/boundaries/generated/model-databases.json`); return 2; }
  if (o.cmd === 'orphans') return scanOrphans(tables, dst, log);
  const since = o.since === undefined ? undefined : tsMs(o.since);
  const { default: pg } = await import('pg');
  const a = new pg.Client({ connectionString: src }); const b = new pg.Client({ connectionString: dst });
  await a.connect(); await b.connect();
  try {
    for (const c of [a, b]) await c.query("SET TIME ZONE 'UTC'");
    await a.query('SET default_transaction_read_only = on'); // the source is never written, by construction
    if ((await a.query('SHOW transaction_read_only')).rows[0].transaction_read_only !== 'on') { log('refused: the source session is not read only'); return 4; }
    // 1. describe every table on both sides
    const specs = []; const absent = []; const edges = [];
    for (const name of tables.names) {
      const sd = await describe(a, name); const td = await describe(b, name);
      if (!sd) { absent.push(name); continue; } // a table that exists only in the target has no source rows (new table): nothing to move
      if (!td) { log(JSON.stringify({ status: 'REFUSED', reason: 'TARGET_TABLE_MISSING', table: name })); return 4; }
      if (!sd.pk.length || !td.pk.length || sd.pk.join() !== td.pk.join()) { log(JSON.stringify({ status: 'REFUSED', reason: 'PRIMARY_KEY_MISSING_OR_DIFFERENT', table: name })); return 4; }
      const tcols = new Map(td.cols.map((x) => [x.name, x])); const common = sd.cols.filter((x) => tcols.has(x.name));
      const names = common.map((x) => x.name); const version = names.includes(VERSION);
      specs.push({ name, pk: sd.pk, cols: names, types: Object.fromEntries(common.map((x) => [x.name, x.type])), pgTypes: Object.fromEntries(common.map((x) => [x.name, tcols.get(x.name).type])), version,
        identity: IDENTITY_NAMES.filter((n) => names.includes(n)), touch: (TOUCH_COLUMNS[name] ?? []).filter((n) => names.includes(n)), units: (UNIT_COLUMNS[name] ?? []).filter((u) => unitCols(u).every((n) => names.includes(n))), kernel: tables.kernel.has(name), insertOnly: tables.kernel.has(name) && !version,
        missingInTarget: sd.cols.filter((x) => !tcols.has(x.name)).map((x) => x.name), seqs: common.filter((x) => x.seq && tcols.get(x.name).seq).map((x) => ({ source: x.seq, target: tcols.get(x.name).seq })) });
    }
    const fks = (await b.query(`SELECT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent FROM pg_constraint c WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace`)).rows;
    for (const f of fks) edges.push([f.child.replace(/^"|"$/g, '').replace(/""/g, '"'), f.parent.replace(/^"|"$/g, '').replace(/""/g, '"')]);
    const order = fkOrder(specs.map((s) => s.name), edges); const specOf = new Map(specs.map((s) => [s.name, s]));
    const ordered = order.map((n) => specOf.get(n));
    // source filter: the outbox rows of the group's own aggregates (copy, verify equal); kernel tables with a version: rows up to the freeze time (--as-of) or rows after the cutover (--since)
    const filterFor = (spec) => {
      const parts = []; const params = [];
      if ((o.cmd === 'copy' || (o.cmd === 'verify' && o.mode === 'equal')) && spec.name === 'OutboxEvent' && spec.cols.includes('aggregateType')) { params.push([...tables.group]); parts.push(`"aggregateType" = ANY($${params.length}::text[])`); }
      if (spec.kernel && spec.version && o.asOf !== undefined) { params.push(o.asOf); parts.push(`"updatedAt" <= $${params.length}::timestamptz`); }
      if (spec.kernel && spec.version && o.since !== undefined) { params.push(o.since); parts.push(`"updatedAt" > $${params.length}::timestamptz`); }
      return parts.length ? { sql: parts.join(' AND '), params } : undefined;
    };
    // 2. read, classify
    const plans = []; const out = [];
    for (const spec of ordered) {
      const source = await readRows(a, spec, filterFor(spec)); const target = await readRows(b, spec);
      const plan = classifyTable(spec, source, target, { since });
      plans.push({ spec, source, target, plan, versions: new Map(source.map((r) => [keyOf(spec, r), String(r[VERSION] ?? '')])) });
    }
    const base = { tables: ordered.length, sourceAbsent: absent.length, ...(tables.excluded.length ? { excluded: tables.excluded.length } : {}), ...(o.asOf !== undefined ? { asOf: o.asOf } : {}), ...(o.since !== undefined ? { since: o.since } : {}), rows: plans.reduce((n, p) => n + p.source.length, 0) };
    const listed = (rows) => ({ rows: rows.slice(0, MAX_LISTED), ...(rows.length > MAX_LISTED ? { more: rows.length - MAX_LISTED } : {}) });
    if (o.cmd === 'verify') {
      const bad = [];
      for (const p of plans) {
        if (p.spec.missingInTarget.length) bad.push({ table: p.spec.name, outcome: 'COLUMN_MISSING_IN_TARGET', columns: p.spec.missingInTarget });
        if (o.mode === 'equal' && !p.spec.kernel) {
          const sd = tableDigest(p.spec, p.source); const td = tableDigest(p.spec, p.target);
          if (sd !== td || p.source.length !== p.target.length) {
            const tk = new Set(p.target.map((r) => keyOf(p.spec, r))); const sk = new Set(p.source.map((r) => keyOf(p.spec, r)));
            bad.push({ table: p.spec.name, outcome: 'DIFFERENT', source: p.source.length, target: p.target.length, missing: p.source.filter((r) => !tk.has(keyOf(p.spec, r))).map((r) => keyOf(p.spec, r)).slice(0, 20), extra: p.target.filter((r) => !sk.has(keyOf(p.spec, r))).map((r) => keyOf(p.spec, r)).slice(0, 20), columns: [...new Set(p.plan.rows.flatMap((r) => r.columns ?? []))] });
          }
        } else {
          const miss = p.plan.rows.filter((r) => r.outcome !== 'SAME' && r.outcome !== 'KEPT_TARGET_NEWER');
          if (miss.length) bad.push({ table: p.spec.name, outcome: 'NOT_COVERED', ...listed(miss.map((r) => ({ id: r.id, outcome: r.outcome, ...(r.columns ? { columns: r.columns } : {}) }))) });
        }
        for (const s of p.spec.seqs) if ((await seqPos(b, s.target)) < (await seqPos(a, s.source))) bad.push({ table: p.spec.name, outcome: 'SEQUENCE_BEHIND' });
      }
      log(JSON.stringify({ status: bad.length ? 'MISMATCH' : 'VERIFIED', mode: o.mode, ...base, tablesDigest: createHash('sha256').update(plans.map((p) => `${p.spec.name}|${tableDigest(p.spec, p.source)}`).join('\n')).digest('hex'), bad }));
      return bad.length ? 5 : 0;
    }
    const totals = {}; let conflicts = 0;
    for (const p of plans) { conflicts += p.plan.conflicts; for (const [k, v] of Object.entries(p.plan.counts)) totals[k] = (totals[k] ?? 0) + v; }
    const digest = planDigest(plans);
    const report = plans.filter((p) => p.plan.rows.some((r) => r.outcome !== 'SAME')).map((p) => ({ table: p.spec.name, counts: p.plan.counts, ...listed(p.plan.rows.filter((r) => r.outcome !== 'SAME').map((r) => ({ id: r.id, outcome: r.outcome, ...(r.columns ? { columns: r.columns } : {}) }))) }));
    if (!o.apply) { log(JSON.stringify({ status: conflicts ? 'CONFLICTS' : 'PLANNED', command: o.cmd, dryRun: true, ...base, counts: totals, digest, tablesWithChanges: report })); return conflicts ? 3 : 0; }
    // like the backfill: a write needs KX_ENV=test; a LIVE write also needs the recorded gate record
    if (env.KX_ENV !== 'test' && !(env.KX_ENV === 'live' && env.GROUP_SYNC_LIVE_GATE_RECORD)) { log(JSON.stringify({ status: 'REFUSED', reason: 'ENVIRONMENT_NOT_AUTHORISED', note: 'write needs KX_ENV=test, or KX_ENV=live with GROUP_SYNC_LIVE_GATE_RECORD naming the recorded gate' })); return 4; }
    if (o.confirm !== dbName(dst)) { log(JSON.stringify({ status: 'REFUSED', reason: 'WRITE_NOT_CONFIRMED', note: 'pass --confirm-target with the exact name of the target database' })); return 4; }
    if (conflicts) { log(JSON.stringify({ status: 'CONFLICTS', applied: 0, command: o.cmd, ...base, counts: totals, digest, tablesWithChanges: report })); return 3; }
    let written = 0; let wanted = 0;
    await b.query('BEGIN');
    try {
      await b.query('SET CONSTRAINTS ALL DEFERRED');
      for (const p of plans) {
        const todo = new Set(p.plan.rows.filter((r) => r.outcome === 'INSERT' || r.outcome === 'UPDATE').map((r) => r.id)); wanted += todo.size;
        const sql = applySql(p.spec);
        for (const r of p.source) if (todo.has(keyOf(p.spec, r))) written += (await b.query(sql, p.spec.cols.map((c) => r[c]))).rowCount ?? 0;
        // TOUCH: only the later-stamped columns, only while the target still has the planned version and an earlier stamp
        const touched = new Map(p.plan.rows.filter((r) => r.outcome === 'TOUCH').map((r) => [r.id, r.columns])); wanted += touched.size;
        const targetOf = new Map(p.target.map((r) => [keyOf(p.spec, r), r]));
        for (const r of p.source) {
          const cols = touched.get(keyOf(p.spec, r)); if (!cols) continue;
          const [tsql, tparams] = touchSql(p.spec, cols, r, targetOf.get(keyOf(p.spec, r))); written += (await b.query(tsql, tparams)).rowCount ?? 0;
        }
        for (const s of p.spec.seqs) { const pos = await seqPos(a, s.source); const cur = await seqPos(b, s.target); if (pos > cur && pos >= 1n) await b.query('SELECT setval($1, $2::bigint, true)', [s.target, pos.toString()]); }
      }
      if (written !== wanted) throw Object.assign(new Error('the target changed during the run'), { code: 'RACE' });
      await b.query('COMMIT');
    } catch (e) {
      await b.query('ROLLBACK');
      if (e.code === 'RACE') { log(JSON.stringify({ status: 'ABORTED', applied: 0, reason: 'TARGET_CHANGED', ...base, digest })); return 3; }
      if (e.code && /^2[35]/.test(e.code)) { log(JSON.stringify({ status: 'ABORTED', applied: 0, reason: e.code === '23503' ? 'FOREIGN_KEY_VIOLATION' : e.code === '23505' ? 'UNIQUE_VIOLATION' : 'CONSTRAINT_VIOLATION', table: e.table ?? null, constraint: e.constraint ?? null, ...base, digest })); return 3; }
      throw e;
    }
    log(JSON.stringify({ status: wanted ? 'APPLIED' : 'UP_TO_DATE', command: o.cmd, written, ...base, counts: totals, digest }));
    return 0;
  } finally { await a.end(); await b.end(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().then((c) => process.exit(c), (e) => { console.error(scrub(e?.message ?? e)); process.exit(1); });
