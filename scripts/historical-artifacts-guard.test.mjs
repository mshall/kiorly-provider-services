#!/usr/bin/env node
// Self-test and MUTATION PROOFS for scripts/historical-artifacts-guard.mjs (G02 Option B, W344). Offline, no database, no network.
// A synthetic fixture repository mirrors the real layout (synthetic bytes). Every mutation below must turn a passing guard red; the unmutated fixture and the real tree must pass.
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GUARD = path.join(HERE, 'historical-artifacts-guard.mjs');
const REAL_ROOT = path.resolve(HERE, '..');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hist-guard-test-'));
const sh = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
let failures = 0;
const check = (name, cond, detail = '') => { if (cond) console.log(`ok   ${name}`); else { failures += 1; console.log(`FAIL ${name}${detail ? ` - ${detail}` : ''}`); } };

const A = [
  { id: 'H1', path: 'apps/api/prisma/migrations/00000000000002_owner_access_intent/migration.sql', body: '-- owner access intent\nCREATE TABLE "OwnerAccessIntent" ("id" TEXT);\n', exec: true },
  { id: 'H2', path: 'apps/api/prisma/split/provider/migrations/20261219142208_data_split_inbox_replica/migration.sql', body: '-- replica\nCREATE TABLE "InboxEvent" ("id" TEXT);\n', exec: false },
  { id: 'H3', path: 'apps/api/prisma/split/provider/migrations/20261219225803_provider_site_models/migration.sql', body: '-- replica\nCREATE TABLE "InboxEvent" ("id" TEXT);\n', exec: false },
  { id: 'H4', path: 'apps/api/prisma/split/provider/migrations/migration_lock.toml', body: '# lock\nprovider = "postgresql"\n', exec: false },
];
const OTHER_SPLIT = [
  { path: 'apps/api/prisma/split/provider/migrations/20261219233851_provider_site_dental_models/migration.sql', body: 'CREATE TABLE "Dental" ("id" TEXT);\n' },
  { path: 'apps/api/prisma/split/provider.state.json', body: '{"schemaFingerprint":"x"}\n' },
];
const write = (root, rel, content) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), content); };
const wr = (p, rel) => JSON.parse(fs.readFileSync(path.join(p, rel), 'utf8'));
const RECORD = 'scripts/ratchet/historical-migration-artifacts.json', BASELINE = 'scripts/ratchet/duplicate-baseline.json', BACKLOG = 'scripts/ratchet/remediation-backlog.json';

function makeRepo() {
  const p = fs.mkdtempSync(path.join(base, 'repo-'));
  sh(p, 'init', '-q', '-b', 'main'); sh(p, 'config', 'user.email', 't@example.invalid'); sh(p, 'config', 'user.name', 't');
  for (const a of A) write(p, a.path, a.body);
  for (const o of OTHER_SPLIT) write(p, o.path, o.body);
  write(p, 'apps/api/prisma/migrations/00000000000000_baseline/migration.sql', 'CREATE TABLE "X" ("id" TEXT);\n');
  const blob = (rel) => sh(p, 'hash-object', rel);
  const record = {
    schema: 1,
    decision: { id: 'G02-OPTION-B', optionCNotApproved: true, migrationTransitionValidated: false },
    artifacts: A.map((a) => ({ id: a.id, path: a.path, kind: 'migration-sql', sha256: sha(a.body), gitBlob: blob(a.path), originalOwner: 'MARKETPLACE', historicalPurpose: 'history',
      original: { path: 'x/y.sql', sha256: sha(a.body), introducedCommit: 'a'.repeat(40) }, currentExecution: { prismaMigrateDeploy: a.exec, behaviour: a.exec ? 'executed' : 'not executed' } })),
    frozenTrees: [{ root: 'apps/api/prisma/split', files: [...A.filter((a) => a.path.includes('/split/')), ...OTHER_SPLIT].map((f) => ({ path: f.path, sha256: sha(f.body) })).sort((x, y) => x.path.localeCompare(y.path)) }],
  };
  write(p, RECORD, JSON.stringify(record, null, 1) + '\n');
  write(p, BASELINE, JSON.stringify({ schema: 1, ceiling: 4, entries: A.map((a) => ({ path: a.path, blob: blob(a.path), class: 'migration', remediation: 'AH-C2' })) }, null, 1) + '\n');
  write(p, BACKLOG, JSON.stringify({ schema: 1, migrationTransitionValidated: false, items: [] }, null, 1) + '\n');
  sh(p, 'add', '-A'); sh(p, 'commit', '-q', '-m', 'base');
  return p;
}
const run = (p, env = {}) => { const r = spawnSync(process.execPath, [GUARD], { encoding: 'utf8', env: { ...process.env, HISTORICAL_GUARD_ROOT: p, RATCHET_BASE_REF: '', ...env } }); return { code: r.status, out: `${r.stdout}${r.stderr}` }; };
const mutate = (name, fn, want, { commit = true, env } = {}) => {
  const p = makeRepo(); fn(p); if (commit) { sh(p, 'add', '-A'); sh(p, 'commit', '-q', '--allow-empty', '-m', 'mutation'); }
  const r = run(p, env); check(`MUTATION ${name} fails`, r.code === 1 && (want ? r.out.includes(want) : true), `code ${r.code}${want && !r.out.includes(want) ? ` (missing "${want}")` : ''}`);
  return p;
};

try {
  let p = makeRepo(); let r = run(p);
  check('unmutated fixture passes', r.code === 0 && r.out.includes('PASS'), r.out.slice(0, 300));
  check('report lists all four artifacts', ['H1', 'H2', 'H3', 'H4'].every((id) => r.out.includes(`| ${id} |`)));
  fs.writeFileSync(path.join(p, 'x'), ''); // untracked outside the closed tree is not this guard's business
  check('untracked file outside the closed tree passes', run(p).code === 0);
  write(p, 'apps/api/prisma/migrations/00000000000009_new_provider_table/migration.sql', 'CREATE TABLE "New" ("id" TEXT);\n');
  check('a NEW additive Provider migration under apps/api/prisma/migrations is not blocked by this guard (the no-copies ratchet judges byte copies)', run(p).code === 0);

  // every artifact: edit by one byte, same-length substitution, deletion, move, symlink replacement, replacement by other content, untracking
  for (const a of A) {
    mutate(`${a.id} appended byte`, (q) => fs.appendFileSync(path.join(q, a.path), '\n'), 'ARTIFACT MODIFIED');
    mutate(`${a.id} same-length substitution`, (q) => { const f = path.join(q, a.path); const s = fs.readFileSync(f, 'utf8'); fs.writeFileSync(f, s.replace(/[A-Za-z]/, (c) => (c === 'z' ? 'y' : 'z'))); }, 'ARTIFACT MODIFIED');
    mutate(`${a.id} replaced with other content`, (q) => fs.writeFileSync(path.join(q, a.path), 'SELECT 1;\n'), 'ARTIFACT MODIFIED');
    mutate(`${a.id} emptied`, (q) => fs.writeFileSync(path.join(q, a.path), ''), 'ARTIFACT MODIFIED');
    mutate(`${a.id} removed`, (q) => fs.rmSync(path.join(q, a.path)), 'REMOVED');
    mutate(`${a.id} moved`, (q) => { fs.mkdirSync(path.join(q, 'elsewhere'), { recursive: true }); fs.renameSync(path.join(q, a.path), path.join(q, 'elsewhere/moved')); }, 'REMOVED');
    mutate(`${a.id} replaced by a symlink to identical bytes`, (q) => { fs.writeFileSync(path.join(q, 'elsewhere.txt'), a.body); fs.rmSync(path.join(q, a.path)); fs.symlinkSync(path.join(q, 'elsewhere.txt'), path.join(q, a.path)); }, 'non-regular');
    mutate(`${a.id} removed from the git index but left on disk`, (q) => sh(q, 'rm', '-q', '--cached', a.path), 'NOT TRACKED', { commit: false });
  }
  // closed split tree
  mutate('new migration file under the split tree', (q) => write(q, 'apps/api/prisma/split/provider/migrations/20270101000000_new/migration.sql', 'CREATE TABLE "N" ("id" TEXT);\n'), 'NEW FILE');
  mutate('new UNTRACKED migration under the split tree', (q) => write(q, 'apps/api/prisma/split/provider/migrations/20270101000000_new/migration.sql', 'x'), 'NEW FILE', { commit: false });
  mutate('new file in another split directory', (q) => write(q, 'apps/api/prisma/split/platform/migrations/20270101000000_n/migration.sql', 'x'), 'NEW FILE');
  mutate('byte copy of a Marketplace migration added to the split tree', (q) => write(q, 'apps/api/prisma/split/provider/migrations/20261220185703_owner_access_intent_outbox/migration.sql', A[0].body), 'NEW FILE');
  mutate('non-artifact frozen migration edited', (q) => fs.appendFileSync(path.join(q, OTHER_SPLIT[0].path), '-- x\n'), 'FROZEN FILE MODIFIED');
  mutate('non-artifact frozen migration removed', (q) => fs.rmSync(path.join(q, OTHER_SPLIT[0].path)), 'FROZEN FILE REMOVED');
  mutate('split state file edited', (q) => fs.writeFileSync(path.join(q, OTHER_SPLIT[1].path), '{}\n'), 'FROZEN FILE MODIFIED');

  // record shape (the allowlist must be exact)
  const editRecord = (q, f) => { const rec = wr(q, RECORD); f(rec); fs.writeFileSync(path.join(q, RECORD), JSON.stringify(rec, null, 1) + '\n'); };
  mutate('record loses an artifact', (q) => editRecord(q, (x) => x.artifacts.pop()), 'exactly 4');
  mutate('record gains a fifth artifact', (q) => editRecord(q, (x) => x.artifacts.push({ ...x.artifacts[0], id: 'H5', path: 'apps/api/prisma/migrations/00000000000000_baseline/migration.sql' })), 'exactly 4');
  for (const g of ['apps/api/prisma/split/**', 'apps/api/prisma/split/provider/migrations/*/migration.sql', 'apps/api/prisma/split/provider/migrations/{a,b}', '/etc/passwd', '../x', 'apps/api/prisma/split/provider/migrations/?']) {
    mutate(`record path "${g}" (wildcard/absolute/parent) refused`, (q) => editRecord(q, (x) => { x.artifacts[3].path = g; }), 'exact relative path');
  }
  mutate('record duplicate path', (q) => editRecord(q, (x) => { x.artifacts[3].path = x.artifacts[2].path; }), 'duplicate artifact path');
  mutate('record sha256 invalid', (q) => editRecord(q, (x) => { x.artifacts[0].sha256 = 'abc'; }), 'valid sha256');
  mutate('record says migrationTransitionValidated true', (q) => editRecord(q, (x) => { x.decision.migrationTransitionValidated = true; }), 'migrationTransitionValidated must be false');
  mutate('record Option C marked approved', (q) => editRecord(q, (x) => { x.decision.optionCNotApproved = false; }), 'optionCNotApproved');
  mutate('record deleted', (q) => fs.rmSync(path.join(q, RECORD)), 'missing or unreadable');
  mutate('record corrupt', (q) => fs.writeFileSync(path.join(q, RECORD), '{'), 'missing or unreadable');
  mutate('record without originalOwner', (q) => editRecord(q, (x) => { delete x.artifacts[1].originalOwner; }), 'originalOwner');
  mutate('record without currentExecution', (q) => editRecord(q, (x) => { delete x.artifacts[1].currentExecution; }), 'currentExecution');

  // coupling with the no-copies ratchet and the backlog flag
  const editJson = (q, rel, f) => { const j = wr(q, rel); f(j); fs.writeFileSync(path.join(q, rel), JSON.stringify(j, null, 1) + '\n'); };
  mutate('backlog migrationTransitionValidated set to true by hand', (q) => editJson(q, BACKLOG, (j) => { j.migrationTransitionValidated = true; }), 'must stay false');
  mutate('backlog flag missing', (q) => editJson(q, BACKLOG, (j) => { delete j.migrationTransitionValidated; }), 'must stay false');
  mutate('baseline gains a fifth migration entry', (q) => editJson(q, BASELINE, (j) => { j.entries.push({ path: 'apps/api/prisma/migrations/00000000000000_baseline/migration.sql', blob: 'b'.repeat(40), class: 'migration' }); j.ceiling = 5; }), 'not an approved historical artifact');
  mutate('baseline drops an artifact entry', (q) => editJson(q, BASELINE, (j) => { j.entries.pop(); j.ceiling = 3; }), 'no longer a migration entry');
  mutate('baseline blob differs', (q) => editJson(q, BASELINE, (j) => { j.entries[0].blob = 'c'.repeat(40); }), 'blob of');
  mutate('baseline unreadable', (q) => fs.writeFileSync(path.join(q, BASELINE), '['), 'unreadable');

  // base comparison: a consistent edit of file AND record (the only way past the per-file checks) is caught against the PR base
  p = makeRepo(); const baseSha = sh(p, 'rev-parse', 'HEAD');
  const newBody = A[0].body + '-- tampered\n';
  fs.writeFileSync(path.join(p, A[0].path), newBody);
  editRecord(p, (x) => { x.artifacts[0].sha256 = sha(newBody); x.artifacts[0].gitBlob = sh(p, 'hash-object', A[0].path); });
  editJson(p, BASELINE, (j) => { j.entries[0].blob = sh(p, 'hash-object', A[0].path); });
  sh(p, 'add', '-A'); sh(p, 'commit', '-q', '-m', 'consistent tamper');
  check('the consistent tamper (file + record + baseline) passes WITHOUT a base ref (why the base comparison exists)', run(p).code === 0);
  r = run(p, { RATCHET_BASE_REF: baseSha });
  check('MUTATION consistent tamper of file+record+baseline fails against the PR base', r.code === 1 && r.out.includes('"artifacts" differs'), r.out.slice(0, 300));
  const next = makeRepo(); const b2 = sh(next, 'rev-parse', 'HEAD');
  editRecord(next, (x) => { x.frozenTrees[0].files.pop(); }); sh(next, 'add', '-A'); sh(next, 'commit', '-q', '-m', 'shrink');
  r = run(next, { RATCHET_BASE_REF: b2 });
  check('MUTATION frozen tree list edited in a PR fails against the base', r.code === 1 && r.out.includes('"frozenTrees" differs'), r.out.slice(0, 300));
  const dec = makeRepo(); const b3 = sh(dec, 'rev-parse', 'HEAD'); editRecord(dec, (x) => { x.decision.summary = 'changed'; }); sh(dec, 'add', '-A'); sh(dec, 'commit', '-q', '-m', 'dec');
  check('MUTATION decision edited in a PR fails against the base', run(dec, { RATCHET_BASE_REF: b3 }).code === 1);
  const same = makeRepo(); const b4 = sh(same, 'rev-parse', 'HEAD'); write(same, 'docs/x.md', 'x'); sh(same, 'add', '-A'); sh(same, 'commit', '-q', '-m', 'unrelated');
  check('an unrelated PR passes against the base', run(same, { RATCHET_BASE_REF: b4 }).code === 0);
  check('a bogus base ref fails closed', run(same, { RATCHET_BASE_REF: 'refs/heads/does-not-exist' }).code === 0 ? false : true);
  const intro = makeRepo(); const first = sh(intro, 'rev-list', '--max-parents=0', 'HEAD');
  sh(intro, 'checkout', '-q', '-b', 'pre', first); sh(intro, 'rm', '-q', '-r', 'scripts'); sh(intro, 'commit', '-q', '-m', 'without record'); const noRec = sh(intro, 'rev-parse', 'HEAD'); sh(intro, 'checkout', '-q', 'main');
  r = run(intro, { RATCHET_BASE_REF: noRec });
  check('the introducing change (no record at the base) passes the base comparison with a note', r.code === 0 && r.out.includes('introduces it'), r.out.slice(0, 200));

  // the real tree
  r = spawnSync(process.execPath, [GUARD], { encoding: 'utf8', env: { ...process.env, HISTORICAL_GUARD_ROOT: '', RATCHET_BASE_REF: '' }, cwd: REAL_ROOT });
  check('the real repository tree passes', r.status === 0, `${r.stdout}${r.stderr}`.slice(0, 400));
  const realRec = JSON.parse(fs.readFileSync(path.join(REAL_ROOT, RECORD), 'utf8'));
  check('the real record has exactly the four approved artifacts, no wildcard, Option B, flag false',
    realRec.artifacts.length === 4 && realRec.artifacts.every((a) => !/[*?[\]{}]/.test(a.path) && /^[0-9a-f]{64}$/.test(a.sha256)) && realRec.decision.migrationTransitionValidated === false && realRec.decision.id === 'G02-OPTION-B');
  check('the real record names the four expected files', JSON.stringify(realRec.artifacts.map((a) => a.path)) === JSON.stringify(A.map((a) => a.path)));
  // real artifacts: recorded sha == file; Prisma checksum of the applied one == sha256 of the SQL
  for (const a of realRec.artifacts.filter((x) => x.kind === 'migration-sql')) check(`${a.id} prismaChecksum equals the file sha256 (Prisma stores the SHA-256 of migration.sql)`, a.prismaChecksum === a.sha256);
  // wiring: the CI job runs the guard against the PR base and this test
  const ci = fs.readFileSync(path.join(REAL_ROOT, '.github/workflows/ci.yml'), 'utf8');
  const job = ci.slice(ci.indexOf('  no-copies:'), ci.indexOf('\n  typecheck:'));
  check('CI no-copies job runs the guard', /node scripts\/historical-artifacts-guard\.mjs/.test(job));
  check('CI no-copies job gives the guard the PR base ref', /historical-artifacts-guard\.mjs/.test(job) && /RATCHET_BASE_REF/.test(job.slice(job.lastIndexOf('env:', job.indexOf('historical-artifacts-guard.mjs')))));
  check('CI no-copies job runs this self-test', /node scripts\/historical-artifacts-guard\.test\.mjs/.test(job));
  check('the guard step has no continue-on-error', !/historical-artifacts-guard[\s\S]{0,300}continue-on-error/.test(job));
} finally { fs.rmSync(base, { recursive: true, force: true }); }
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
