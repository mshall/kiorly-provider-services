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
// Compares git blob ids (no file content is downloaded): `git hash-object` locally against `git ls-tree` of the marketplace trees.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const movedFile = path.join(ROOT, 'vendor/kiorly-platform/moved.json'); // the extraction manifest: source.sha + moved[]
const REMOTE = process.env.DUP_GUARD_REPO ?? 'https://github.com/mshall/kiorly-marketplace.git';
const API_PREFIX = 'apps/api/src/'; // the extraction moved the SHARED zone of the marketplace API (moved[] paths are relative to this)
const PLUMBING = /^(LICENSE|\.gitignore|\.dockerignore|\.gitleaks\.toml|libs\.lock\.json|package-lock\.json)$|(^|\/)(\.gitkeep|tsconfig[^/]*\.json|nest-cli\.json)$/;
const MIN_BYTES = 64;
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

const pin = readExtractionPin();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dup-guard-'));
try {
  git(tmp, 'init', '-q');

  // 1) marketplace main — the full tree, unchanged comparison.
  const mainRef = process.env.DUP_GUARD_MAIN_REF ?? 'main';
  const mainBlobs = new Map(); // blob id -> marketplace path (main)
  git(tmp, 'fetch', '-q', '--depth', '1', '--filter=blob:none', REMOTE, mainRef);
  for (const line of git(tmp, 'ls-tree', '-r', 'FETCH_HEAD').split('\n')) { const m = line.match(/^\d+ blob ([0-9a-f]{40})\t(.+)$/); if (m) mainBlobs.set(m[1], m[2]); }

  // 2) the extraction commit — ONLY the paths it actually moved (moved.json moved[]).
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
  if (pinnedBlobs.size === 0) fail(`the extraction commit ${pin.sha} has none of the ${pin.moved.size} moved paths (wrong manifest source.sha?)`);

  const tracked = git(ROOT, 'ls-files', '-z').split('\0').filter(Boolean);
  const dup = [];
  for (const f of tracked) {
    const abs = path.join(ROOT, f);
    if (!fs.existsSync(abs) || fs.statSync(abs).size < MIN_BYTES || PLUMBING.test(f)) continue;
    const id = git(ROOT, 'hash-object', '--', f).trim();
    const other = mainBlobs.get(id) ?? pinnedBlobs.get(id);
    if (!other) continue;
    dup.push(`${f} is byte-identical to marketplace ${other}`);
  }
  if (dup.length) { console.error(dup.join('\n')); console.error(`duplicate-guard: FAIL (${dup.length} duplicated files)`); process.exit(1); }
  console.log(`duplicate-guard: OK (${tracked.length} files checked; ${pinnedBlobs.size} moved paths compared at ${pin.sha.slice(0, 8)})`);
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
