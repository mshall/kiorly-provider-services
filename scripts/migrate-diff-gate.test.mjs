#!/usr/bin/env node
// Tests for scripts/migrate-diff-gate.mjs (AH-C2 criterion 7, Option B strict). Offline: the gate is fed a saved `prisma migrate diff --script` output (--diff-file), no database.
// The fixture scripts/fixtures/migrate-diff-expected.sql is the real diff measured on a migrated scratch Postgres 18 (15 ledger-only tables, 15 FKs, 3 supplement indexes, 1 supplement column).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { checkOwnership, checkRows, judgeChecks, loadExceptions, obtainDiff, PINNED_LIST_DIGEST } from './migrate-diff-gate.mjs';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(HERE, 'migrate-diff-gate.mjs');
const EXC = path.join(HERE, 'ratchet', 'migrate-diff-exceptions.json');
const MAP = path.join(HERE, 'fixtures', 'migrate-diff-ownership-map.json');
const FIXTURE = fs.readFileSync(path.join(HERE, 'fixtures', 'migrate-diff-expected.sql'), 'utf8');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c7-gate-'));
let n = 0;
const put = (text) => { const f = path.join(tmp, `f${n += 1}`); fs.writeFileSync(f, text); return f; };
const run = ({ diff, exceptions = EXC, today = '2026-12-28', map = MAP, schema }) => {
  const args = [GATE, '--diff-file', diff, '--exceptions', exceptions, '--today', today, '--ownership-map', map, ...(schema ? ['--schema', schema] : [])];
  const r = spawnSync(process.execPath, args, { encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const exc = () => JSON.parse(fs.readFileSync(EXC, 'utf8'));
const withExc = (mut) => { const e = exc(); mut(e); return put(JSON.stringify(e)); };

test('the exact documented diff passes', () => {
  const r = run({ diff: put(FIXTURE) });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /34 documented exceptions/);
});

test('an empty diff fails: every exception is stale and must be removed', () => {
  const r = run({ diff: put('-- This is an empty migration.\n') });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /stale/i);
});

test('an extra table fails', () => {
  const r = run({ diff: put(`${FIXTURE}\n-- DropTable\nDROP TABLE "SomeOtherTable";\n`) });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /SomeOtherTable/);
});

test('an extra CREATE TABLE (a model added without a migration) fails', () => {
  const r = run({ diff: put(`${FIXTURE}\n-- CreateTable\nCREATE TABLE "NewModel" ("id" TEXT NOT NULL);\n`) });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /NewModel/);
});

test('a changed constraint fails (listed constraint name on a different table)', () => {
  const r = run({ diff: put(FIXTURE.replace('ALTER TABLE "LeadEvent" DROP CONSTRAINT "LeadEvent_leadId_fkey"', 'ALTER TABLE "Provider" DROP CONSTRAINT "LeadEvent_leadId_fkey"')) });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /LeadEvent_leadId_fkey/);
});

test('a changed constraint fails (drop and re-add of a modelled table constraint)', () => {
  const r = run({ diff: put(`${FIXTURE}\n-- DropForeignKey\nALTER TABLE "Booking" DROP CONSTRAINT "Booking_providerId_fkey";\n\n-- AddForeignKey\nALTER TABLE "Booking" ADD CONSTRAINT "Booking_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "Provider"("id") ON DELETE CASCADE ON UPDATE CASCADE;\n`) });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /Booking_providerId_fkey/);
});

test('a new unlisted index fails (create and drop)', () => {
  for (const sql of ['CREATE INDEX "Booking_x_idx" ON "Booking"("x");', 'DROP INDEX "Booking_y_idx";']) {
    const r = run({ diff: put(`${FIXTURE}\n-- Index\n${sql}\n`) });
    assert.notEqual(r.code, 0, sql);
    assert.match(r.out, /Booking_[xy]_idx/);
  }
});

test('an unlisted dropped column fails; a listed column on another table fails', () => {
  assert.notEqual(run({ diff: put(`${FIXTURE}\n-- AlterTable\nALTER TABLE "Booking" DROP COLUMN "note";\n`) }).code, 0);
  assert.notEqual(run({ diff: put(FIXTURE.replace('ALTER TABLE "LabSiteOrder" DROP COLUMN "holdsRequest"', 'ALTER TABLE "Booking" DROP COLUMN "holdsRequest"')) }).code, 0);
});

test('a multi-action ALTER TABLE cannot hide a change inside a listed statement', () => {
  const r = run({ diff: put(FIXTURE.replace('ALTER TABLE "LabSiteOrder" DROP COLUMN "holdsRequest"', 'ALTER TABLE "LabSiteOrder" DROP COLUMN "holdsRequest", DROP COLUMN "status"')) });
  assert.notEqual(r.code, 0);
});

test('a duplicated statement fails', () => {
  const r = run({ diff: put(`${FIXTURE}\n-- DropTable\nDROP TABLE "RewardLot";\n`) });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /duplicate/i);
});

test('a stale exception (the diff no longer reports a listed table) fails', () => {
  const r = run({ diff: put(FIXTURE.replace('-- DropTable\nDROP TABLE "RewardLot";\n', '')) });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /stale.*RewardLot|RewardLot.*stale/is);
});

test('an expired list fails even when the diff matches', () => {
  const r = run({ diff: put(FIXTURE), today: '2027-04-01' });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /expired/i);
  assert.equal(run({ diff: put(FIXTURE), today: '2027-03-31' }).code, 0, 'the expiry day itself is still valid');
});

test('a missing, malformed or past expiry fails', () => {
  for (const mut of [(e) => { delete e.expires; }, (e) => { e.expires = '31/03/2027'; }, (e) => { e.expires = '2027-02-30'; }]) {
    assert.notEqual(run({ diff: put(FIXTURE), exceptions: withExc(mut) }).code, 0);
  }
});

test('a missing owner fails', () => {
  assert.notEqual(run({ diff: put(FIXTURE), exceptions: withExc((e) => { e.owner = ''; }) }).code, 0);
});

const entry = (name) => ({ name, zone: 'MARKETPLACE', owner: 'o', reason: 'a reason', removal: 'a removal', expires: '2027-03-31' });

test('count assertion: a list longer than its declared counts fails', () => {
  const ex = withExc((e) => { e.tables.push(entry('SomeOtherTable')); });
  const r = run({ diff: put(`${FIXTURE}\n-- DropTable\nDROP TABLE "SomeOtherTable";\n`), exceptions: ex });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /count/i);
});

test('ceiling: raising the declared count together with the list still fails (the list may only shrink)', () => {
  const ex = withExc((e) => { e.tables.push(entry('SomeOtherTable')); e.expectedCounts.tables = 16; e.expectedCounts.total = 35; });
  const r = run({ diff: put(`${FIXTURE}\n-- DropTable\nDROP TABLE "SomeOtherTable";\n`), exceptions: ex });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /ceiling/i);
});

test('same-size name swap fails: one carried table replaced by another in the list AND in the diff', () => {
  const ex = withExc((e) => { e.tables.find((t) => t.name === 'RewardLot').name = 'SomeOtherTable'; e.foreignKeys.find((f) => f.constraint === 'RewardLedgerEntry_lotId_fkey').companionOf = 'SomeOtherTable'; });
  const r = run({ diff: put(FIXTURE.replace('DROP TABLE "RewardLot"', 'DROP TABLE "SomeOtherTable"')), exceptions: ex });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /pinned digest/i);
});

test('same-size swap of an index name fails the pinned digest too', () => {
  const ex = withExc((e) => { e.indexes[0].name = 'Other_idx'; });
  const r = run({ diff: put(FIXTURE.replace('DROP INDEX "NurseLabRelay_registrationId_idx"', 'DROP INDEX "Other_idx"')), exceptions: ex });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /pinned digest/i);
});

test('wildcards, patterns and odd names are refused', () => {
  for (const bad of ['Growth*', 'Lead%', 'Lead.*', 'a b', '']) {
    const r = run({ diff: put(FIXTURE), exceptions: withExc((e) => { e.tables[0].name = bad; }) });
    assert.notEqual(r.code, 0, bad);
    assert.match(r.out, /name|wildcard|pattern/i);
  }
});

test('duplicate entries are refused', () => {
  assert.notEqual(run({ diff: put(FIXTURE), exceptions: withExc((e) => { e.indexes.push({ ...e.indexes[0] }); e.expectedCounts.indexes = 4; e.expectedCounts.total = 35; }) }).code, 0);
});

test('an unknown key (top level or per entry) in the exception file is refused', () => {
  assert.notEqual(run({ diff: put(FIXTURE), exceptions: withExc((e) => { e.ignore = ['.*']; }) }).code, 0);
  assert.notEqual(run({ diff: put(FIXTURE), exceptions: withExc((e) => { e.tables[0].ignore = true; }) }).code, 0);
});

test('every entry needs owner, reason, removal and expires: a missing or empty field fails (every group, every field)', () => {
  const groups = ['tables', 'foreignKeys', 'indexes', 'columns'];
  for (const g of groups) for (const f of ['owner', 'reason', 'removal', 'expires']) {
    for (const how of ['delete', 'empty']) {
      const ex = withExc((e) => { if (how === 'delete') delete e[g][0][f]; else e[g][0][f] = ''; });
      const r = run({ diff: put(FIXTURE), exceptions: ex });
      assert.notEqual(r.code, 0, `${g}.${f} ${how}`);
      assert.match(r.out, new RegExp(`${f}`), `${g}.${f} ${how}`);
    }
  }
});

test('an expired or later-than-list entry expiry fails', () => {
  assert.notEqual(run({ diff: put(FIXTURE), exceptions: withExc((e) => { e.indexes[1].expires = '2026-12-01'; }) }).code, 0);
  const late = run({ diff: put(FIXTURE), exceptions: withExc((e) => { e.columns[0].expires = '2028-01-01'; }) });
  assert.notEqual(late.code, 0);
  assert.match(late.out, /later than/);
});

test('a foreign key must name a listed table as companionOf', () => {
  assert.notEqual(run({ diff: put(FIXTURE), exceptions: withExc((e) => { e.foreignKeys[0].companionOf = 'NotListed'; }) }).code, 0);
});

test('a missing diff file fails closed; empty output is not an empty-migration marker', () => {
  assert.notEqual(run({ diff: path.join(tmp, 'does-not-exist') }).code, 0);
  assert.notEqual(run({ diff: put('') }).code, 0);
});

test('ownership: a carried table that becomes modelled in schema.prisma fails (red first)', () => {
  const schema = put('model Foo {\n  id String @id\n}\nmodel LeadEvent {\n  id String @id\n}\n');
  const r = run({ diff: put(FIXTURE), schema });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /LeadEvent is now modelled/);
  assert.equal(run({ diff: put(FIXTURE), schema: put('model Foo {\n  id String @id\n}\n') }).code, 0);
});

test('ownership: a carried table owned by PROVIDER or ALL in the pinned map fails (red first)', () => {
  for (const owner of ['PROVIDER', 'ALL']) {
    const m = JSON.parse(fs.readFileSync(MAP, 'utf8')); m.RewardLot = owner;
    const r = run({ diff: put(FIXTURE), map: put(JSON.stringify(m)) });
    assert.notEqual(r.code, 0, owner);
    assert.match(r.out, new RegExp(`RewardLot is owned by ${owner}`));
  }
});

test('ownership: a map that disagrees with the entry zone, or lacks the table, fails', () => {
  const m = JSON.parse(fs.readFileSync(MAP, 'utf8')); m.CmsPublishRun = 'MARKETPLACE'; delete m.PartnershipCode;
  const r = run({ diff: put(FIXTURE), map: put(JSON.stringify(m)) });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /CmsPublishRun: ownership map says/);
  assert.match(r.out, /PartnershipCode: ownership map says/);
});

test('ownership: a missing map fails closed', () => {
  assert.notEqual(run({ diff: put(FIXTURE), map: path.join(tmp, 'no-map.json') }).code, 0);
});

test('row check: any row in a carried table fails; zero passes; a failing query fails closed (red first)', async () => {
  const tables = exc().tables;
  assert.deepEqual(await checkRows(tables, async () => [{ n: 0 }]), []);
  const one = await checkRows(tables, async (sql) => [{ n: sql.includes('"LeadEvent"') ? 3 : 0 }]);
  assert.equal(one.length, 1);
  assert.match(one[0], /LeadEvent holds 3 row/);
  const boom = await checkRows(tables, async () => { throw new Error('relation does not exist'); });
  assert.equal(boom.length, tables.length);
  assert.match(boom[0], /row count failed/);
  assert.match((await checkRows(tables, async () => []))[0], /could not be read/);
});

test('checkOwnership unit: clean on the committed list and the fixture map', () => {
  assert.deepEqual(checkOwnership(exc().tables, JSON.parse(fs.readFileSync(MAP, 'utf8')), 'model Foo {\n}\n'), []);
});

test('prisma7 failure branches fail closed (stubbed spawn)', () => {
  const env = { DATABASE_URL: 'postgresql://x' };
  assert.throws(() => obtainDiff({ env: {}, spawn: () => ({ status: 0, stdout: 'x' }) }), /DATABASE_URL/);
  assert.throws(() => obtainDiff({ env, spawn: () => ({ status: 1, stdout: '', stderr: 'boom' }) }), /failed \(exit 1\)/);
  assert.throws(() => obtainDiff({ env, spawn: () => ({ status: null, error: new Error('ENOENT') }) }), /could not run/);
  assert.equal(obtainDiff({ env, spawn: () => ({ status: 0, stdout: 'diff' }) }), 'diff');
});

test('the committed exception file satisfies its own counts, digest and expiry', () => {
  const e = exc();
  const r = loadExceptions(JSON.stringify(e), '2026-12-28');
  assert.deepEqual(r.errors, []);
  assert.equal(r.total, 34);
  assert.match(PINNED_LIST_DIGEST, /^[0-9a-f]{64}$/);
  assert.equal(e.expires, '2027-03-31');
});

test('wiring: the gate step is in the required job build-and-boot-smoke after migrate deploy, and these tests run in no-copies', () => {
  const ci = fs.readFileSync(path.join(HERE, '..', '.github', 'workflows', 'ci.yml'), 'utf8');
  const job = (name) => { const m = new RegExp(`\\n  ${name}:\\n([\\s\\S]*?)(?=\\n  [a-z][a-z0-9-]*:\\n|$)`).exec(ci); assert.ok(m, `job ${name}`); return m[1]; };
  const smoke = job('build-and-boot-smoke');
  const iDeploy = smoke.indexOf('npx prisma7 migrate deploy');
  const iGate = smoke.indexOf('run: node scripts/migrate-diff-gate.mjs');
  assert.ok(iDeploy > -1 && iGate > iDeploy, 'gate step after migrate deploy');
  assert.ok(!/continue-on-error|\|\| true/.test(smoke), 'no soft-fail in the job');
  assert.match(job('no-copies'), /node --test scripts\/migrate-diff-gate\.test\.mjs/);
  const req = /ci-required:[\s\S]*?needs: \[([^\]]*)\]/.exec(ci);
  assert.ok(req && req[1].includes('build-and-boot-smoke') && req[1].includes('no-copies'), 'both jobs are in ci-required needs');
});

// CHECK constraint comparison (closes the `migrate diff` blind spot). Offline: the fixture itself is the "clean" actual set; each test mutates a copy.
const CHK_FIXTURE_PATH = path.join(HERE, 'fixtures', 'migrate-check-constraints-expected.json');
const CHK_RAW = fs.readFileSync(CHK_FIXTURE_PATH, 'utf8');
const cleanChecks = () => JSON.parse(CHK_RAW).constraints.map(({ table, name, definition, validated }) => ({ table, name, definition, validated }));
const withChecks = (mut) => { const rows = cleanChecks(); mut(rows); return put(JSON.stringify(rows)); };
const runChecks = (rowsFile) => {
  const r = spawnSync(process.execPath, [GATE, '--diff-file', put(FIXTURE), '--exceptions', EXC, '--today', '2026-12-28', '--ownership-map', MAP, '--checks-file', rowsFile], { encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};

test('CHECK fixture: 116 entries, count asserted, every entry validated after the approver-check migration', () => {
  const fx = JSON.parse(CHK_RAW);
  assert.equal(fx.count, 116);
  assert.equal(fx.constraints.length, 116);
  assert.deepEqual(fx.constraints.filter((c) => !c.validated).map((c) => `${c.table}.${c.name}`), []);
  const g = fx.constraints.find((c) => c.table === 'GrowthConfigVersion' && c.name === 'GrowthConfigVersion_approver_required_check');
  assert.ok(g, 'the approver check entry is present');
  assert.equal(g.validated, true);
  assert.ok(!/NOT VALID\s*$/.test(g.definition), 'the validated definition has no NOT VALID suffix');
  assert.deepEqual(judgeChecks(cleanChecks(), CHK_RAW), []);
});

test('clean CHECK rows plus the documented diff pass the gate', () => {
  const r = runChecks(withChecks(() => {}));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /CHECK constraints equal the golden fixture/);
});

test('a renamed CHECK fails (one unlisted, one missing)', () => {
  const r = runChecks(withChecks((rows) => { rows[0].name = `${rows[0].name}_renamed`; }));
  assert.notEqual(r.code, 0);
  assert.match(r.out, /unlisted CHECK constraint/);
  assert.match(r.out, /missing CHECK constraint/);
});

test('a CHECK with a drifted definition fails', () => {
  const r = runChecks(withChecks((rows) => { const g = rows.find((x) => x.name === 'CommissionClaim_amount_nonneg'); g.definition = g.definition.replace('>= 0', '>= 1'); }));
  assert.notEqual(r.code, 0);
  assert.match(r.out, /CHECK definition drift/);
});

test('a CHECK whose validated flag or definition differs fails (a validated check reported NOT VALID, or a NOT VALID definition)', () => {
  const r1 = runChecks(withChecks((rows) => { rows.find((x) => x.name === 'CommissionOrgRateLink_product_chk').validated = false; }));
  assert.notEqual(r1.code, 0);
  assert.match(r1.out, /validated flag drift/);
  const r2 = runChecks(withChecks((rows) => { const g = rows.find((x) => x.name === 'GrowthConfigVersion_approver_required_check'); g.validated = false; }));
  assert.notEqual(r2.code, 0);
  assert.match(r2.out, /validated flag drift on GrowthConfigVersion\.GrowthConfigVersion_approver_required_check/);
  const r3 = runChecks(withChecks((rows) => { const g = rows.find((x) => x.name === 'GrowthConfigVersion_approver_required_check'); g.definition += ' NOT VALID'; }));
  assert.notEqual(r3.code, 0);
  assert.match(r3.out, /CHECK definition drift on GrowthConfigVersion\.GrowthConfigVersion_approver_required_check/);
});

test('an extra CHECK and a dropped CHECK both fail', () => {
  const extra = runChecks(withChecks((rows) => { rows.push({ table: 'Drill', name: 'Drill_chk', definition: 'CHECK ((x > 0))', validated: true }); }));
  assert.notEqual(extra.code, 0);
  assert.match(extra.out, /unlisted CHECK constraint: Drill\.Drill_chk/);
  const dropped = runChecks(withChecks((rows) => { rows.pop(); }));
  assert.notEqual(dropped.code, 0);
  assert.match(dropped.out, /missing CHECK constraint/);
});

test('whitespace-only differences in a definition do not fail, an unreadable rows file does', () => {
  assert.deepEqual(judgeChecks(cleanChecks().map((r) => ({ ...r, definition: r.definition.replace(/ /g, '  ') })), CHK_RAW), []);
  assert.notEqual(runChecks(put('not json')).code, 0);
  assert.ok(judgeChecks(null, CHK_RAW).length > 0);
  assert.ok(judgeChecks([], CHK_RAW).length > 0, 'an empty database CHECK set is not silently accepted');
});

test('a tampered CHECK fixture (count mismatch or duplicate) fails closed', () => {
  const fx = JSON.parse(CHK_RAW); fx.count = 105;
  assert.ok(judgeChecks(cleanChecks(), JSON.stringify(fx)).some((e) => /count assertion/.test(e)));
  const fx2 = JSON.parse(CHK_RAW); fx2.constraints.push(fx2.constraints[0]); fx2.count = 107;
  assert.ok(judgeChecks(cleanChecks(), JSON.stringify(fx2)).some((e) => /duplicate/.test(e)));
});
