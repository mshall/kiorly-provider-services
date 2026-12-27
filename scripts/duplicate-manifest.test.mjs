#!/usr/bin/env node
// Parity + integrity test for the versioned marketplace manifest (AH-D4). The guard in `--manifest` mode must give the SAME result as the live-fetch guard
// (same exit code, same relationship set, same output apart from the "via manifest" note) on every fixture scenario, and must fail closed on a tampered,
// stale or mismatched manifest. Offline (fixtures are local git repos). Optional real-tree parity: DUP_PARITY_LIVE=1 (needs network; compares the two
// modes on this repository against marketplace main pinned to the manifest's recorded sha).
// The ratchet baseline is never read for its numbers here; fixtures carry their own throwaway baseline.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GUARD_SRC = fs.readFileSync(path.join(HERE, 'duplicate-guard.mjs'), 'utf8');
const GEN_SRC = fs.readFileSync(path.join(HERE, 'duplicate-manifest.mjs'), 'utf8');
const LEGACY_WORD = ['kio', 'rex'].join(''); // assembled: this source must not contain the retired brand word
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dup-manifest-test-'));
const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const write = (root, rel, content) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), content); };
let failures = 0;
const check = (name, cond, detail = '') => { if (cond) console.log(`ok   ${name}`); else { failures++; console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`); } };

try {
  // Marketplace fixture: the extraction commit has a moved and a not-moved file; main drops both and adds two fresh files.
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
  write(m, 'apps/api/prisma/migrations/1_x/migration.sql', 'S'.repeat(200));
  write(m, `infra/${LEGACY_WORD}-platform/main.tf`, 'L'.repeat(200)); // a marketplace path still carrying the retired brand word
  git(m, 'add', '-A'); git(m, 'commit', '-q', '-m', 'main after separation');

  const BACKLOG = { schema: 1, migrationTransitionValidated: false, exit: { criteria: ['c'], action: 'retire' }, items: [
    { id: 'AH-C2', match: 'migrations/', owner: 'PROVIDER', justification: 'blocked by AH-C2', agent: 'A', dependency: 'AH-C2', milestone: 'M1' },
    { id: 'GEN', match: '.*', owner: 'SHARED', justification: 'gen', agent: 'B', dependency: 'pkg', milestone: 'M2' }] };
  const canonical = (b) => JSON.stringify(b, null, 1) + '\n';
  const pin = { source: { sha: pinned }, moved: ['moved-old/service.ts'] };
  const MAN = 'scripts/ratchet/marketplace-manifest.json';
  const repo = (files, { baselineFromGuard = false } = {}) => {
    const p = fs.mkdtempSync(path.join(base, 'provider-'));
    write(p, 'scripts/duplicate-guard.mjs', GUARD_SRC); write(p, 'scripts/duplicate-manifest.mjs', GEN_SRC);
    git(p, 'init', '-q'); git(p, 'config', 'user.email', 't@example.invalid'); git(p, 'config', 'user.name', 't');
    for (const [rel, content] of Object.entries(files)) write(p, rel, content);
    write(p, 'vendor/kiorly-platform/moved.json', JSON.stringify(pin));
    write(p, 'scripts/ratchet/remediation-backlog.json', JSON.stringify(BACKLOG, null, 1));
    if (!baselineFromGuard) write(p, 'scripts/ratchet/duplicate-baseline.json', canonical({ schema: 1, ceiling: 0, entries: [] }));
    git(p, 'add', '-A');
    return p;
  };
  const run = (p, script, args = [], env = {}) => { const r = spawnSync(process.execPath, [`scripts/${script}`, ...args], { cwd: p, encoding: 'utf8', env: { ...process.env, DUP_GUARD_REPO: m, ...env } }); return { code: r.status, out: `${r.stdout}\n${r.stderr}` }; };
  const gen = (p, args = []) => { const r = run(p, 'duplicate-manifest.mjs', args); if (r.code !== 0) throw new Error(`generator failed: ${r.out}`); return r; };
  const dumpOf = (p, file) => (fs.existsSync(path.join(p, file)) ? fs.readFileSync(path.join(p, file), 'utf8') : null);
  const norm = (s) => s.replace(/ via manifest main@[0-9a-f]{8}/g, '').replace(/dup-guard-[A-Za-z0-9]+/g, 'T');

  /** runs the guard in both modes on `p` and compares exit code, relationship set and (normalised) output */
  const parity = (name, p, args = []) => {
    gen(p);
    const live = run(p, 'duplicate-guard.mjs', [...args, '--dump-found', 'live.json']);
    const man = run(p, 'duplicate-guard.mjs', [...args, '--manifest', MAN, '--dump-found', 'man.json']);
    check(`${name}: same exit code (${live.code})`, live.code === man.code, `live ${live.code} manifest ${man.code}\n${man.out}`);
    check(`${name}: identical relationship set`, dumpOf(p, 'live.json') === dumpOf(p, 'man.json') && dumpOf(p, 'man.json') !== null);
    check(`${name}: same output apart from the manifest note`, norm(live.out) === norm(man.out), `\nlive: ${live.out}\nmanifest: ${man.out}`);
    return { live, man };
  };

  // 1. clean repo, 2. a new duplicate of main (fails in both), 3. a duplicate of a MOVED extraction path (fails), 4. a duplicate of a NOT-moved old path (passes),
  // 5. a tiny file and a plumbing file (exempt), 6. a baselined duplicate (passes at equal total), 7. a migration copy.
  parity('clean', repo({ 'lib/own.ts': 'Q'.repeat(200) }));
  let r = parity('new duplicate of main', repo({ 'lib/main-copy.ts': 'X'.repeat(200) }));
  check('new duplicate of main fails in both modes', r.live.code !== 0 && r.man.code !== 0 && /NEW duplicate/.test(r.man.out));
  r = parity('duplicate of a moved path', repo({ 'lib/moved-copy.ts': 'M'.repeat(200) }));
  check('duplicate of a moved extraction path fails in both modes', r.live.code !== 0 && r.man.code !== 0);
  r = parity('duplicate of a not-moved old path', repo({ 'lib/old-copy.ts': 'Z'.repeat(200) }));
  check('duplicate of a not-moved old path is not a duplicate in both modes', r.live.code === 0 && r.man.code === 0);
  parity('exempt tiny and plumbing files', repo({ 'lib/tiny.ts': 'X', LICENSE: 'X'.repeat(200) }));
  // a provider file equal to a marketplace file whose path carries the retired word: same verdict and set; the report label is neutral (word never stored)
  const lp = repo({ 'lib/legacy-copy.ts': 'L'.repeat(200) }); gen(lp);
  check('manifest never stores the retired brand word', !new RegExp(LEGACY_WORD, 'i').test(fs.readFileSync(path.join(lp, MAN), 'utf8')));
  const ll = run(lp, 'duplicate-guard.mjs', ['--dump-found', 'live.json']); const lm = run(lp, 'duplicate-guard.mjs', ['--manifest', MAN, '--dump-found', 'man.json']);
  const asSet = (f) => JSON.parse(dumpOf(lp, f)).map((e) => `${e.path}@${e.blob}`).join();
  check('legacy-named marketplace path: same verdict and same relationship set', ll.code === lm.code && ll.code !== 0 && asSet('live.json') === asSet('man.json') && /legacy-brand/.test(dumpOf(lp, 'man.json')), `${ll.out}\n${lm.out}`);
  parity('migration copy', repo({ 'apps/api/prisma/migrations/9_y/migration.sql': 'S'.repeat(200) }));
  const bp = repo({ 'lib/main-copy.ts': 'X'.repeat(200), 'lib/ok.ts': 'Q'.repeat(200) }, { baselineFromGuard: true });
  const init = run(bp, 'duplicate-guard.mjs', ['--init-baseline']);
  check('baseline initialised by the guard itself (live)', init.code === 0, init.out);
  git(bp, 'add', '-A');
  r = parity('baselined duplicate at equal total', bp);
  check('baselined duplicate passes in both modes', r.live.code === 0 && r.man.code === 0, r.man.out);
  // --init-baseline through the manifest yields the same baseline as through the live source
  const ip = repo({ 'lib/main-copy.ts': 'X'.repeat(200) }, { baselineFromGuard: true }); gen(ip);
  const ia = run(ip, 'duplicate-guard.mjs', ['--init-baseline', '--manifest', MAN]);
  const manBaseline = fs.readFileSync(path.join(ip, 'scripts/ratchet/duplicate-baseline.json'), 'utf8');
  fs.rmSync(path.join(ip, 'scripts/ratchet/duplicate-baseline.json'));
  const ib = run(ip, 'duplicate-guard.mjs', ['--init-baseline']);
  check('--init-baseline gives the same baseline bytes in both modes', ia.code === 0 && ib.code === 0 && manBaseline === fs.readFileSync(path.join(ip, 'scripts/ratchet/duplicate-baseline.json'), 'utf8'), `${ia.out}\n${ib.out}`);

  // 8. the manifest source needs no network: unreachable remote, manifest mode still gives the verdict
  const np = repo({ 'lib/main-copy.ts': 'X'.repeat(200) }); gen(np);
  const off = run(np, 'duplicate-guard.mjs', ['--manifest', MAN], { DUP_GUARD_REPO: path.join(base, 'does-not-exist') });
  check('manifest mode needs no marketplace remote (verdict from the manifest alone)', off.code !== 0 && /NEW duplicate/.test(off.out) && !/cannot read|fatal/.test(off.out), off.out);

  // 9. integrity: every failure is closed
  const bad = (name, mutate, expect) => {
    const p = repo({ 'lib/own.ts': 'Q'.repeat(200) }); gen(p);
    const file = path.join(p, MAN); mutate(p, file);
    const x = run(p, 'duplicate-guard.mjs', ['--manifest', MAN]);
    check(`fail closed: ${name}`, x.code !== 0 && expect.test(x.out), x.out);
  };
  bad('missing manifest', (p, f) => fs.rmSync(f), /is missing/);
  bad('unreadable manifest', (p, f) => fs.writeFileSync(f, '{not json'), /unreadable/);
  bad('hand edit (digest mismatch)', (p, f) => { const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.main.files[0][0] = '0'.repeat(40); fs.writeFileSync(f, JSON.stringify(j)); }, /digest/);
  bad('dropped file entry (digest mismatch)', (p, f) => { const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.main.files.pop(); fs.writeFileSync(f, JSON.stringify(j)); }, /digest/);
  bad('wrong schema', (p, f) => { const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.schema = 2; fs.writeFileSync(f, JSON.stringify(j)); }, /invalid/);
  bad('extraction pin moved on (stale manifest)', (p) => write(p, 'vendor/kiorly-platform/moved.json', JSON.stringify({ ...pin, source: { sha: 'a'.repeat(40) } })), /moved\.json pins/);
  bad('moved[] list changed (stale manifest)', (p) => write(p, 'vendor/kiorly-platform/moved.json', JSON.stringify({ ...pin, moved: ['moved-old/service.ts', 'other.ts'] })), /different moved\[\] list/);

  // 10. generator: deterministic, verify reports FRESH then STALE, never writes the baseline or backlog
  const gp = repo({ 'lib/own.ts': 'Q'.repeat(200) }); gen(gp);
  const first = fs.readFileSync(path.join(gp, MAN), 'utf8'); gen(gp);
  check('generator is deterministic (same bytes twice)', first === fs.readFileSync(path.join(gp, MAN), 'utf8'));
  check('verify reports FRESH when marketplace main is unchanged', /FRESH/.test(run(gp, 'duplicate-manifest.mjs', ['--verify']).out));
  write(m, 'apps/api/src/main-only/new-file.ts', 'N'.repeat(200)); git(m, 'add', '-A'); git(m, 'commit', '-q', '-m', 'marketplace moves on');
  const v = run(gp, 'duplicate-manifest.mjs', ['--verify']);
  check('verify reports STALE after marketplace main moved (report-only, exit 0)', /STALE/.test(v.out) && v.code === 0, v.out);
  const ve = run(gp, 'duplicate-manifest.mjs', ['--verify', '--exit-code']);
  check('verify --exit-code exits 3 when STALE (refresh workflow trigger), 0 when FRESH', ve.code === 3 && /STALE/.test(ve.out), ve.out);
  // refresh = regenerate: the new manifest is FRESH and passes the guard in manifest mode (what the refresh PR's gate runs)
  gen(gp);
  const vf = run(gp, 'duplicate-manifest.mjs', ['--verify', '--exit-code']);
  check('after regeneration the manifest is FRESH (exit 0) and the guard passes with it', vf.code === 0 && /FRESH/.test(vf.out) && run(gp, 'duplicate-guard.mjs', ['--manifest', MAN]).code === 0, vf.out);
  check('generator never touches the baseline or the backlog', fs.readFileSync(path.join(gp, 'scripts/ratchet/duplicate-baseline.json'), 'utf8') === canonical({ schema: 1, ceiling: 0, entries: [] }) && JSON.parse(fs.readFileSync(path.join(gp, 'scripts/ratchet/remediation-backlog.json'), 'utf8')).items.length === 2);

  // 11. optional: the real tree, both modes, marketplace pinned to the manifest's recorded sha (network). Requires `node scripts/bootstrap.mjs` first.
  if (process.env.DUP_PARITY_LIVE === '1') {
    const root = path.resolve(HERE, '..');
    const manifest = path.join(root, MAN);
    const sha = JSON.parse(fs.readFileSync(manifest, 'utf8')).main.sha;
    const out = fs.mkdtempSync(path.join(base, 'real-'));
    const g = (args, env = {}) => spawnSync(process.execPath, [path.join(root, 'scripts/duplicate-guard.mjs'), ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, ...env } });
    const live = g(['--dump-found', path.join(out, 'live.json')], { DUP_GUARD_MAIN_REF: sha });
    const man = g(['--manifest', MAN, '--dump-found', path.join(out, 'man.json')]);
    check(`real tree (marketplace ${sha.slice(0, 8)}): same exit code`, live.status === man.status, `${live.stderr}\n${man.stderr}`);
    check('real tree: identical relationship set', fs.readFileSync(path.join(out, 'live.json'), 'utf8') === fs.readFileSync(path.join(out, 'man.json'), 'utf8'));
    check('real tree: same verdict line apart from the manifest note', norm(live.stdout) === norm(man.stdout), `\n${live.stdout}\n${man.stdout}`);
  } else console.log('skip real-tree parity (set DUP_PARITY_LIVE=1 after `node scripts/bootstrap.mjs`)');
} finally { fs.rmSync(base, { recursive: true, force: true }); }

if (failures) { console.error(`duplicate-manifest.test: ${failures} failure(s)`); process.exit(1); }
console.log('duplicate-manifest.test: all checks passed');
