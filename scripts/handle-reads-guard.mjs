#!/usr/bin/env node
// R7 (W288, 25 Dec 2026): handle-based access to a table another zone owns. Shrink-only ratchet; additive companion of the R1-R6 scanner.
//
// Why: R1-R6 classify modules and imports, so a provider module that reads a MARKETPLACE-owned table through an injected owner-read handle
// (`MARKETPLACE_OWNED_READS` / `MARKETPLACE_OWNED_ACCESS`, typed `MarketplaceOwnedReads` / `MarketplaceOwnedAccess`) is invisible to them, and `data-ownership-check.mjs`
// only sees `prisma|tx|db|client.<model>.<write>(`. This guard counts those handle sites in production source and lets the number only fall.
//
// What counts as a site (production files of apps/api/src: no *.spec/*.test/*.xspec/*.d.ts, no test directories):
//   - `<handle>.<delegate>[(tx)].<op>(`            a table call through a handle (op read or write, the delegate names the owner-table)
//   - `<handle>` used bare (passed on, aliased)    the handle escapes into a helper: counted as `*bare*`, so it cannot be laundered
//   - `MARKETPLACE_OWNED_READS|ACCESS` outside an import line   a DI injection / provide of the foreign-table token (`*token*`)
// A handle name is any identifier declared with the type `MarketplaceOwnedReads` / `MarketplaceOwnedAccess` (also inside `Pick<...>`) in that file.
// Exempt by design (one path, not an allowlist of debt): `apps/api/src/marketplace-bridge/marketplace-bridge.module.ts` binds the 503 stand-ins and is governed by
// scripts/bridge-register.mjs (owner, reason, removal, expiry). Nothing else is exempt.
//
// Ratchet (same convention as scripts/duplicate-guard.mjs):
//   - identity = file + delegate + op; the baseline stores a count per identity and a total ceiling; line numbers are not part of it;
//   - a site not in the baseline, a count above the baseline, or a total above the ceiling FAILS (also when the total stays equal elsewhere);
//   - a baseline row that no longer exists in code FAILS until `--update-baseline` removes it (the baseline cannot hide a shrink and later re-grow);
//   - the baseline must equal its canonical serialization; every baseline delegate must have a contract row in handle-reads-contracts.json (owner, replacement, wave);
//   - in a PR (RATCHET_BASE_REF, e.g. origin/main) the baseline is compared with the base branch: no new row, no higher count, no higher ceiling.
// Modes: (default) check | --update-baseline (remove or lower only; refuses any raise or addition) | --init-baseline (only when no baseline exists)
//        | --report <file> (markdown; also usable as the job summary) | --root <dir> (checkout root, tests).
// No network, no dependencies, read-only except the explicit baseline modes and --report.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SRC_DIR = 'apps/api/src';
export const BASELINE_REL = 'scripts/ratchet/handle-reads-baseline.json';
export const CONTRACTS_REL = 'scripts/ratchet/handle-reads-contracts.json';
export const EXEMPT = new Set(['apps/api/src/marketplace-bridge/marketplace-bridge.module.ts']);
export const READ_OPS = new Set(['findMany', 'findFirst', 'findFirstOrThrow', 'findUnique', 'findUniqueOrThrow', 'count', 'aggregate', 'groupBy']);
const TOKEN = /\bMARKETPLACE_OWNED_(READS|ACCESS)\b/;
const HANDLE_DECL = /(\w+)\s*\??\s*:\s*(?:Pick<\s*)?Marketplace(?:OwnedReads|OwnedAccess)\b/g;
const SKIP_DIR = new Set(['node_modules', 'dist', '.git', 'coverage', 'test', 'tests', '__tests__', 'test-kit']);
const skipFile = (f) => !f.endsWith('.ts') || /\.(spec|test|xspec|d)\.ts$/.test(f);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Strip comments and string-free noise is NOT attempted (regex on source); line comments and block comments are blanked so documentation never counts. */
export function blankComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`])\/\/[^\n]*/g, (m, p) => p + ' '.repeat(m.length - p.length));
}

/** Sites of one file: [{delegate, op, kind}] where kind is read | write | bare | token. */
export function scanText(text) {
  const src = blankComments(text);
  const out = [];
  const handles = new Set([...src.matchAll(HANDLE_DECL)].map((m) => m[1]));
  for (const h of handles) {
    const call = new RegExp(`\\b${esc(h)}\\s*\\??\\.\\s*(\\w+)\\s*(?:\\((?:[^()]|\\([^()]*\\))*\\))?\\s*\\??\\.\\s*(\\w+)\\s*\\(`, 'g');
    let callCount = 0;
    for (const m of src.matchAll(call)) { out.push({ delegate: m[1], op: m[2], kind: READ_OPS.has(m[2]) ? 'read' : 'write' }); callCount++; }
    // every reference of the identifier that is not the declaration and not the head of a `<h>.<delegate>` access is a bare use (the handle escapes)
    const all = [...src.matchAll(new RegExp(`\\b${esc(h)}\\b`, 'g'))].length;
    const decl = [...src.matchAll(new RegExp(`\\b${esc(h)}\\s*\\??\\s*:\\s*(?:Pick<\\s*)?Marketplace(?:OwnedReads|OwnedAccess)\\b`, 'g'))].length;
    const headed = [...src.matchAll(new RegExp(`\\b${esc(h)}\\s*\\??\\.\\s*\\w+`, 'g'))].length;
    const bare = all - decl - headed;
    for (let i = 0; i < bare; i++) out.push({ delegate: '*', op: '*bare*', kind: 'bare' });
    void callCount;
  }
  for (const line of src.split('\n')) {
    if (/^\s*import\b/.test(line) || /^\s*}\s*from\b/.test(line)) continue;
    const t = line.match(new RegExp(TOKEN.source, 'g'));
    if (t) for (const x of t) out.push({ delegate: x, op: '*token*', kind: 'token' });
  }
  return out;
}

function walk(dir, rel, files) {
  for (const name of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, name);
    const r = `${rel}/${name}`;
    const st = fs.statSync(p);
    if (st.isDirectory()) { if (!SKIP_DIR.has(name)) walk(p, r, files); } else if (!skipFile(name)) files.push(r);
  }
}

/** Counts per identity `file|delegate|op` for the checkout at root (sorted, canonical). */
export function scan(root) {
  const base = path.join(root, SRC_DIR);
  if (!fs.existsSync(base)) throw new Error(`${SRC_DIR} not found under ${root} (fail closed: an empty scan proves nothing)`);
  const files = [];
  walk(base, SRC_DIR, files);
  if (files.length === 0) throw new Error('the scan found no production source file (fail closed)');
  const counts = new Map();
  for (const f of files) {
    if (EXEMPT.has(f)) continue;
    for (const s of scanText(fs.readFileSync(path.join(root, f), 'utf8'))) {
      const key = `${f}\u0000${s.delegate}\u0000${s.op}\u0000${s.kind}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const rows = [...counts.entries()].map(([k, count]) => { const [file, delegate, op, kind] = k.split('\u0000'); return { file, delegate, op, kind, count }; });
  rows.sort((a, b) => (a.file + a.delegate + a.op).localeCompare(b.file + b.delegate + b.op));
  return { filesScanned: files.length, rows };
}

export const idOf = (r) => `${r.file}|${r.delegate}|${r.op}`;
export const total = (rows) => rows.reduce((n, r) => n + r.count, 0);
export const canonical = (b) => JSON.stringify(b, null, 1) + '\n';
export const makeBaseline = (rows) => ({ schema: 1, rule: 'R7', ceiling: total(rows), files: new Set(rows.map((r) => r.file)).size, entries: rows.map((r) => ({ file: r.file, delegate: r.delegate, op: r.op, kind: r.kind, count: r.count })) });

/** Pure verdict. `base` is the baseline of the PR base branch (or null). Returns {errors, notes}. */
export function judge({ rows, baseline, contracts, base }) {
  const errors = [];
  const notes = [];
  if (!baseline || baseline.schema !== 1 || baseline.rule !== 'R7' || !Array.isArray(baseline.entries) || !Number.isInteger(baseline.ceiling)) return { errors: ['the baseline is missing or invalid (fail closed)'], notes };
  const bmap = new Map(baseline.entries.map((e) => [idOf(e), e]));
  if (bmap.size !== baseline.entries.length) errors.push('the baseline has duplicate identities');
  const cmap = new Map(rows.map((r) => [idOf(r), r]));
  for (const r of rows) {
    const b = bmap.get(idOf(r));
    if (!b) errors.push(`NEW foreign-table handle site: ${r.file} ${r.delegate}.${r.op} (${r.kind}) x${r.count}; read the owner contract instead (scripts/ratchet/handle-reads-contracts.json)`);
    else if (r.count > b.count) errors.push(`MORE sites than the baseline: ${r.file} ${r.delegate}.${r.op} ${b.count} -> ${r.count}`);
  }
  for (const b of baseline.entries) {
    const r = cmap.get(idOf(b));
    if (!r) errors.push(`stale baseline row (code no longer has it): ${b.file} ${b.delegate}.${b.op}; run node scripts/handle-reads-guard.mjs --update-baseline`);
    else if (r.count < b.count) errors.push(`baseline row can shrink: ${b.file} ${b.delegate}.${b.op} ${b.count} -> ${r.count}; run node scripts/handle-reads-guard.mjs --update-baseline`);
  }
  const sum = total(rows);
  if (sum > baseline.ceiling) errors.push(`total ${sum} is above the ceiling ${baseline.ceiling}`);
  if (baseline.ceiling !== total(baseline.entries)) errors.push(`the ceiling ${baseline.ceiling} differs from the sum of the baseline rows ${total(baseline.entries)}`);
  if (baseline.files !== new Set(baseline.entries.map((e) => e.file)).size) errors.push('the baseline file count differs from its rows');
  if (canonical(makeBaselineLike(baseline)) !== canonical(baseline)) errors.push('the baseline is not in canonical form (never edit it by hand)');
  if (contracts) {
    const cm = contracts.delegates ?? {};
    for (const d of new Set(baseline.entries.filter((e) => e.kind !== 'token' && e.kind !== 'bare').map((e) => e.delegate))) {
      const c = cm[d];
      if (!c || !c.owner || !c.replacement || !c.wave) errors.push(`no contract row (owner, replacement, wave) for delegate ${d} in ${CONTRACTS_REL}`);
    }
  } else errors.push(`${CONTRACTS_REL} is missing (fail closed)`);
  if (base) {
    if (base.ceiling < baseline.ceiling) errors.push(`the ceiling rose against the base branch: ${base.ceiling} -> ${baseline.ceiling}`);
    const bb = new Map(base.entries.map((e) => [idOf(e), e]));
    for (const e of baseline.entries) {
      const o = bb.get(idOf(e));
      if (!o) errors.push(`the baseline gained a row against the base branch: ${e.file} ${e.delegate}.${e.op}`);
      else if (e.count > o.count) errors.push(`the baseline count rose against the base branch: ${e.file} ${e.delegate}.${e.op} ${o.count} -> ${e.count}`);
    }
  }
  notes.push(`sites ${sum} of ceiling ${baseline.ceiling} in ${new Set(rows.map((r) => r.file)).size} files`);
  return { errors, notes };
}
const makeBaselineLike = (b) => ({ schema: b.schema, rule: b.rule, ceiling: b.ceiling, files: b.files, entries: b.entries.map((r) => ({ file: r.file, delegate: r.delegate, op: r.op, kind: r.kind, count: r.count })) });

export function report({ rows, baseline, contracts }) {
  const byWave = new Map();
  const cm = contracts?.delegates ?? {};
  for (const r of rows) {
    const w = r.kind === 'token' || r.kind === 'bare' ? 'wiring' : (cm[r.delegate]?.wave ?? '?');
    byWave.set(w, (byWave.get(w) ?? 0) + r.count);
  }
  const lines = ['# R7 handle-based foreign-table access (shrink-only)', '', `Sites: **${total(rows)}** (ceiling ${baseline?.ceiling ?? '?'}), files: ${new Set(rows.map((r) => r.file)).size}`, '', '| Wave | Sites |', '|---|---|'];
  for (const [w, n] of [...byWave.entries()].sort()) lines.push(`| ${w} | ${n} |`);
  lines.push('', 'Kinds: ' + ['read', 'write', 'bare', 'token'].map((k) => `${k} ${total(rows.filter((r) => r.kind === k))}`).join(', '), '');
  return lines.join('\n');
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

function main(argv) {
  const flag = (n) => argv.includes(n);
  const arg = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const root = path.resolve(arg('--root') ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
  const bfile = path.join(root, BASELINE_REL);
  const cfile = path.join(root, CONTRACTS_REL);
  let scanned;
  try { scanned = scan(root); } catch (e) { console.error(`handle-reads-guard: FAIL, ${e.message}`); return 1; }
  const contracts = readJson(cfile);
  if (flag('--init-baseline')) {
    if (fs.existsSync(bfile)) { console.error('handle-reads-guard: FAIL, a baseline already exists (--init-baseline works only when none exists)'); return 1; }
    fs.writeFileSync(bfile, canonical(makeBaseline(scanned.rows)));
    console.log(`handle-reads-guard: baseline written (${total(scanned.rows)} sites)`);
    return 0;
  }
  const baseline = readJson(bfile);
  if (flag('--update-baseline')) {
    if (!baseline) { console.error('handle-reads-guard: FAIL, no baseline to update'); return 1; }
    const bmap = new Map(baseline.entries.map((e) => [idOf(e), e]));
    for (const r of scanned.rows) {
      const b = bmap.get(idOf(r));
      if (!b || r.count > b.count) { console.error(`handle-reads-guard: FAIL, --update-baseline only removes or lowers; refused: ${r.file} ${r.delegate}.${r.op}`); return 1; }
    }
    fs.writeFileSync(bfile, canonical(makeBaseline(scanned.rows)));
    console.log(`handle-reads-guard: baseline lowered to ${total(scanned.rows)} sites`);
    return 0;
  }
  let base = null;
  const baseRef = process.env.RATCHET_BASE_REF;
  if (baseRef) {
    try { base = JSON.parse(execFileSync('git', ['-C', root, 'show', `${baseRef}:${BASELINE_REL}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })); } catch { base = null; /* the base has no baseline yet: this PR introduces it */ }
  }
  const { errors, notes } = judge({ rows: scanned.rows, baseline, contracts, base });
  if (arg('--report')) { fs.mkdirSync(path.dirname(path.resolve(arg('--report'))), { recursive: true }); fs.writeFileSync(arg('--report'), report({ rows: scanned.rows, baseline, contracts })); }
  if (errors.length) { for (const e of errors) console.error(`handle-reads-guard: ${e}`); console.error('handle-reads-guard: FAIL'); return 1; }
  console.log(`handle-reads-guard: OK (${notes.join('; ')})`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exit(main(process.argv.slice(2)));
