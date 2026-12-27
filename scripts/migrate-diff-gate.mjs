#!/usr/bin/env node
// AH-C2 criterion 7, Option B strict (coordinator decision 28 Dec 2026): `prisma migrate diff` gate over the FULL derived schema (every model of apps/api/prisma/schema.prisma, not only Provider-owned ones).
//
// Compares the migrated database (the migration ledger applied) with apps/api/prisma/schema.prisma and fails unless the ONLY differences are the fixed exception list in
// scripts/ratchet/migrate-diff-exceptions.json: 15 ledger-only tables owned by other zones (+ their foreign keys, + RewardLedgerEntry_lotId_fkey) and 4 raw-SQL supplement objects on modelled tables.
// Every entry carries its own owner, reason, removal condition and expiry. Anything else fails: a new or changed table, column, index or constraint, a multi-action statement,
// an unparseable statement, a duplicate, a stale exception, an expired entry, a list that differs from the pinned digest.
// Also fails when one of the 15 tables is modelled in schema.prisma, is owned by PROVIDER or ALL in the pinned ownership map, or holds a row in the checked database.
//
//   node scripts/migrate-diff-gate.mjs                      run `prisma7 migrate diff ... --script` in apps/api against DATABASE_URL (a migrated scratch database; `npm run setup` first), then count rows
//   node scripts/migrate-diff-gate.mjs --diff-file <f>      judge a saved diff script instead (offline tests; the row check does not run)
//   CHECK constraints (`migrate diff` does not model them): the migrated database's CHECKs (table, name, definition, validated flag) must equal scripts/fixtures/migrate-check-constraints-expected.json exactly (golden copy, no allowlist).
//   --checks-file <json rows>   judge saved CHECK rows offline (tests); --check-fixture <file>
//   options: --exceptions <file>  --ownership-map <model-databases.json>  --schema <schema.prisma>  --today YYYY-MM-DD (tests only; default is the UTC date)
//
// Not a weakening: there is no other `migrate diff` gate in CI. No ignore flag, no pattern: exact names only. The list may only shrink (ceilings and digest below).
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
// Hard ceilings: raising a number needs an edit of this file, which is CODEOWNERS protected. The list can only shrink (to zero when the 15 tables are dropped or modelled).
export const CEILING = Object.freeze({ tables: 15, foreignKeys: 15, indexes: 3, columns: 1 });
// SHA-256 of the sorted statement keys of the approved list (names only). A same-size swap of one name in the JSON (and in the diff) no longer passes. When the list shrinks, update this
// digest in the same reviewed change (the gate prints the computed value on a mismatch). The list cannot grow without raising CEILING as well.
export const PINNED_LIST_DIGEST = [
  '314e70057ec2a7a7',
  'ad4a6a5b877e0cd5',
  '5f418a29fbe751d8',
  'e712caa90598774b',
].join('');
const NAME = /^[A-Za-z0-9_]{1,63}$/;
const ENTRY_FIELDS = ['owner', 'reason', 'removal', 'expires'];
const KEYS = new Set(['$comment', 'version', 'owner', 'expires', 'expectedCounts', 'tables', 'foreignKeys', 'indexes', 'columns']);
const ENTRY_KEYS = { tables: ['name', 'zone'], foreignKeys: ['table', 'constraint', 'companionOf'], indexes: ['name', 'table'], columns: ['table', 'column'] };

/** Split a `migrate diff --script` text into normalised statements (comments removed). */
export function statementsOf(text) {
  if (typeof text !== 'string' || text.trim() === '') throw new Error('empty diff output (not the empty-migration marker): refusing to treat it as "no difference"');
  const sql = text.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').trim();
  if (sql === '') return [];
  return sql.split(/;\s*(?:\n|$)/).map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

const FORMS = [
  [/^ALTER TABLE "(\w+)" DROP CONSTRAINT "(\w+)"$/, (m) => ({ key: `fk:${m[1]}.${m[2]}` })],
  [/^ALTER TABLE "(\w+)" DROP COLUMN "(\w+)"$/, (m) => ({ key: `col:${m[1]}.${m[2]}` })],
  [/^DROP INDEX "(\w+)"$/, (m) => ({ key: `idx:${m[1]}` })],
  [/^DROP TABLE "(\w+)"$/, (m) => ({ key: `table:${m[1]}` })],
];
export function classify(stmt) {
  for (const [re, build] of FORMS) { const m = re.exec(stmt); if (m) return build(m); }
  return null;
}

function validDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const keyOf = { tables: (t) => `table:${t.name}`, foreignKeys: (f) => `fk:${f.table}.${f.constraint}`, indexes: (i) => `idx:${i.name}`, columns: (c) => `col:${c.table}.${c.column}` };

/** Validate the exception file; returns { errors, keys, total, tables }. */
export function loadExceptions(raw, today) {
  const errors = [];
  let e;
  try { e = JSON.parse(raw); } catch (err) { return { errors: [`exception file is not valid JSON: ${err.message}`], keys: new Set(), total: 0, tables: [] }; }
  if (!e || typeof e !== 'object' || Array.isArray(e)) return { errors: ['exception file must be a JSON object'], keys: new Set(), total: 0, tables: [] };
  for (const k of Object.keys(e)) if (!KEYS.has(k)) errors.push(`unknown key "${k}" in the exception file (no ignore flags or patterns are allowed)`);
  if (typeof e.owner !== 'string' || e.owner.trim() === '') errors.push('owner is missing');
  if (!validDate(e.expires)) errors.push(`expires must be a real YYYY-MM-DD date (got ${JSON.stringify(e.expires)})`);
  else if (today > e.expires) errors.push(`the exception list expired on ${e.expires} (today ${today}): drop the 15 tables (founder decision) or renew with the coordinator, never silently`);
  const keys = new Set();
  const lists = {};
  const sizes = {};
  for (const g of Object.keys(ENTRY_KEYS)) {
    const arr = Array.isArray(e[g]) ? e[g] : (errors.push(`${g} must be an array`), []);
    lists[g] = arr; sizes[g] = arr.length;
    for (const [i, ent] of arr.entries()) {
      const where = `${g}[${i}]`;
      if (!ent || typeof ent !== 'object' || Array.isArray(ent)) { errors.push(`${where} must be an object with ${[...ENTRY_KEYS[g], ...ENTRY_FIELDS].join(', ')}`); continue; }
      for (const k of Object.keys(ent)) if (![...ENTRY_KEYS[g], ...ENTRY_FIELDS].includes(k)) errors.push(`${where}: unknown field "${k}"`);
      let namesOk = true;
      for (const k of ENTRY_KEYS[g]) if (typeof ent[k] !== 'string' || !NAME.test(ent[k])) { errors.push(`invalid name ${JSON.stringify(ent[k])} in ${where}.${k}: exact identifiers only, no wildcard or pattern`); namesOk = false; }
      for (const k of ENTRY_FIELDS) if (typeof ent[k] !== 'string' || ent[k].trim().length < 3) errors.push(`${where}${namesOk ? ` (${keyOf[g](ent)})` : ''}: missing ${k}`);
      if (typeof ent.expires === 'string') {
        if (!validDate(ent.expires)) errors.push(`${where}: expires must be a real YYYY-MM-DD date`);
        else if (validDate(e.expires) && ent.expires > e.expires) errors.push(`${where}: expires ${ent.expires} is later than the list expiry ${e.expires}`);
        else if (today > ent.expires) errors.push(`${where}: entry expired on ${ent.expires} (today ${today})`);
      }
      if (namesOk) { const k = keyOf[g](ent); if (keys.has(k)) errors.push(`duplicate entry ${k}`); keys.add(k); }
    }
  }
  const tableNames = new Set(lists.tables.filter((t) => t && typeof t === 'object').map((t) => t.name));
  for (const f of lists.foreignKeys) if (f && typeof f === 'object' && !tableNames.has(f.companionOf)) errors.push(`foreign key ${f.constraint}: companionOf ${JSON.stringify(f.companionOf)} is not a listed table`);
  const c = e.expectedCounts || {};
  for (const g of Object.keys(sizes)) {
    if (c[g] !== sizes[g]) errors.push(`count assertion failed for ${g}: file declares ${c[g]}, list has ${sizes[g]}`);
    if (sizes[g] > CEILING[g]) errors.push(`${g} is above the ceiling ${CEILING[g]} (${sizes[g]}): the list may only shrink`);
  }
  const total = Object.values(sizes).reduce((a, b) => a + b, 0);
  if (c.total !== total) errors.push(`count assertion failed for total: file declares ${c.total}, list has ${total}`);
  const digest = crypto.createHash('sha256').update([...keys].sort().join('\n')).digest('hex');
  if (digest !== PINNED_LIST_DIGEST) errors.push(`the statement list differs from the pinned digest (computed ${digest}); a changed or swapped name needs a reviewed edit of PINNED_LIST_DIGEST in this script`);
  return { errors, keys, total, tables: lists.tables.filter((t) => t && typeof t === 'object') };
}

/** Ownership and schema-absence of the carried tables. `map` = parsed model-databases.json, `schemaText` = schema.prisma. */
export function checkOwnership(tables, map, schemaText) {
  const errors = [];
  const modelled = new Set([...schemaText.matchAll(/^model (\w+) \{/gm)].map((m) => m[1]));
  for (const t of tables) {
    if (modelled.has(t.name)) errors.push(`${t.name} is now modelled in schema.prisma: delete its exception entries (the gate would otherwise accept a drift that no longer exists)`);
    const o = map[t.name];
    if (o === 'PROVIDER' || o === 'ALL') errors.push(`${t.name} is owned by ${o} in the pinned ownership map: it can no longer be a carried foreign-owned table`);
    else if (o !== t.zone) errors.push(`${t.name}: ownership map says ${JSON.stringify(o)}, the exception entry says ${JSON.stringify(t.zone)}`);
  }
  return errors;
}

/** `query(sql)` returns rows. Fails closed: a table that cannot be counted is an error, not a zero. */
export async function checkRows(tables, query) {
  const errors = [];
  for (const t of tables) {
    try {
      const rows = await query(`SELECT count(*)::int AS n FROM "${t.name}"`);
      const n = Number(rows?.[0]?.n);
      if (!Number.isFinite(n)) errors.push(`${t.name}: row count could not be read`);
      else if (n > 0) errors.push(`${t.name} holds ${n} row(s): a carried table must be empty (a reader or writer exists; Option C needs the zero-row proof)`);
    } catch (err) { errors.push(`${t.name}: row count failed (${err.message})`); }
  }
  return errors;
}

/** Judge a diff text against the exception file text. Returns { ok, errors, matched, tables }. */
export function judge(diffText, exceptionsRaw, today) {
  const { errors, keys, total, tables } = loadExceptions(exceptionsRaw, today);
  let stmts = [];
  try { stmts = statementsOf(diffText); } catch (err) { errors.push(err.message); }
  const seen = new Map();
  for (const s of stmts) {
    const c = classify(s);
    if (!c) { errors.push(`unlisted difference (statement not in the fixed form): ${s.slice(0, 200)}`); continue; }
    seen.set(c.key, (seen.get(c.key) || 0) + 1);
    if (!keys.has(c.key)) errors.push(`unlisted difference: ${c.key} (${s.slice(0, 120)})`);
  }
  for (const [k, n] of seen) if (n > 1) errors.push(`duplicate difference reported ${n} times: ${k}`);
  for (const k of keys) if (!seen.has(k)) errors.push(`stale exception (the diff no longer reports it, delete it from the list): ${k}`);
  return { ok: errors.length === 0, errors, matched: errors.length === 0 ? total : 0, tables };
}

export const CHECK_SQL = `SELECT c.relname AS "table", con.conname AS name, pg_get_constraintdef(con.oid) AS definition, con.convalidated AS validated
  FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE con.contype = 'c' AND n.nspname = 'public' ORDER BY 1, 2`;
const normDef = (d) => String(d).replace(/\s+/g, ' ').trim();

/** Compare actual CHECK rows ({table,name,definition,validated}) with the golden fixture text. Exact: missing, extra, changed definition, changed validated flag and a changed count all fail. */
export function judgeChecks(actualRows, fixtureRaw) {
  const errors = [];
  let fx;
  try { fx = JSON.parse(fixtureRaw); } catch (err) { return [`CHECK fixture is not valid JSON: ${err.message}`]; }
  if (!fx || !Array.isArray(fx.constraints)) return ['CHECK fixture has no constraints array'];
  if (fx.count !== fx.constraints.length) errors.push(`CHECK fixture count assertion failed: declares ${fx.count}, lists ${fx.constraints.length}`);
  if (!Array.isArray(actualRows)) return [...errors, 'CHECK rows could not be read (fail closed)'];
  const keyOfCheck = (r) => `${r.table}.${r.name}`;
  const want = new Map();
  for (const r of fx.constraints) { const k = keyOfCheck(r); if (want.has(k)) errors.push(`CHECK fixture duplicate entry ${k}`); want.set(k, r); }
  const got = new Map();
  for (const r of actualRows) { const k = keyOfCheck(r); if (got.has(k)) errors.push(`duplicate CHECK in the database: ${k}`); got.set(k, r); }
  for (const [k, r] of got) {
    const w = want.get(k);
    if (!w) { errors.push(`unlisted CHECK constraint: ${k} (${normDef(r.definition).slice(0, 120)}, validated=${r.validated})`); continue; }
    if (normDef(r.definition) !== normDef(w.definition)) errors.push(`CHECK definition drift on ${k}: database has ${normDef(r.definition).slice(0, 160)}, expected ${normDef(w.definition).slice(0, 160)}`);
    if (Boolean(r.validated) !== Boolean(w.validated)) errors.push(`CHECK validated flag drift on ${k}: database validated=${Boolean(r.validated)}, expected ${Boolean(w.validated)}`);
  }
  for (const k of want.keys()) if (!got.has(k)) errors.push(`missing CHECK constraint (in the fixture, not in the database): ${k}`);
  return errors;
}

/** Run prisma7 migrate diff. `spawn` is injectable for tests; any failure to run is an error (fail closed). */
export function obtainDiff({ spawn = spawnSync, env = process.env, cwd = path.join(ROOT, 'apps', 'api') } = {}) {
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL (a migrated scratch database) is required');
  const r = spawn('npx', ['prisma7', 'migrate', 'diff', '--from-config-datasource', '--to-schema', 'prisma/schema.prisma', '--script'], { cwd, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(`prisma7 migrate diff could not run: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`prisma7 migrate diff failed (exit ${r.status})\n${r.stderr || ''}`);
  return r.stdout;
}

function arg(name) { const i = process.argv.indexOf(name); return i > -1 ? process.argv[i + 1] : undefined; }
const fail = (lines) => { console.error('migrate-diff-gate: FAIL'); for (const l of lines) console.error(`  - ${l}`); process.exit(1); };

async function main() {
  const excPath = arg('--exceptions') || path.join(HERE, 'ratchet', 'migrate-diff-exceptions.json');
  const schemaPath = arg('--schema') || path.join(ROOT, 'apps', 'api', 'prisma', 'schema.prisma');
  const today = arg('--today') || new Date().toISOString().slice(0, 10);
  const diffFile = arg('--diff-file');
  let diffText;
  if (diffFile) {
    try { diffText = fs.readFileSync(diffFile, 'utf8'); } catch (err) { fail([`cannot read ${diffFile}: ${err.message}`]); }
  } else {
    try { diffText = obtainDiff(); } catch (err) { fail([err.message]); }
  }
  let raw; let schemaText; let map;
  try { raw = fs.readFileSync(excPath, 'utf8'); } catch (err) { fail([`cannot read ${excPath}: ${err.message}`]); }
  try { schemaText = fs.readFileSync(schemaPath, 'utf8'); } catch (err) { fail([`cannot read ${schemaPath}: ${err.message}`]); }
  try { map = JSON.parse(fs.readFileSync(arg('--ownership-map') || createRequire(import.meta.url).resolve('@kiorly/platform/model-databases.json'), 'utf8')); } catch (err) { fail([`cannot load the pinned ownership map: ${err.message}`]); }
  const res = judge(diffText, raw, today);
  let checkFixture = null;
  try { checkFixture = fs.readFileSync(arg('--check-fixture') || path.join(HERE, 'fixtures', 'migrate-check-constraints-expected.json'), 'utf8'); } catch (err) { fail([`cannot read the CHECK fixture: ${err.message}`]); }
  const errors = [...res.errors, ...checkOwnership(res.tables, map, schemaText)];
  const checksFile = arg('--checks-file');
  if (checksFile) {
    try { errors.push(...judgeChecks(JSON.parse(fs.readFileSync(checksFile, 'utf8')), checkFixture)); } catch (err) { errors.push(`cannot read ${checksFile}: ${err.message}`); }
  }
  if (!diffFile) {
    try {
      const pg = createRequire(import.meta.url)('pg');
      const url = new URL(process.env.DATABASE_URL); for (const k of ['schema', 'sslmode', 'connection_limit']) url.searchParams.delete(k);
      const client = new pg.Client({ connectionString: url.toString() });
      await client.connect();
      try {
        errors.push(...await checkRows(res.tables, async (sql) => (await client.query(sql)).rows));
        errors.push(...judgeChecks((await client.query(CHECK_SQL)).rows, checkFixture));
      } finally { await client.end(); }
    } catch (err) { errors.push(`row check could not run (fail closed): ${err.message}`); }
  }
  if (errors.length) fail(errors);
  console.log(`migrate-diff-gate: OK, the diff equals the ${res.matched} documented exceptions and nothing else; the ${res.tables.length} carried tables are unmodelled, foreign-owned and empty${diffFile && !checksFile ? '' : '; CHECK constraints equal the golden fixture'} (list expires ${JSON.parse(raw).expires}).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
