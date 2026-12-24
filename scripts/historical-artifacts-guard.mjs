#!/usr/bin/env node
// G02 Option B guard (founder decision 24 Dec 2026, W344): the four historical no-copies migration entries are immutable historical compatibility artifacts.
//   node scripts/historical-artifacts-guard.mjs [--report <file>]
// Reads scripts/ratchet/historical-migration-artifacts.json (exact paths and SHA-256, no wildcards) and fails when:
//   1. the record is malformed, lists a glob/absolute/parent path, a duplicate, other than exactly four artifacts, or no longer says Option B / migrationTransitionValidated false;
//   2. an artifact is missing, not a tracked regular file (a symlink or untracked file does not count), or its SHA-256 or git blob differs from the record (edit, replacement, removal);
//   3. a tracked or untracked file exists under a frozen tree that the record does not list exactly (a NEW migration or schema file under apps/api/prisma/split), or a listed one changed;
//   4. the no-copies baseline's migration entries are not exactly the recorded paths (with the recorded blobs), or the backlog says migrationTransitionValidated is true (nobody hand-sets it);
//   5. RATCHET_BASE_REF is set and the record's decision, artifacts or frozenTrees differ in any way from the PR base (the allowlist cannot grow, shrink or be edited in a PR), or the
//      record was removed relative to the base. The first PR that introduces the record has no base copy and passes this check only.
// Never edits anything, never calls another repository, no network. New Provider migrations stay possible under apps/api/prisma/migrations; they are additive and the
// duplicate-guard ratchet (scripts/duplicate-guard.mjs) fails any byte copy of a Marketplace file there.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = process.env.HISTORICAL_GUARD_ROOT ? path.resolve(process.env.HISTORICAL_GUARD_ROOT) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const RECORD_REL = 'scripts/ratchet/historical-migration-artifacts.json';
const BASELINE_REL = 'scripts/ratchet/duplicate-baseline.json';
const BACKLOG_REL = 'scripts/ratchet/remediation-backlog.json';
const argv = process.argv.slice(2);
const reportFile = argv.includes('--report') ? argv[argv.indexOf('--report') + 1] : null;

const git = (...a) => execFileSync('git', ['-C', ROOT, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 });
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const SAFE_PATH = /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/; // no glob characters, no leading slash or dot segment start
const isSafe = (p) => typeof p === 'string' && SAFE_PATH.test(p) && !p.split('/').some((s) => s === '' || s === '.' || s === '..') && !/[*?[\]{}!]/.test(p);
const HEX64 = /^[0-9a-f]{64}$/, HEX40 = /^[0-9a-f]{40}$/;
const stable = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((q) => [q, x[q]])) : x));

export function check() {
  const problems = [];
  const info = [];
  const bad = (m) => problems.push(m);
  let rec;
  try { rec = JSON.parse(fs.readFileSync(path.join(ROOT, RECORD_REL), 'utf8')); } catch (e) { return { problems: [`the record ${RECORD_REL} is missing or unreadable (fail closed): ${e.message}`], info, rec: null }; }

  // 1. record shape
  if (rec.schema !== 1) bad('record: schema must be 1');
  if (!rec.decision || rec.decision.id !== 'G02-OPTION-B') bad('record: decision.id must be G02-OPTION-B');
  if (rec.decision?.migrationTransitionValidated !== false) bad('record: decision.migrationTransitionValidated must be false (Option B never sets it; a validated transition is a separate founder-approved change)');
  if (rec.decision?.optionCNotApproved !== true) bad('record: decision.optionCNotApproved must be true');
  const arts = Array.isArray(rec.artifacts) ? rec.artifacts : [];
  if (arts.length !== 4) bad(`record: exactly 4 artifacts required, found ${arts.length}`);
  const seen = new Set();
  for (const a of arts) {
    if (!isSafe(a?.path)) { bad(`record: artifact path is not an exact relative path (no wildcards): ${JSON.stringify(a?.path)}`); continue; }
    if (seen.has(a.path)) bad(`record: duplicate artifact path ${a.path}`);
    seen.add(a.path);
    if (!HEX64.test(a.sha256 ?? '')) bad(`record: ${a.path} has no valid sha256`);
    if (!HEX40.test(a.gitBlob ?? '')) bad(`record: ${a.path} has no valid gitBlob`);
    for (const k of ['originalOwner', 'historicalPurpose']) if (typeof a[k] !== 'string' || !a[k].trim()) bad(`record: ${a.path} lacks ${k}`);
    if (!a.original || !isSafe(a.original.path) || !HEX64.test(a.original.sha256 ?? '') || !HEX40.test(a.original.introducedCommit ?? '')) bad(`record: ${a.path} lacks a complete original (path, sha256, introducedCommit)`);
    if (!a.currentExecution || typeof a.currentExecution.behaviour !== 'string' || typeof a.currentExecution.prismaMigrateDeploy !== 'boolean') bad(`record: ${a.path} lacks currentExecution`);
  }
  const trees = Array.isArray(rec.frozenTrees) ? rec.frozenTrees : [];
  if (trees.length < 1) bad('record: frozenTrees must list the closed split tree');
  for (const t of trees) {
    if (!isSafe(t?.root)) bad(`record: frozen tree root is not an exact path: ${JSON.stringify(t?.root)}`);
    for (const f of t?.files ?? []) if (!isSafe(f?.path) || !HEX64.test(f?.sha256 ?? '')) bad(`record: frozen file entry invalid: ${JSON.stringify(f)}`);
  }
  if (problems.length) return { problems, info, rec };

  // 2. artifacts on disk
  const tracked = new Set(git('ls-files', '-z').split('\0').filter(Boolean));
  for (const a of arts) {
    const abs = path.join(ROOT, a.path);
    let st; try { st = fs.lstatSync(abs); } catch { bad(`ARTIFACT REMOVED OR MOVED: ${a.path}`); continue; }
    if (!st.isFile()) { bad(`ARTIFACT REPLACED by a non-regular file (symlink or directory): ${a.path}`); continue; }
    if (!tracked.has(a.path)) bad(`ARTIFACT NOT TRACKED by git: ${a.path}`);
    const got = sha256(abs);
    if (got !== a.sha256) bad(`ARTIFACT MODIFIED OR REPLACED: ${a.path} sha256 ${got} != recorded ${a.sha256}`);
    const blob = git('hash-object', '--', a.path).trim();
    if (blob !== a.gitBlob) bad(`ARTIFACT git blob differs: ${a.path} ${blob} != recorded ${a.gitBlob}`);
  }

  // 3. frozen trees are closed
  for (const t of trees) {
    const want = new Map(t.files.map((f) => [f.path, f.sha256]));
    const prefix = `${t.root}/`;
    const present = new Set([...tracked].filter((p) => p.startsWith(prefix)));
    for (const p of git('ls-files', '-z', '--others', '--exclude-standard', '--', t.root).split('\0').filter(Boolean)) present.add(p);
    for (const p of present) if (!want.has(p)) bad(`NEW FILE in the closed tree ${t.root}: ${p} (new Provider migrations go under apps/api/prisma/migrations, never under the split tree)`);
    for (const [p, h] of want) {
      if (!present.has(p)) { bad(`FROZEN FILE REMOVED: ${p}`); continue; }
      let st; try { st = fs.lstatSync(path.join(ROOT, p)); } catch { bad(`FROZEN FILE REMOVED: ${p}`); continue; }
      if (!st.isFile()) { bad(`FROZEN FILE REPLACED by a non-regular file: ${p}`); continue; }
      if (sha256(path.join(ROOT, p)) !== h) bad(`FROZEN FILE MODIFIED: ${p}`);
    }
    for (const a of arts) if (a.path.startsWith(prefix) && !want.has(a.path)) bad(`record: artifact ${a.path} is inside ${t.root} but not in its frozen file list`);
  }

  // 4. coupling with the no-copies ratchet
  try {
    const baseline = JSON.parse(fs.readFileSync(path.join(ROOT, BASELINE_REL), 'utf8'));
    const mig = (baseline.entries ?? []).filter((e) => e.class === 'migration');
    const recPaths = new Set(arts.map((a) => a.path));
    for (const e of mig) {
      if (!recPaths.has(e.path)) bad(`the no-copies baseline has a migration entry that is not an approved historical artifact: ${e.path}`);
      else if (e.blob !== arts.find((a) => a.path === e.path).gitBlob) bad(`the no-copies baseline blob of ${e.path} differs from the record`);
    }
    for (const p of recPaths) if (!mig.some((e) => e.path === p)) bad(`approved artifact ${p} is no longer a migration entry of the no-copies baseline (Option B keeps all four entries)`);
  } catch (e) { bad(`the no-copies baseline is unreadable (fail closed): ${e.message}`); }
  try {
    const backlog = JSON.parse(fs.readFileSync(path.join(ROOT, BACKLOG_REL), 'utf8'));
    if (backlog.migrationTransitionValidated !== false) bad('remediation-backlog.json: migrationTransitionValidated must stay false (no validated ownership transition exists; never hand-set)');
  } catch (e) { bad(`the remediation backlog is unreadable (fail closed): ${e.message}`); }

  // 5. base comparison
  const baseRef = process.env.RATCHET_BASE_REF;
  if (baseRef) {
    let raw = null;
    try { raw = git('show', `${baseRef}:${RECORD_REL}`); } catch (e) { if (!/exists on disk, but not in|does not exist|path .* does not exist/i.test(String(e.stderr ?? ''))) bad(`cannot read the record at RATCHET_BASE_REF ${baseRef} (fail closed): ${String(e.stderr ?? e.message).trim().slice(0, 200)}`); }
    if (raw === null) info.push(`no record at ${baseRef}: this change introduces it (base comparison skipped)`);
    else {
      let b; try { b = JSON.parse(raw); } catch { b = null; bad(`the record at ${baseRef} is unreadable (fail closed)`); }
      if (b) for (const k of ['decision', 'artifacts', 'frozenTrees']) if (stable(b[k]) !== stable(rec[k])) bad(`the allowlist section "${k}" differs from ${baseRef}: it cannot be edited, extended or reduced in a pull request`);
    }
  }
  return { problems, info, rec };
}

function main() {
  const { problems, info, rec } = check();
  const lines = ['# G02 Option B: historical migration artifacts', ''];
  if (rec?.artifacts) { lines.push('| id | path | sha256 | executed by Prisma |', '|---|---|---|---|'); for (const a of rec.artifacts) lines.push(`| ${a.id} | \`${a.path}\` | \`${a.sha256.slice(0, 16)}\` | ${a.currentExecution?.prismaMigrateDeploy ? 'yes' : 'no'} |`); lines.push(''); }
  for (const i of info) lines.push(`note: ${i}`);
  if (problems.length) { lines.push(`FAIL (${problems.length}):`, ...problems.map((p) => `- ${p}`)); } else lines.push('PASS: all four artifacts and the closed split tree are unchanged.');
  const text = lines.join('\n') + '\n';
  if (reportFile) { fs.mkdirSync(path.dirname(path.resolve(reportFile)), { recursive: true }); fs.writeFileSync(reportFile, text); }
  if (problems.length) { console.error(text); process.exit(1); }
  console.log(text);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
