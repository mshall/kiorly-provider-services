#!/usr/bin/env node
// AH-C2 criterion 7, Option B strict (coordinator decision 28 Dec 2026): `prisma migrate diff` gate scoped to the Provider-owned models.
//
// Compares the migrated database (the migration ledger applied) with apps/api/prisma/schema.prisma and fails unless the ONLY differences are the fixed exception list in
// scripts/ratchet/migrate-diff-exceptions.json (15 ledger-only tables owned by other zones, their foreign keys, the RewardLedgerEntry.lotId constraint, 4 raw-SQL supplement objects).
// Anything else fails: a new or changed table, column, index or constraint, a multi-action statement, an unparseable statement, a duplicate, a stale exception, an expired list.
//
//   node scripts/migrate-diff-gate.mjs                      run `prisma7 migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script` in apps/api
//                                                           (DATABASE_URL = a migrated scratch database; run `npm run setup` first)
//   node scripts/migrate-diff-gate.mjs --diff-file <f>      judge a saved diff script instead (offline tests)
//   options: --exceptions <file>   --today YYYY-MM-DD (tests only; default is the UTC date)
//
// Not a weakening: there is no other `migrate diff` gate in CI. No ignore flag, no pattern: exact names only. The list may only shrink (ceilings below).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
// Hard ceilings: raising a number needs an edit of this file, which is CODEOWNERS protected. The list can only shrink (to zero when the 15 tables are dropped or modelled).
export const CEILING = Object.freeze({ tables: 15, foreignKeys: 15, indexes: 3, columns: 1 });
const NAME = /^[A-Za-z0-9_]{1,63}$/;
const KEYS = new Set(['$comment', 'version', 'owner', 'expires', 'expectedCounts', 'tables', 'foreignKeys', 'indexes', 'columns']);

/** Split a `migrate diff --script` text into normalised statements (comments removed). Returns null for the empty-migration marker. */
export function statementsOf(text) {
  if (typeof text !== 'string' || text.trim() === '') throw new Error('empty diff output (not the empty-migration marker): refusing to treat it as "no difference"');
  const sql = text.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').trim();
  if (sql === '') return [];
  return sql.split(/;\s*(?:\n|$)/).map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

const FORMS = [
  [/^ALTER TABLE "(\w+)" DROP CONSTRAINT "(\w+)"$/, (m) => ({ kind: 'fk', table: m[1], name: m[2], key: `fk:${m[1]}.${m[2]}` })],
  [/^ALTER TABLE "(\w+)" DROP COLUMN "(\w+)"$/, (m) => ({ kind: 'col', table: m[1], name: m[2], key: `col:${m[1]}.${m[2]}` })],
  [/^DROP INDEX "(\w+)"$/, (m) => ({ kind: 'idx', name: m[1], key: `idx:${m[1]}` })],
  [/^DROP TABLE "(\w+)"$/, (m) => ({ kind: 'table', name: m[1], key: `table:${m[1]}` })],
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

/** Validate the exception file; returns { errors, keys }. */
export function loadExceptions(raw, today) {
  const errors = [];
  let e;
  try { e = JSON.parse(raw); } catch (err) { return { errors: [`exception file is not valid JSON: ${err.message}`], keys: new Set() }; }
  if (!e || typeof e !== 'object' || Array.isArray(e)) return { errors: ['exception file must be a JSON object'], keys: new Set() };
  for (const k of Object.keys(e)) if (!KEYS.has(k)) errors.push(`unknown key "${k}" in the exception file (no ignore flags or patterns are allowed)`);
  if (typeof e.owner !== 'string' || e.owner.trim() === '') errors.push('owner is missing');
  if (!validDate(e.expires)) errors.push(`expires must be a real YYYY-MM-DD date (got ${JSON.stringify(e.expires)})`);
  else if (today > e.expires) errors.push(`the exception list expired on ${e.expires} (today ${today}): drop the 15 tables (founder decision) or renew with the coordinator, never silently`);
  const keys = new Set();
  const add = (k, label) => { if (keys.has(k)) errors.push(`duplicate entry ${label}`); keys.add(k); };
  const arr = (name) => (Array.isArray(e[name]) ? e[name] : (errors.push(`${name} must be an array`), []));
  const name = (v, label) => { if (typeof v !== 'string' || !NAME.test(v)) { errors.push(`invalid name ${JSON.stringify(v)} in ${label}: exact identifiers only, no wildcard or pattern`); return false; } return true; };
  const tables = arr('tables'); const fks = arr('foreignKeys'); const idx = arr('indexes'); const cols = arr('columns');
  for (const t of tables) if (name(t, 'tables')) add(`table:${t}`, `table ${t}`);
  for (const f of fks) if (f && name(f.table, 'foreignKeys') & name(f.constraint, 'foreignKeys')) add(`fk:${f.table}.${f.constraint}`, `foreign key ${f.constraint}`);
  for (const i of idx) if (name(i, 'indexes')) add(`idx:${i}`, `index ${i}`);
  for (const c of cols) if (c && name(c.table, 'columns') & name(c.column, 'columns')) add(`col:${c.table}.${c.column}`, `column ${c.table}.${c.column}`);
  const c = e.expectedCounts || {};
  const actual = { tables: tables.length, foreignKeys: fks.length, indexes: idx.length, columns: cols.length };
  for (const k of Object.keys(actual)) {
    if (c[k] !== actual[k]) errors.push(`count assertion failed for ${k}: file declares ${c[k]}, list has ${actual[k]}`);
    if (actual[k] > CEILING[k]) errors.push(`${k} is above the ceiling ${CEILING[k]} (${actual[k]}): the list may only shrink`);
  }
  const total = actual.tables + actual.foreignKeys + actual.indexes + actual.columns;
  if (c.total !== total) errors.push(`count assertion failed for total: file declares ${c.total}, list has ${total}`);
  return { errors, keys, total };
}

/** Judge a diff text against the exception file text. Returns { ok, errors, matched }. */
export function judge(diffText, exceptionsRaw, today) {
  const { errors, keys, total } = loadExceptions(exceptionsRaw, today);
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
  return { ok: errors.length === 0, errors, matched: errors.length === 0 ? total : 0 };
}

function arg(name) { const i = process.argv.indexOf(name); return i > -1 ? process.argv[i + 1] : undefined; }

function main() {
  const excPath = arg('--exceptions') || path.join(HERE, 'ratchet', 'migrate-diff-exceptions.json');
  const today = arg('--today') || new Date().toISOString().slice(0, 10);
  let diffText;
  const diffFile = arg('--diff-file');
  if (diffFile) {
    try { diffText = fs.readFileSync(diffFile, 'utf8'); } catch (err) { console.error(`migrate-diff-gate: cannot read ${diffFile}: ${err.message}`); process.exit(1); }
  } else {
    if (!process.env.DATABASE_URL) { console.error('migrate-diff-gate: DATABASE_URL (a migrated scratch database) is required'); process.exit(1); }
    const r = spawnSync('npx', ['prisma7', 'migrate', 'diff', '--from-config-datasource', '--to-schema', 'prisma/schema.prisma', '--script'], { cwd: path.join(ROOT, 'apps', 'api'), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) { console.error(`migrate-diff-gate: prisma7 migrate diff failed (exit ${r.status})\n${r.stderr}`); process.exit(1); }
    diffText = r.stdout;
  }
  let raw;
  try { raw = fs.readFileSync(excPath, 'utf8'); } catch (err) { console.error(`migrate-diff-gate: cannot read ${excPath}: ${err.message}`); process.exit(1); }
  const res = judge(diffText, raw, today);
  if (!res.ok) {
    console.error('migrate-diff-gate: FAIL');
    for (const e of res.errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log(`migrate-diff-gate: OK, the diff equals the ${res.matched} documented exceptions and nothing else (list expires ${JSON.parse(raw).expires}).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
