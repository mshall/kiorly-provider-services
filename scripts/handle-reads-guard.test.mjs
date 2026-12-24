// R7 handle-reads guard (W288): negative fixtures first. Run: node --test scripts/handle-reads-guard.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scanText, scan, judge, makeBaseline, canonical, BASELINE_REL, CONTRACTS_REL } from './handle-reads-guard.mjs';

const GUARD = path.join(path.dirname(fileURLToPath(import.meta.url)), 'handle-reads-guard.mjs');
const SVC = `import { MARKETPLACE_OWNED_READS, type MarketplaceOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
export class A { constructor(@Inject(MARKETPLACE_OWNED_READS) private readonly marketOwned: MarketplaceOwnedReads) {}
  async f() { return this.marketOwned.review.findMany({ where: {} }); }
}`;
const CONTRACTS = { schema: 1, rule: 'R7', delegates: { review: { owner: 'MARKETPLACE', replacement: 'versioned-api', wave: 'W2' }, growthSlug: { owner: 'MARKETPLACE', replacement: 'event-snapshot', wave: 'W1' } } };

function fixture(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'r7-'));
  fs.mkdirSync(path.join(root, 'scripts/ratchet'), { recursive: true });
  const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
  for (const [rel, text] of Object.entries(files)) put(`apps/api/src/${rel}`, text);
  put(CONTRACTS_REL, JSON.stringify(CONTRACTS));
  return { root, put };
}
const run = (root, env = {}, ...args) => { try { return { code: 0, out: execFileSync('node', [GUARD, '--root', root, ...args], { encoding: 'utf8', env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }) }; } catch (e) { return { code: e.status, out: String(e.stderr) + String(e.stdout) }; } };

test('scanText: table call, token and declaration are read; comments and imports are not', () => {
  const s = scanText(SVC + '\n// this.marketOwned.review.findMany( in a comment\n');
  assert.deepEqual(s.map((x) => `${x.delegate}.${x.op}.${x.kind}`).sort(), ['MARKETPLACE_OWNED_READS.*token*.token', 'review.findMany.read']);
});

test('scanText: access with a transaction argument, writes, and a handle passed on (bare)', () => {
  const t = `class B { constructor(private readonly marketAccess: MarketplaceOwnedAccess) {}
  a(tx) { return this.marketAccess.verticalBooking(tx).update({ where: {}, data: {} }); }
  b() { return helper(this.marketAccess); } }`;
  const s = scanText(t).map((x) => `${x.delegate}.${x.op}.${x.kind}`).sort();
  assert.deepEqual(s, ['*.*bare*.bare', 'verticalBooking.update.write']);
});

test('scanText: a Pick<> typed handle and a factory parameter are handles', () => {
  const t = `class C { constructor(private readonly marketReads: Pick<MarketplaceOwnedReads, 'review'>) {} x() { return this.marketReads.review.findMany({}); } }
  const f = (mr: MarketplaceOwnedReads) => new C(mr);`;
  assert.deepEqual(scanText(t).map((x) => `${x.delegate}.${x.op}`).sort(), ['*.*bare*', 'review.findMany']);
});

test('scan ignores specs, test directories, d.ts and the exempt bridge module', () => {
  const { root } = fixture({ 'a/a.service.ts': SVC, 'a/a.spec.ts': SVC, 'a/a.xspec.ts': SVC, 'test/h.ts': SVC, 'marketplace-bridge/marketplace-bridge.module.ts': SVC });
  const { rows } = scan(root);
  assert.deepEqual([...new Set(rows.map((r) => r.file))], ['apps/api/src/a/a.service.ts']);
});

test('scan fails closed on a missing source tree', () => { assert.throws(() => scan(fs.mkdtempSync(path.join(os.tmpdir(), 'r7-empty-'))), /not found/); });

test('CLI: init, then check passes; a NEW file with a handle fails; more sites in a known file fail', () => {
  const { root, put } = fixture({ 'a/a.service.ts': SVC });
  assert.equal(run(root, {}, '--init-baseline').code, 0);
  assert.equal(run(root).code, 0);
  put('apps/api/src/b/b.service.ts', SVC.replace('class A', 'class B'));
  let r = run(root); assert.equal(r.code, 1); assert.match(r.out, /NEW foreign-table handle site: apps\/api\/src\/b\/b.service.ts/);
  fs.rmSync(path.join(root, 'apps/api/src/b'), { recursive: true });
  put('apps/api/src/a/a.service.ts', SVC.replace('async f()', 'async g() { return this.marketOwned.review.findMany({}); }\n  async f()'));
  r = run(root); assert.equal(r.code, 1); assert.match(r.out, /MORE sites than the baseline/);
});

test('CLI: a new delegate in a known file fails even when the total would stay equal elsewhere', () => {
  const { root, put } = fixture({ 'a/a.service.ts': SVC + '\n' + SVC.replace('class A', 'class A2') });
  assert.equal(run(root, {}, '--init-baseline').code, 0);
  put('apps/api/src/a/a.service.ts', (SVC + '\n' + SVC.replace('class A', 'class A2')).replace('review.findMany', 'growthSlug.findFirst'));
  const r = run(root); assert.equal(r.code, 1); assert.match(r.out, /NEW foreign-table handle site: apps\/api\/src\/a\/a.service.ts growthSlug.findFirst/);
});

test('CLI: a shrink fails until --update-baseline lowers it; update refuses any raise', () => {
  const two = SVC + '\n' + SVC.replace('class A', 'class A2');
  const { root, put } = fixture({ 'a/a.service.ts': two });
  assert.equal(run(root, {}, '--init-baseline').code, 0);
  put('apps/api/src/a/a.service.ts', SVC);
  let r = run(root); assert.equal(r.code, 1); assert.match(r.out, /can shrink/);
  assert.equal(run(root, {}, '--update-baseline').code, 0);
  assert.equal(run(root).code, 0);
  put('apps/api/src/a/a.service.ts', two);
  r = run(root, {}, '--update-baseline'); assert.equal(r.code, 1); assert.match(r.out, /only removes or lowers/);
});

test('CLI: --init-baseline refuses to overwrite; a hand-edited or corrupt baseline fails closed', () => {
  const { root } = fixture({ 'a/a.service.ts': SVC });
  assert.equal(run(root, {}, '--init-baseline').code, 0);
  assert.equal(run(root, {}, '--init-baseline').code, 1);
  const b = JSON.parse(fs.readFileSync(path.join(root, BASELINE_REL), 'utf8'));
  b.ceiling += 5; fs.writeFileSync(path.join(root, BASELINE_REL), JSON.stringify(b));
  assert.equal(run(root).code, 1);
  fs.writeFileSync(path.join(root, BASELINE_REL), '{not json');
  assert.equal(run(root).code, 1);
});

test('judge: every non-wiring baseline delegate needs a contract row', () => {
  const rows = [{ file: 'f.ts', delegate: 'surgicalCase', op: 'findMany', kind: 'read', count: 1 }];
  const r = judge({ rows, baseline: makeBaseline(rows), contracts: CONTRACTS, base: null });
  assert.match(r.errors.join('\n'), /no contract row .* surgicalCase/);
});

test('judge: against the PR base the ceiling, a new row or a higher count cannot rise', () => {
  const lo = [{ file: 'f.ts', delegate: 'review', op: 'findMany', kind: 'read', count: 1 }];
  const hi = [{ file: 'f.ts', delegate: 'review', op: 'findMany', kind: 'read', count: 2 }, { file: 'g.ts', delegate: 'growthSlug', op: 'findFirst', kind: 'read', count: 1 }];
  const r = judge({ rows: hi, baseline: makeBaseline(hi), contracts: CONTRACTS, base: makeBaseline(lo) });
  const text = r.errors.join('\n');
  assert.match(text, /ceiling rose/); assert.match(text, /gained a row/); assert.match(text, /count rose/);
  assert.equal(judge({ rows: lo, baseline: makeBaseline(lo), contracts: CONTRACTS, base: makeBaseline(hi) }).errors.length, 0);
});

test('CLI: RATCHET_BASE_REF compares with the base branch baseline in git', () => {
  const { root, put } = fixture({ 'a/a.service.ts': SVC });
  run(root, {}, '--init-baseline');
  const g = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' });
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't'); g('add', '-A'); g('commit', '-qm', 'base');
  assert.equal(run(root, { RATCHET_BASE_REF: 'main' }).code, 0);
  put('apps/api/src/b/b.service.ts', SVC.replace('class A', 'class B'));
  const b = makeBaseline(scan(root).rows); fs.writeFileSync(path.join(root, BASELINE_REL), canonical(b)); // "raise the baseline" to make the code pass
  const r = run(root, { RATCHET_BASE_REF: 'main' }); assert.equal(r.code, 1); assert.match(r.out, /ceiling rose|gained a row/);
});

test('the committed baseline matches the real tree (no drift)', () => {
  const root = path.join(path.dirname(GUARD), '..');
  if (!fs.existsSync(path.join(root, BASELINE_REL))) return;
  assert.equal(run(root).code, 0);
});
