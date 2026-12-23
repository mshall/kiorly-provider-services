#!/usr/bin/env node
// Self-test for scripts/duplicate-guard.mjs — negative fixtures for the moved-path-scoped extraction-commit comparison.
// Fixtures: a temporary marketplace repo with two commits (the extraction commit = moved file + an old non-moved file; main = a fresh file, both old files gone)
// and a temporary provider repo. The real guard script is copied unchanged into each fixture.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const GUARD_SRC = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'duplicate-guard.mjs'), 'utf8');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dup-guard-test-'));
const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const write = (root, rel, content) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), content); };

let failures = 0;
const check = (name, cond, detail = '') => { if (cond) console.log(`ok   ${name}`); else { failures++; console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`); } };

try {
  // Marketplace: extraction commit has moved-old/service.ts (M) + notmoved/old.ts (Z); main deletes both and adds main-only/keep.ts (X).
  const m = path.join(base, 'marketplace');
  fs.mkdirSync(m); git(m, 'init', '-q', '-b', 'main'); git(m, 'config', 'user.email', 't@example.invalid'); git(m, 'config', 'user.name', 't');
  write(m, 'apps/api/src/moved-old/service.ts', 'M'.repeat(200));
  write(m, 'apps/api/src/notmoved/old.ts', 'Z'.repeat(200));
  git(m, 'add', '-A'); git(m, 'commit', '-q', '-m', 'extraction');
  const pinned = git(m, 'rev-parse', 'HEAD').trim();
  fs.rmSync(path.join(m, 'apps/api/src/moved-old'), { recursive: true, force: true });
  fs.rmSync(path.join(m, 'apps/api/src/notmoved'), { recursive: true, force: true });
  write(m, 'apps/api/src/main-only/keep.ts', 'X'.repeat(200));
  git(m, 'add', '-A'); git(m, 'commit', '-q', '-m', 'main after separation');

  const run = (files, manifest) => {
    const p = fs.mkdtempSync(path.join(base, 'provider-'));
    fs.mkdirSync(path.join(p, 'scripts'));
    fs.writeFileSync(path.join(p, 'scripts/duplicate-guard.mjs'), GUARD_SRC);
    git(p, 'init', '-q'); git(p, 'config', 'user.email', 't@example.invalid'); git(p, 'config', 'user.name', 't');
    for (const [rel, content] of Object.entries(files)) write(p, rel, content);
    if (manifest !== undefined) write(p, 'vendor/kiorly-platform/moved.json', typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
    git(p, 'add', '-A');
    const r = spawnSync(process.execPath, ['scripts/duplicate-guard.mjs'], { cwd: p, encoding: 'utf8', env: { ...process.env, DUP_GUARD_REPO: m } });
    return { code: r.status, out: `${r.stdout}\n${r.stderr}` };
  };
  const pin = { source: { sha: pinned }, moved: ['moved-old/service.ts'] };
  const other = 'Q'.repeat(200);

  let r = run({ 'lib/main-copy.ts': 'X'.repeat(200), 'lib/other.ts': other }, pin);
  check('a file copied from marketplace main still FAILS', r.code === 1 && r.out.includes('byte-identical to marketplace apps/api/src/main-only/keep.ts'), `code=${r.code}`);

  r = run({ 'lib/moved-copy.ts': 'M'.repeat(200), 'lib/other.ts': other }, pin);
  check('a moved path still equal to the extraction commit still FAILS', r.code === 1 && r.out.includes('byte-identical to marketplace apps/api/src/moved-old/service.ts'), `code=${r.code}`);

  r = run({ 'lib/notmoved-old-copy.ts': 'Z'.repeat(200), 'lib/other.ts': other }, pin);
  check('a non-moved file that only existed at the extraction commit is NOT a duplicate (OK)', r.code === 0 && r.out.includes('duplicate-guard: OK'), `code=${r.code} ${r.out.slice(0, 200)}`);

  r = run({ 'lib/other.ts': other }, undefined);
  check('missing moved.json FAILS (never skips the pinned comparison)', r.code !== 0 && r.out.includes('manifest'), `code=${r.code}`);

  r = run({ 'lib/other.ts': other }, { source: { sha: '0'.repeat(40) }, moved: ['moved-old/service.ts'] });
  check('an unreadable extraction commit FAILS', r.code !== 0 && r.out.includes('extraction commit'), `code=${r.code}`);

  r = run({ 'lib/other.ts': other }, '{not json');
  check('a malformed moved.json FAILS', r.code !== 0 && r.out.includes('unreadable'), `code=${r.code}`);

  r = run({ 'lib/other.ts': other }, { source: { sha: pinned }, moved: [] });
  check('an empty moved[] FAILS', r.code !== 0, `code=${r.code}`);
} finally {
  fs.rmSync(base, { recursive: true, force: true });
}
if (failures) { console.error(`duplicate-guard self-test: FAIL (${failures})`); process.exit(1); }
console.log('duplicate-guard self-test: OK (7 fixtures)');
