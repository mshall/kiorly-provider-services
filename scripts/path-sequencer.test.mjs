// node --test scripts/path-sequencer.test.mjs
// The integration order is by path on every machine, and `--shard=i/N` is a stable, path-derived subset: the shards cover every file exactly once and do not change between calls.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(new URL('../apps/api/package.json', import.meta.url));
const PathSequencer = require('./test/path-sequencer.cjs');

const paths = ['/x/test/z.int.spec.ts', '/x/test/a.int.spec.ts', '/x/test/qualification/q.int.spec.ts', '/x/test/m.int.spec.ts', '/x/test/b.int.spec.ts', '/x/test/v6b05.int.spec.ts', '/x/test/c.int.spec.ts'];
const mk = (p, size = 1, dur) => ({ path: p, context: { config: { rootDir: '/x' }, hasteFS: { getSize: () => size } }, duration: dur });
const seq = () => new PathSequencer({ config: { rootDir: '/x' }, globalConfig: { rootDir: '/x', shard: undefined }, moduleMap: undefined, resolver: undefined });

test('sort is by path, whatever size or previous duration says', async () => {
  const s = seq();
  const sorted = await s.sort(paths.map((p, i) => mk(p, 1000 - i * 100, i % 2 ? 5000 : 10)));
  assert.deepEqual(sorted.map((t) => t.path), [...paths].sort());
});

test('shards together cover every file once, and the split does not depend on input order, size or history', async () => {
  const s = seq();
  const total = 3;
  const split = async (tests) => { const out = []; for (let i = 1; i <= total; i++) out.push((await s.shard(tests, { shardIndex: i, shardCount: total })).map((t) => t.path).sort()); return out; };
  const a = await split(paths.map((p) => mk(p)));
  const b = await split([...paths].reverse().map((p, i) => mk(p, i * 777, i * 13)));
  assert.deepEqual(a.flat().sort(), [...paths].sort());
  assert.equal(new Set(a.flat()).size, paths.length);
  assert.deepEqual(a, b);
});
