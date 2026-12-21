#!/usr/bin/env node
// No duplicated code across repositories (founder rule). Fails when a tracked file of this repository is byte-identical to a file of the marketplace repository
// (main and the pinned commit). There is NO allowlist and no transition: shared code lives once, in a package (docs/SEPARATION_BRIDGE.md). Exempt only:
//   - repository plumbing that is identical by nature (licence, ignore files, tiny files, the library consumption config).
// Compares git blob ids (no file content is downloaded): `git hash-object` locally against `git ls-tree` of the marketplace trees.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const movedFile = path.join(ROOT, 'vendor/kiorly-platform/moved.json'); // the marketplace commit the platform package was extracted from is compared too
const lock = fs.existsSync(movedFile) ? { sha: JSON.parse(fs.readFileSync(movedFile, 'utf8')).source.sha } : {};
const REPO = process.env.DUP_GUARD_REPO ?? 'https://github.com/mshall/kiorly-marketplace.git';
const PLUMBING = /^(LICENSE|\.gitignore|\.dockerignore|\.gitleaks\.toml|libs\.lock\.json|package-lock\.json)$|(^|\/)(\.gitkeep|tsconfig[^/]*\.json|nest-cli\.json)$/;
const MIN_BYTES = 64;
const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', maxBuffer: 1 << 29, stdio: ['ignore', 'pipe', 'pipe'] });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dup-guard-'));
try {
  git(tmp, 'init', '-q');
  const refs = [process.env.DUP_GUARD_MAIN_REF ?? 'main', lock.source?.sha ?? lock.sha].filter(Boolean);
  const blobs = new Map(); // blob id -> marketplace path
  for (const ref of refs) {
    git(tmp, 'fetch', '-q', '--depth', '1', '--filter=blob:none', REPO, ref);
    for (const line of git(tmp, 'ls-tree', '-r', 'FETCH_HEAD').split('\n')) { const m = line.match(/^\d+ blob ([0-9a-f]{40})\t(.+)$/); if (m) blobs.set(m[1], m[2]); }
  }
  const tracked = git(ROOT, 'ls-files', '-z').split('\0').filter(Boolean);
  const dup = [];
  for (const f of tracked) {
    const abs = path.join(ROOT, f);
    if (!fs.existsSync(abs) || fs.statSync(abs).size < MIN_BYTES || PLUMBING.test(f)) continue;
    const id = git(ROOT, 'hash-object', '--', f).trim();
    const other = blobs.get(id);
    if (!other) continue;
    dup.push(`${f} is byte-identical to marketplace ${other}`);
  }
  if (dup.length) { console.error(dup.join('\n')); console.error(`duplicate-guard: FAIL (${dup.length} duplicated files)`); process.exit(1); }
  console.log(`duplicate-guard: OK (${tracked.length} files checked)`);
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
