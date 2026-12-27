#!/usr/bin/env node
// Self-test for scripts/duplicate-guard.mjs — negative fixtures for the moved-path-scoped extraction-commit comparison AND the identity-aware ratchet
// (new duplicate with equal total, total above ceiling, baseline raise attempt, removal accepted, corrupt baseline, migrations pinned, base-ref monotonic).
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
  write(m, 'apps/api/src/main-only/keep2.ts', 'Y'.repeat(200));
  git(m, 'add', '-A'); git(m, 'commit', '-q', '-m', 'main after separation');

  const BACKLOG = { schema: 1, migrationTransitionValidated: false, exit: { criteria: ['c'], action: 'retire' }, items: [
    { id: 'AH-C2', match: 'migrations/', owner: 'PROVIDER', justification: 'blocked by AH-C2', agent: 'A', dependency: 'AH-C2', milestone: 'M1' },
    { id: 'GEN', match: '.*', owner: 'SHARED', justification: 'gen', agent: 'B', dependency: 'pkg', milestone: 'M2' }] };
  const canonical = (b) => JSON.stringify(b, null, 1) + '\n';
  const repo = (files, manifest) => {
    const p = fs.mkdtempSync(path.join(base, 'provider-'));
    fs.mkdirSync(path.join(p, 'scripts'));
    fs.writeFileSync(path.join(p, 'scripts/duplicate-guard.mjs'), GUARD_SRC);
    git(p, 'init', '-q'); git(p, 'config', 'user.email', 't@example.invalid'); git(p, 'config', 'user.name', 't');
    for (const [rel, content] of Object.entries(files)) write(p, rel, content);
    if (manifest !== undefined) write(p, 'vendor/kiorly-platform/moved.json', typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
    write(p, 'scripts/ratchet/remediation-backlog.json', JSON.stringify(BACKLOG, null, 1));
    write(p, 'scripts/ratchet/duplicate-baseline.json', canonical({ schema: 1, ceiling: 0, entries: [] }));
    git(p, 'add', '-A');
    return p;
  };
  const exec = (p, args = [], env = {}) => { const r = spawnSync(process.execPath, ['scripts/duplicate-guard.mjs', ...args], { cwd: p, encoding: 'utf8', env: { ...process.env, DUP_GUARD_REPO: m, ...env } }); return { code: r.status, out: `${r.stdout}\n${r.stderr}` }; };
  const pin = { source: { sha: pinned }, moved: ['moved-old/service.ts'] };
  const run = (files, manifest, args = []) => exec(repo(files, manifest), args);
  const BL = (p) => path.join(p, 'scripts/ratchet/duplicate-baseline.json');
  const readBL = (p) => JSON.parse(fs.readFileSync(BL(p), 'utf8'));
  const setBL = (p, b) => { fs.writeFileSync(BL(p), typeof b === 'string' ? b : canonical(b)); git(p, 'add', '-A'); };
  /** a repo whose baseline lists exactly the duplicates present in `files` (made by the guard's own --init-baseline) */
  const baselined = (files) => { const p = repo(files, pin); fs.rmSync(BL(p)); const i = exec(p, ['--init-baseline']); if (i.code !== 0) throw new Error(`init failed: ${i.out}`); git(p, 'add', '-A'); return p; };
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

  // ---- ratchet fixtures -------------------------------------------------------------------------------------------------------------------
  const A = 'X'.repeat(200); const B = 'Y'.repeat(200); // A equals marketplace keep.ts, B equals keep2.ts
  const MIG = 'apps/api/prisma/split/provider/migrations/1_init/migration.sql';

  // existing baseline, nothing new: PASS, count == ceiling
  let p = baselined({ 'lib/a.ts': A, 'lib/other.ts': other });
  r = exec(p);
  check('ratchet: existing duplicate in the baseline passes (count == ceiling)', r.code === 0 && r.out.includes('1 existing duplicates == ceiling 1'), r.out.slice(0, 300));

  // NEW duplicate while the total stays EQUAL: a.ts replaced by b.ts (both duplicates, 1 == ceiling 1) must FAIL on identity
  p = baselined({ 'lib/a.ts': A, 'lib/other.ts': other });
  fs.rmSync(path.join(p, 'lib/a.ts')); write(p, 'lib/b.ts', B); git(p, 'add', '-A');
  r = exec(p);
  check('ratchet: a NEW duplicate FAILS even when the total stays equal to the ceiling', r.code === 1 && r.out.includes('NEW duplicate (not in the baseline): lib/b.ts') && !r.out.includes('exceeds the ceiling'), r.out.slice(0, 400));

  // total above the ceiling
  p = baselined({ 'lib/a.ts': A, 'lib/other.ts': other });
  write(p, 'lib/b.ts', B); git(p, 'add', '-A');
  r = exec(p);
  check('ratchet: total above the ceiling FAILS', r.code === 1 && r.out.includes('total 2 exceeds the ceiling 1') && r.out.includes('NEW duplicate'), r.out.slice(0, 400));

  // baseline raise attempts
  p = baselined({ 'lib/a.ts': A, 'lib/other.ts': other }); write(p, 'lib/b.ts', B); git(p, 'add', '-A');
  const before = fs.readFileSync(BL(p), 'utf8');
  r = exec(p, ['--update-baseline']);
  check('ratchet: --update-baseline REJECTS a run that would add an entry, baseline untouched', r.code === 1 && r.out.includes('can only REMOVE') && fs.readFileSync(BL(p), 'utf8') === before, r.out.slice(0, 300));
  const raised = readBL(p); raised.ceiling = 2; setBL(p, raised);
  r = exec(p);
  check('ratchet: hand-raised ceiling FAILS (invalid baseline)', r.code === 1 && r.out.includes('invalid or corrupt'), r.out.slice(0, 300));
  const hand = readBL(p); hand.ceiling = 2; hand.entries.push({ ...hand.entries[0], path: 'lib/b.ts', blob: git(p, 'hash-object', 'lib/b.ts').trim(), marketplacePath: 'apps/api/src/main-only/keep2.ts' }); setBL(p, hand);
  setBL(p, JSON.stringify(hand));
  r = exec(p);
  check('ratchet: a hand-edited (non-canonical) baseline FAILS', r.code === 1 && r.out.includes('canonical form'), r.out.slice(0, 300));

  // base-ref monotonic: committed baseline, then a hand-added entry + ceiling raise must FAIL against the base
  p = baselined({ 'lib/a.ts': A, 'lib/other.ts': other }); git(p, 'commit', '-q', '-m', 'base');
  write(p, 'lib/b.ts', B);
  const grown = readBL(p); grown.ceiling = 2; grown.entries.push({ ...grown.entries[0], path: 'lib/b.ts', blob: git(p, 'hash-object', 'lib/b.ts').trim(), marketplacePath: 'apps/api/src/main-only/keep2.ts' }); setBL(p, grown);
  r = exec(p, [], { RATCHET_BASE_REF: 'HEAD' });
  check('ratchet: against the base ref the baseline cannot grow nor the ceiling rise', r.code === 1 && r.out.includes('cannot grow') && r.out.includes('can only decrease'), r.out.slice(0, 400));
  r = exec(p, [], { RATCHET_BASE_REF: 'no-such-ref' });
  check('ratchet: an unreadable base ref FAILS closed', r.code === 1 && r.out.includes('cannot be read'), r.out.slice(0, 300));

  // removal accepted
  p = baselined({ 'lib/a.ts': A, 'lib/b.ts': B, 'lib/other.ts': other });
  fs.rmSync(path.join(p, 'lib/a.ts')); git(p, 'add', '-A');
  r = exec(p);
  check('ratchet: a removed duplicate leaves a stale baseline entry that FAILS until the baseline is regenerated', r.code === 1 && r.out.includes('no longer a duplicate') && r.out.includes('--update-baseline'), r.out.slice(0, 300));
  r = exec(p, ['--update-baseline']);
  check('ratchet: --update-baseline accepts the removal and lowers the ceiling 2 -> 1', r.code === 0 && readBL(p).ceiling === 1 && readBL(p).entries.length === 1 && readBL(p).entries[0].path === 'lib/b.ts', r.out.slice(0, 300));
  git(p, 'add', '-A'); r = exec(p);
  check('ratchet: after the update the guard passes with the lower ceiling', r.code === 0 && r.out.includes('== ceiling 1'), r.out.slice(0, 300));

  // corrupt / missing baseline and backlog fail closed
  for (const [name, mut] of [['unparsable', () => '{bad'], ['unknown remediation id', (b) => { b.entries[0].remediation = 'NOPE'; return b; }], ['entries/ceiling mismatch', (b) => { b.ceiling = 0; return b; }], ['missing field', (b) => { delete b.entries[0].owner; return b; }]]) {
    p = baselined({ 'lib/a.ts': A, 'lib/other.ts': other }); const b = readBL(p); const out = mut(b); setBL(p, out);
    r = exec(p);
    check(`ratchet: corrupt baseline (${name}) FAILS closed`, r.code === 1 && r.out.includes('duplicate-guard: FAIL'), r.out.slice(0, 200));
  }
  p = baselined({ 'lib/a.ts': A, 'lib/other.ts': other }); fs.rmSync(BL(p)); r = exec(p);
  check('ratchet: a missing baseline FAILS closed', r.code === 1 && r.out.includes('baseline') && r.out.includes('missing'), r.out.slice(0, 200));
  p = baselined({ 'lib/a.ts': A, 'lib/other.ts': other }); fs.writeFileSync(path.join(p, 'scripts/ratchet/remediation-backlog.json'), '{}'); r = exec(p);
  check('ratchet: an invalid remediation backlog FAILS closed', r.code === 1 && r.out.includes('remediation backlog is invalid'), r.out.slice(0, 200));
  p = baselined({ 'lib/a.ts': A, 'lib/other.ts': other }); r = exec(p, ['--init-baseline']);
  check('ratchet: --init-baseline is refused once a baseline exists', r.code === 1 && r.out.includes('already exists'), r.out.slice(0, 200));

  // migrations are pinned
  p = baselined({ [MIG]: 'M'.repeat(200).replace(/^M{200}$/, 'X'.repeat(200)), 'lib/other.ts': other });
  check('ratchet: migration duplicate is recorded as a baseline entry blocked by AH-C2', readBL(p).entries[0].class === 'migration' && readBL(p).entries[0].remediation === 'AH-C2' && readBL(p).entries[0].justification.includes('AH-C2'), JSON.stringify(readBL(p).entries[0]));
  write(p, MIG, 'X'.repeat(200) + '\n-- edited\n'); git(p, 'add', '-A'); r = exec(p);
  check('ratchet: modifying a baselined migration FAILS (blocked by AH-C2)', r.code === 1 && r.out.includes('blocked by AH-C2'), r.out.slice(0, 300));
  p = baselined({ [MIG]: 'X'.repeat(200), 'lib/other.ts': other }); fs.rmSync(path.join(p, MIG)); git(p, 'add', '-A'); r = exec(p);
  check('ratchet: moving/removing a baselined migration FAILS (blocked by AH-C2)', r.code === 1 && r.out.includes('moved, removed or modified'), r.out.slice(0, 300));
  r = exec(p, ['--update-baseline']);
  check('ratchet: --update-baseline cannot drop a migration entry before AH-C2', r.code === 1 && r.out.includes('before AH-C2'), r.out.slice(0, 300));

  // report
  p = baselined({ 'lib/a.ts': A, 'lib/other.ts': other }); write(p, 'lib/b.ts', B); git(p, 'add', '-A');
  const rep = path.join(p, 'out/report.md'); r = exec(p, ['--report', rep]);
  const md = fs.existsSync(rep) ? fs.readFileSync(rep, 'utf8') : '';
  check('ratchet: the report (written even on failure) has count vs ceiling, existing vs new, owner, agent, dependency, milestone, exit criteria', md.includes('**FAIL**') && md.includes('2** / ceiling **1**') && md.includes('| **NEW** |') && md.includes('| existing |') && md.includes('SHARED') && md.includes('Responsible agent') && md.includes('Target milestone') && md.includes('Exit criteria'), md.slice(0, 300));
} finally {
  fs.rmSync(base, { recursive: true, force: true });
}
if (failures) { console.error(`duplicate-guard self-test: FAIL (${failures})`); process.exit(1); }
console.log('duplicate-guard self-test: OK (all fixtures)');
