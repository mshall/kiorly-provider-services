#!/usr/bin/env node
// No duplicated code across repositories (founder rule). Fails when a tracked file of this repository is byte-identical to a file of the marketplace repository.
// Two marketplace trees are compared:
//   - `main` (fresh): every file, full comparison (unchanged);
//   - the extraction commit named in vendor/kiorly-platform/moved.json `source.sha`: ONLY the paths listed in its `moved` array — the files the
//     extraction actually moved into @kiorly/platform. A provider file equal to an old marketplace file that no longer exists in that tree is not a
//     duplicate (the 269 historical matches after #465: those marketplace paths were moved away / removed, and none is a `moved` path).
// There is NO allowlist and no transition: shared code lives once, in a package (docs/SEPARATION_BRIDGE.md). Exempt only:
//   - repository plumbing that is identical by nature (licence, ignore files, tiny files, the library consumption config).
// The manifest and the extraction commit are mandatory: if either cannot be read the guard FAILS (it never silently skips the pinned comparison).
// Compares git blob ids (no file content is downloaded): the index blob ids (`git ls-files -s`) against `git ls-tree` of the marketplace trees.
// Marketplace source: live fetch (default) or `--manifest <file>` / DUP_GUARD_MANIFEST (committed manifest, no network; AH-D4; see scripts/ratchet/README.md). `--dump-found <file>` writes the relationship set (parity evidence).
// Modes: (default) check | --update-baseline (remove-only) | --init-baseline (only when no baseline exists) | --report <file> (markdown; also the CI job summary).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const arg = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const movedFile = path.join(ROOT, 'vendor/kiorly-platform/moved.json'); // the extraction manifest: source.sha + moved[]
const REMOTE = process.env.DUP_GUARD_REPO ?? 'https://github.com/mshall/kiorly-marketplace.git';
const API_PREFIX = 'apps/api/src/'; // the extraction moved the SHARED zone of the marketplace API (moved[] paths are relative to this)
const PLUMBING = /^(LICENSE|\.gitignore|\.dockerignore|\.gitleaks\.toml|libs\.lock\.json|package-lock\.json)$|(^|\/)(\.gitkeep|tsconfig[^/]*\.json|nest-cli\.json)$/;
const MIN_BYTES = 64;
const BASELINE_FILE = path.join(ROOT, 'scripts/ratchet/duplicate-baseline.json');
const BACKLOG_FILE = path.join(ROOT, 'scripts/ratchet/remediation-backlog.json');
const BASELINE_REL = 'scripts/ratchet/duplicate-baseline.json';
const MIGRATION = /(^|\/)prisma\/(split\/[^/]+\/)?migrations\/|(^|\/)migration_lock\.toml$/;
const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', maxBuffer: 1 << 29, stdio: ['ignore', 'pipe', 'pipe'] });

function fail(message) {
  console.error(`duplicate-guard: FAIL — ${message}`);
  process.exit(1);
}

function readExtractionPin() {
  if (!fs.existsSync(movedFile)) fail(`the extraction manifest ${path.relative(ROOT, movedFile)} is missing (run the prepare/bootstrap step; the pinned comparison is never skipped)`);
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(movedFile, 'utf8')); } catch (e) { fail(`the extraction manifest ${path.relative(ROOT, movedFile)} is unreadable: ${e.message}`); }
  const sha = manifest?.source?.sha;
  const moved = manifest?.moved;
  if (!/^[0-9a-f]{40}$/.test(String(sha ?? ''))) fail(`the extraction manifest has no 40-hex source.sha (got ${JSON.stringify(sha)})`);
  if (!Array.isArray(moved) || moved.length === 0) fail('the extraction manifest has no moved[] paths');
  return { sha, moved: new Set(moved) };
}

// ---- ratchet: baseline + backlog (fail closed on anything missing or invalid) ----------------------------------------------------------------
const canonical = (b) => JSON.stringify(b, null, 1) + '\n';
const readJson = (file, what) => {
  if (!fs.existsSync(file)) fail(`${what} ${path.relative(ROOT, file)} is missing (fail closed)`);
  try { return { raw: fs.readFileSync(file, 'utf8'), json: JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch (e) { fail(`${what} ${path.relative(ROOT, file)} is unreadable: ${e.message}`); }
};
const str = (v) => typeof v === 'string' && v.length > 0;
function loadBacklog() {
  const { json: b } = readJson(BACKLOG_FILE, 'the remediation backlog');
  const ok = b && b.schema === 1 && typeof b.migrationTransitionValidated === 'boolean' && Array.isArray(b.items) && b.items.length > 0 && b.exit && Array.isArray(b.exit.criteria) && str(b.exit.action)
    && b.items.every((i) => str(i.id) && str(i.match) && str(i.owner) && str(i.justification) && str(i.agent) && str(i.dependency) && str(i.milestone));
  if (!ok) fail('the remediation backlog is invalid (schema 1: migrationTransitionValidated, exit{criteria[],action}, items[{id,match,owner,justification,agent,dependency,milestone}])');
  if (new Set(b.items.map((i) => i.id)).size !== b.items.length) fail('the remediation backlog has duplicate item ids');
  for (const i of b.items) { try { new RegExp(i.match); } catch { fail(`the remediation backlog item ${i.id} has an invalid match pattern`); } }
  return b;
}
function loadBaseline(backlog) {
  const { raw, json: b } = readJson(BASELINE_FILE, 'the duplicate baseline');
  const ids = new Set(backlog.items.map((i) => i.id));
  const ok = b && b.schema === 1 && Number.isInteger(b.ceiling) && b.ceiling >= 0 && Array.isArray(b.entries) && b.ceiling === b.entries.length
    && b.entries.every((e) => str(e.path) && /^[0-9a-f]{40}$/.test(String(e.blob)) && str(e.marketplacePath) && str(e.class) && str(e.owner) && str(e.justification) && ids.has(e.remediation));
  if (!ok) fail('the duplicate baseline is invalid or corrupt (schema 1, ceiling === entries.length, every entry needs path/blob/marketplacePath/class/owner/justification and a known remediation id)');
  const paths = b.entries.map((e) => e.path);
  if (new Set(paths).size !== paths.length || paths.join('\n') !== [...paths].sort().join('\n')) fail('the duplicate baseline has duplicate or unsorted entries');
  if (raw !== canonical(b)) fail('the duplicate baseline is not byte-identical to its canonical form: it may only be changed by `node scripts/duplicate-guard.mjs --update-baseline` (remove-only)');
  return b;
}
const classOf = (p) => (MIGRATION.test(p) ? 'migration' : /^docs\//.test(p) ? 'docs' : /(^|\/)(test|fixtures)\//.test(p) ? 'test-fixture' : 'source');

// Marketplace side, source 1 (default, unchanged): fetch the two marketplace trees at check time (blob ids only, no file content).
function loadMarketplaceLive(pin) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dup-guard-'));
  try {
    git(tmp, 'init', '-q');
    const mainRef = process.env.DUP_GUARD_MAIN_REF ?? 'main';
    const mainBlobs = new Map(); // blob id -> marketplace path (main)
    git(tmp, 'fetch', '-q', '--depth', '1', '--filter=blob:none', REMOTE, mainRef);
    for (const line of git(tmp, 'ls-tree', '-r', 'FETCH_HEAD').split('\n')) { const m = line.match(/^\d+ blob ([0-9a-f]{40})\t(.+)$/); if (m) mainBlobs.set(m[1], m[2]); }
    const pinnedBlobs = new Map(); // blob id -> marketplace path (extraction commit, moved paths only)
    try { git(tmp, 'fetch', '-q', '--depth', '1', '--filter=blob:none', REMOTE, pin.sha); }
    catch (e) { fail(`cannot read the extraction commit ${pin.sha} from ${REMOTE}: ${String(e.stderr ?? e.message ?? e).trim().split('\n')[0]}`); }
    for (const line of git(tmp, 'ls-tree', '-r', 'FETCH_HEAD').split('\n')) {
      const m = line.match(/^\d+ blob ([0-9a-f]{40})\t(.+)$/);
      if (!m) continue;
      const p = m[2];
      if (!p.startsWith(API_PREFIX)) continue;
      if (!pin.moved.has(p.slice(API_PREFIX.length))) continue;
      pinnedBlobs.set(m[1], p);
    }
    return { mainBlobs, pinnedBlobs, origin: 'live' };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

// Marketplace side, source 2 (AH-D4, `--manifest <file>` or DUP_GUARD_MANIFEST): a committed, versioned, digest-checked manifest written by
// `node scripts/duplicate-manifest.mjs`. No network and no other repository at check time; the result equals the live source at the recorded shas.
// Fail closed on anything unreadable, tampered, or inconsistent with the extraction manifest (moved.json). The manifest is refreshed deliberately.
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const pairs = (v) => Array.isArray(v) && v.every((x) => Array.isArray(x) && x.length === 2 && /^[0-9a-f]{40}$/.test(String(x[0])) && str(x[1]));
function loadMarketplaceManifest(pin, file) {
  const { json: m } = readJson(path.resolve(ROOT, file), 'the marketplace manifest');
  const ok = m && m.schema === 1 && /^[0-9a-f]{40}$/.test(String(m.main?.sha)) && /^[0-9a-f]{40}$/.test(String(m.extraction?.sha)) && pairs(m.main?.files) && pairs(m.extraction?.files) && /^[0-9a-f]{64}$/.test(String(m.digest)) && /^[0-9a-f]{64}$/.test(String(m.extraction?.movedSha256));
  if (!ok) fail(`the marketplace manifest ${file} is invalid (schema 1: main{sha,files[[blob,path]]}, extraction{sha,movedSha256,files}, digest)`);
  if (sha256(JSON.stringify([m.main.sha, m.main.files, m.extraction.sha, m.extraction.files])) !== m.digest) fail(`the marketplace manifest ${file} does not match its digest (edited by hand? regenerate with \`node scripts/duplicate-manifest.mjs\`)`);
  if (m.extraction.sha !== pin.sha) fail(`the marketplace manifest was generated for extraction commit ${m.extraction.sha} but moved.json pins ${pin.sha}: regenerate with \`node scripts/duplicate-manifest.mjs\``);
  if (m.extraction.movedSha256 !== sha256([...pin.moved].sort().join('\n'))) fail('the marketplace manifest was generated for a different moved[] list than vendor/kiorly-platform/moved.json: regenerate with `node scripts/duplicate-manifest.mjs`');
  return { mainBlobs: new Map(m.main.files), pinnedBlobs: new Map(m.extraction.files), origin: `manifest main@${m.main.sha.slice(0, 8)}` };
}

function computeDuplicates() {
  const pin = readExtractionPin();
  const manifestFile = arg('--manifest') ?? process.env.DUP_GUARD_MANIFEST;
  const { mainBlobs, pinnedBlobs, origin } = manifestFile ? loadMarketplaceManifest(pin, manifestFile) : loadMarketplaceLive(pin);
  if (pinnedBlobs.size === 0) fail(`the extraction commit ${pin.sha} has none of the ${pin.moved.size} moved paths (wrong manifest source.sha?)`);
  const found = new Map(); // provider path -> { blob, marketplacePath }  (identity of a relationship = the provider path)
  let tracked = 0;
  for (const rec of git(ROOT, 'ls-files', '-s', '-z').split('\0').filter(Boolean)) {
    const m = rec.match(/^\d+ ([0-9a-f]{40}) \d\t(.+)$/);
    if (!m) continue;
    tracked++;
    const [, id, f] = m;
    const abs = path.join(ROOT, f);
    if (!fs.existsSync(abs) || fs.statSync(abs).size < MIN_BYTES || PLUMBING.test(f)) continue;
    const other = mainBlobs.get(id) ?? pinnedBlobs.get(id);
    if (other) found.set(f, { blob: id, marketplacePath: other });
  }
  const dump = arg('--dump-found'); // parity evidence: the exact relationship set, sorted, independent of the marketplace source
  if (dump) fs.writeFileSync(path.resolve(dump), JSON.stringify([...found.keys()].sort().map((p) => ({ path: p, ...found.get(p) })), null, 1) + '\n');
  return { found, tracked, pinned: pinnedBlobs.size, sha: pin.sha, origin };
}

const backlog = loadBacklog();
const { found, tracked, pinned, sha, origin } = computeDuplicates();
const via = origin === 'live' ? '' : ` via ${origin}`; // only the manifest source is named; the live output stays byte-identical

if (flag('--init-baseline')) {
  if (fs.existsSync(BASELINE_FILE)) fail('--init-baseline refused: a baseline already exists (it can only shrink, via --update-baseline)');
  const entries = [...found.keys()].sort().map((p) => {
    const item = backlog.items.find((i) => new RegExp(i.match).test(p));
    if (!item) fail(`--init-baseline: no remediation-backlog item matches ${p} (add an owner decision for it first)`);
    return { path: p, blob: found.get(p).blob, marketplacePath: found.get(p).marketplacePath, class: classOf(p), owner: item.owner, justification: item.justification, remediation: item.id };
  });
  fs.mkdirSync(path.dirname(BASELINE_FILE), { recursive: true });
  fs.writeFileSync(BASELINE_FILE, canonical({ schema: 1, ceiling: entries.length, entries }));
  console.log(`duplicate-guard: baseline initialised with ${entries.length} existing duplicate relationships (ceiling ${entries.length})`);
  process.exit(0);
}

const baseline = loadBaseline(backlog);
const byPath = new Map(baseline.entries.map((e) => [e.path, e]));

if (flag('--update-baseline')) {
  const added = [...found.keys()].filter((p) => !byPath.has(p));
  if (added.length) fail(`--update-baseline refused: it can only REMOVE entries; ${added.length} new duplicate(s) would be added:\n  ${added.join('\n  ')}`);
  const kept = baseline.entries.filter((e) => found.has(e.path));
  const gone = baseline.entries.filter((e) => !found.has(e.path));
  const blockedMig = gone.filter((e) => e.class === 'migration' && !backlog.migrationTransitionValidated);
  if (blockedMig.length) fail(`--update-baseline refused: migration entries cannot leave the baseline before AH-C2 (migrationTransitionValidated is false):\n  ${blockedMig.map((e) => e.path).join('\n  ')}`);
  const next = { schema: 1, ceiling: kept.length, entries: kept.map((e) => ({ ...e, ...(e.class === 'migration' ? {} : { blob: found.get(e.path).blob, marketplacePath: found.get(e.path).marketplacePath }) })) };
  if (next.ceiling > baseline.ceiling) fail('--update-baseline refused: the ceiling would rise');
  fs.writeFileSync(BASELINE_FILE, canonical(next));
  console.log(`duplicate-guard: baseline updated, removed ${gone.length} entr${gone.length === 1 ? 'y' : 'ies'}; ceiling ${baseline.ceiling} -> ${next.ceiling}`);
  process.exit(0);
}

// ---- check ---------------------------------------------------------------------------------------------------------------------------------
const problems = [];
const added = [...found.keys()].sort().filter((p) => !byPath.has(p));
for (const p of added) problems.push(`NEW duplicate (not in the baseline): ${p} is byte-identical to marketplace ${found.get(p).marketplacePath}`);
if (found.size > baseline.ceiling) problems.push(`total ${found.size} exceeds the ceiling ${baseline.ceiling}`);
for (const e of baseline.entries) {
  if (found.has(e.path)) {
    if (e.class === 'migration' && found.get(e.path).blob !== e.blob) problems.push(`migration ${e.path} was modified (blocked by AH-C2: validated migration ownership transition)`);
  } else if (e.class === 'migration' && !backlog.migrationTransitionValidated) problems.push(`migration ${e.path} was moved, removed or modified (blocked by AH-C2: validated migration ownership transition)`);
  else problems.push(`baseline entry ${e.path} is no longer a duplicate: run \`node scripts/duplicate-guard.mjs --update-baseline\` to lower the ceiling (the baseline must equal what the guard regenerates)`);
}
const baseRef = process.env.RATCHET_BASE_REF;
if (baseRef) {
  let raw = null;
  try { raw = git(ROOT, 'show', `${baseRef}:${BASELINE_REL}`); } catch (e) { if (!/exists on disk, but not in|does not exist|path .* does not exist/i.test(String(e.stderr ?? ''))) fail(`RATCHET_BASE_REF=${baseRef} cannot be read (fail closed): ${String(e.stderr ?? e.message).trim().split('\n')[0]}`); }
  if (raw !== null) {
    let b; try { b = JSON.parse(raw); } catch { fail(`the baseline at ${baseRef} is unreadable (fail closed)`); }
    const basePaths = new Set((b.entries ?? []).map((e) => e.path));
    for (const e of baseline.entries) if (!basePaths.has(e.path)) problems.push(`baseline entry ${e.path} is not in ${baseRef}: the baseline cannot grow`);
    if (baseline.ceiling > b.ceiling) problems.push(`baseline ceiling ${baseline.ceiling} is above ${b.ceiling} at ${baseRef}: the ceiling can only decrease`);
  }
}

// ---- report (always written, also on failure) --------------------------------------------------------------------------------------------------
function report() {
  const row = (p) => { const e = byPath.get(p); const it = e && backlog.items.find((i) => i.id === e.remediation); return e ? `| \`${p}\` | existing | ${e.class} | ${e.owner} | ${e.justification} | ${it.agent} | ${it.dependency} | ${it.milestone} |` : `| \`${p}\` | **NEW** | ${classOf(p)} | (none: not authorised) | not allowed | - | - | - |`; };
  const rows = [...found.keys()].sort().map(row);
  const md = [
    '## no-copies ratchet (Write Once, temporary)', '',
    `**${problems.length ? 'FAIL' : 'PASS'}** — duplicate relationships: **${found.size}** / ceiling **${baseline.ceiling}** (existing ${found.size - added.length}, new ${added.length}, baseline entries ${baseline.entries.length}); ${tracked} files checked, ${pinned} moved paths compared at ${sha.slice(0, 8)}${via}.`, '',
    ...(problems.length ? ['### Problems', ...problems.map((x) => `- ${x}`), ''] : []),
    '### Relationships', '', '| Provider path | Status | Class | Canonical owner | Justification | Responsible agent | Remediation dependency | Target milestone |', '|---|---|---|---|---|---|---|---|', ...rows, '',
    '### Exit criteria', ...backlog.exit.criteria.map((c) => `- ${c}`), '', `**On exit:** ${backlog.exit.action}`, '',
  ].join('\n');
  const out = arg('--report') ?? process.env.DUP_GUARD_REPORT;
  if (out) { fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true }); fs.writeFileSync(out, md); }
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
}
report();
if (problems.length) { console.error(problems.join('\n')); console.error(`duplicate-guard: FAIL (${problems.length} problem(s); ${found.size} duplicates vs ceiling ${baseline.ceiling}, ${added.length} new)`); process.exit(1); }
console.log(`duplicate-guard: OK (ratchet: ${found.size} existing duplicates == ceiling ${baseline.ceiling}, 0 new; ${tracked} files checked; ${pinned} moved paths compared at ${sha.slice(0, 8)}${via})`);
