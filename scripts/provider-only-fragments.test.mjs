// W523: provider-only schema fragments are appended after the derived block, deterministically, and anything that could touch a derived model fails closed.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BEGIN, END, FRAGMENT_DIR, appendFragments, loadFragments } from './provider-only-fragments.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DERIVED = '// GENERATED\ngenerator client {\n}\n\nenum Status {\n  A\n}\n\nmodel Owner {\n  id String @id\n  @@map("owners")\n}\n';
const reserved = new Map([['Status', { kind: 'enum', text: 'enum Status {\n  A\n}' }], ['Owner', { kind: 'model', text: 'model Owner {\n  id String @id\n  @@map("owners")\n}' }], ['Hidden', { kind: 'model', text: 'model Hidden {\n  id String @id\n  @@map("hidden_t")\n}' }]]);
const frag = (text, file = 'a.prisma') => [{ file, text }];
const M = (name, extra = '') => `model ${name} {\n  id String @id\n${extra}}\n`;

test('the fixture fragment is appended after the derived block, delimited, sorted and deterministic', () => {
  const fx = loadFragments(path.join(ROOT, 'scripts/fixtures/provider-only'));
  assert.equal(fx.length, 1);
  const r = appendFragments(DERIVED, fx, reserved);
  assert.deepEqual(r.models, ['ZzFragmentExample']);
  assert.ok(r.text.startsWith(DERIVED), 'the derived block stays byte-identical at the top');
  assert.ok(r.text.indexOf(BEGIN) > DERIVED.length - 2 && r.text.trimEnd().endsWith(END));
  assert.ok(r.text.includes('model ZzFragmentExample {') && r.text.includes('enum ZzFragmentKind {'));
  assert.equal(appendFragments(DERIVED, fx, reserved).text, r.text, 'same input, same output');
  // file order and block order do not matter: sorted by name
  const two = [{ file: 'b.prisma', text: M('Zeta') }, { file: 'a.prisma', text: M('Alpha') }];
  const rev = [...two].reverse();
  const t1 = appendFragments(DERIVED, two, reserved).text; const t2 = appendFragments(DERIVED, rev, reserved).text;
  assert.equal(t1, t2); assert.ok(t1.indexOf('model Alpha') < t1.indexOf('model Zeta'));
});

test('no fragments: the derived text is returned byte-identical (the committed schema does not move)', () => {
  assert.equal(appendFragments(DERIVED, [], reserved).text, DERIVED);
  assert.deepEqual(loadFragments(path.join(ROOT, 'does-not-exist')), []);
});

test('collision with a derived model, a marketplace-only model, a different-case name or a table fails closed', () => {
  assert.throws(() => appendFragments(DERIVED, frag(M('Owner')), reserved), /collides with the derived\/marketplace Owner/);
  assert.throws(() => appendFragments(DERIVED, frag(M('Hidden')), reserved), /collides/);
  assert.throws(() => appendFragments(DERIVED, frag(M('OWNER')), reserved), /collides/);
  assert.throws(() => appendFragments(DERIVED, frag('enum Status {\n  X\n}\n'), reserved), /collides/);
  assert.throws(() => appendFragments(DERIVED, frag(M('Fresh', '  @@map("owners")\n')), reserved), /table "owners"/);
  assert.throws(() => appendFragments(DERIVED, frag(M('Fresh', '  @@map("Hidden_T")\n')), reserved), /already uses/);
  assert.throws(() => appendFragments(DERIVED, [...frag(M('Dup'), 'a.prisma'), ...frag(M('Dup'), 'b.prisma')], reserved), /already declared in a.prisma/);
});

test('a fragment never relates to a derived model and never carries other top-level statements', () => {
  assert.throws(() => appendFragments(DERIVED, frag(M('Fresh', '  owner Owner @relation(fields: [id], references: [id])\n')), reserved), /references the derived model Owner/);
  assert.throws(() => appendFragments(DERIVED, frag(M('Fresh', '  owners Hidden[]\n')), reserved), /references the derived model Hidden/);
  assert.throws(() => appendFragments(DERIVED, frag(M('Fresh', '  x Nope\n')), reserved), /neither a scalar/);
  assert.throws(() => appendFragments(DERIVED, frag('generator client {\n}\n'), reserved), /only top-level model and enum blocks/);
  assert.throws(() => appendFragments(DERIVED, frag('datasource db {\n}\n'), reserved), /only top-level model and enum blocks/);
  assert.throws(() => appendFragments(DERIVED, frag('model Open {\n  id String @id\n'), reserved), /not closed/);
  // relations among fragment models and a derived enum are fine
  const ok = appendFragments(DERIVED, frag(`${M('Parent', '  kids Kid[]\n')}\nmodel Kid {\n  id String @id\n  parentId String\n  parent Parent @relation(fields: [parentId], references: [id])\n  status Status\n}\n`), reserved);
  assert.deepEqual(ok.models, ['Kid', 'Parent']);
  // a marketplace enum that is NOT part of the derived block cannot be used
  assert.throws(() => appendFragments(DERIVED, frag(M('Fresh', '  s Other\n')), new Map([...reserved, ['Other', { kind: 'enum', text: 'enum Other {\n A\n}' }]])), /neither a scalar/);
});

test('naming gate: the retired product name is refused', () => {
  const word = ['Kior', 'ex'].join('');
  assert.throws(() => appendFragments(DERIVED, frag(M(`${word}Thing`)), reserved), /naming gate/);
  assert.throws(() => appendFragments(DERIVED, frag(`// ${word}\n${M('Fresh')}`), reserved), /naming gate/);
});

test('the committed provider-only directory only holds files the loader and the gate accept (empty is fine)', () => {
  const real = loadFragments(path.join(ROOT, FRAGMENT_DIR));
  for (const f of real) assert.match(f.file, /\.prisma$/);
});
