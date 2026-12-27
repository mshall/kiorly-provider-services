#!/usr/bin/env node
// Tests for scripts/migrate-diff-gate.mjs (AH-C2 criterion 7, Option B strict). Offline: the gate is fed a saved `prisma migrate diff --script` output (--diff-file), no database.
// The fixture scripts/fixtures/migrate-diff-expected.sql is the real diff measured on a migrated scratch Postgres 18 (15 ledger-only tables, 15 FKs, 3 supplement indexes, 1 supplement column).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(HERE, 'migrate-diff-gate.mjs');
const EXC = path.join(HERE, 'ratchet', 'migrate-diff-exceptions.json');
const FIXTURE = fs.readFileSync(path.join(HERE, 'fixtures', 'migrate-diff-expected.sql'), 'utf8');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c7-gate-'));
let n = 0;
const put = (text) => { const f = path.join(tmp, `f${n += 1}`); fs.writeFileSync(f, text); return f; };
const run = ({ diff, exceptions = EXC, today = '2026-12-28' }) => {
  const args = [GATE, '--diff-file', diff, '--exceptions', exceptions, '--today', today];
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

test('count assertion: a list longer than its declared counts fails', () => {
  const ex = withExc((e) => { e.tables.push('SomeOtherTable'); });
  const r = run({ diff: put(`${FIXTURE}\n-- DropTable\nDROP TABLE "SomeOtherTable";\n`), exceptions: ex });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /count/i);
});

test('ceiling: raising the declared count together with the list still fails (the list may only shrink)', () => {
  const ex = withExc((e) => { e.tables.push('SomeOtherTable'); e.expectedCounts.tables = 16; e.expectedCounts.total = 35; });
  const r = run({ diff: put(`${FIXTURE}\n-- DropTable\nDROP TABLE "SomeOtherTable";\n`), exceptions: ex });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /ceiling/i);
});

test('wildcards, patterns and odd names are refused', () => {
  for (const bad of ['Growth*', 'Lead%', 'Lead.*', 'a b', '']) {
    const r = run({ diff: put(FIXTURE), exceptions: withExc((e) => { e.tables[0] = bad; }) });
    assert.notEqual(r.code, 0, bad);
    assert.match(r.out, /name|wildcard|pattern/i);
  }
});

test('duplicate names in the list are refused', () => {
  assert.notEqual(run({ diff: put(FIXTURE), exceptions: withExc((e) => { e.indexes.push(e.indexes[0]); e.expectedCounts.indexes = 4; e.expectedCounts.total = 35; }) }).code, 0);
});

test('an unknown key in the exception file is refused', () => {
  assert.notEqual(run({ diff: put(FIXTURE), exceptions: withExc((e) => { e.ignore = ['.*']; }) }).code, 0);
});

test('a missing diff file or a failing prisma run fails closed', () => {
  assert.notEqual(run({ diff: path.join(tmp, 'does-not-exist') }).code, 0);
  assert.notEqual(run({ diff: put('') }).code, 0, 'empty output is not an empty-migration marker');
});

test('the committed exception file satisfies its own counts', () => {
  const e = exc();
  assert.equal(e.tables.length, e.expectedCounts.tables);
  assert.equal(e.foreignKeys.length, e.expectedCounts.foreignKeys);
  assert.equal(e.indexes.length, e.expectedCounts.indexes);
  assert.equal(e.columns.length, e.expectedCounts.columns);
  assert.equal(e.tables.length + e.foreignKeys.length + e.indexes.length + e.columns.length, e.expectedCounts.total);
  assert.equal(e.expires, '2027-03-31');
});
