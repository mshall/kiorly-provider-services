// node --test scripts/integration-shard-check.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseListTests, unionCheck, verifyRun } from './integration-shard-check.mjs';

const full = ['test/a.int.spec.ts', 'test/b.int.spec.ts', 'test/c.int.spec.ts', 'test/q/d.int.spec.ts'];
const legs = (parts) => parts.map((files, i) => ({ shard: `${i + 1}/${parts.length}`, total: parts.length, full, files }));

test('parseListTests keeps only absolute .ts paths, relative to apps/api, sorted', () => {
  assert.deepEqual(parseListTests('Running one project: integration\n/r/test/b.int.spec.ts\n/r/test/a.int.spec.ts\n', '/r'), ['test/a.int.spec.ts', 'test/b.int.spec.ts']);
});
test('union passes when the legs partition the full list', () => {
  assert.deepEqual(unionCheck(legs([[full[0], full[3]], [full[1]], [full[2]]]), 3).errors, []);
});
test('union fails on a lost file, a duplicate, a missing leg, a stray file and a differing full list', () => {
  assert.match(unionCheck(legs([[full[0]], [full[1]], [full[2]]]), 3).errors.join('|'), /in no shard: test\/q\/d/);
  assert.match(unionCheck(legs([[full[0], full[1]], [full[1], full[2]], [full[3]]]), 3).errors.join('|'), /both shard/);
  assert.match(unionCheck(legs([full.slice(0, 2), full.slice(2)]).slice(0, 1), 2).errors.join('|'), /missing leg 2\/2/);
  assert.match(unionCheck(legs([[...full, 'test/x.int.spec.ts'], []]), 2).errors.join('|'), /not in the full list/);
  const l = legs([full.slice(0, 2), full.slice(2)]); l[1].full = full.slice(1);
  assert.match(unionCheck(l, 2).errors.join('|'), /different full list/);
  assert.match(unionCheck(legs([full.slice(0, 2), full.slice(2)]), 4).errors.join('|'), /missing leg 3\/4/);
});
test('verifyRun needs exactly the listed files to have run', () => {
  const list = { shard: '1/2', files: [full[0], full[1]] };
  const rep = (names) => ({ testResults: names.map((n) => ({ name: `/r/${n}` })) });
  assert.deepEqual(verifyRun(list, rep([full[1], full[0]]), '/r'), []);
  assert.match(verifyRun(list, rep([full[0]]), '/r').join('|'), /not run/);
  assert.match(verifyRun(list, rep([full[0], full[1], full[2]]), '/r').join('|'), /not listed/);
  assert.match(verifyRun({ shard: '1/2', files: [] }, rep([]), '/r').join('|'), /empty/);
});
