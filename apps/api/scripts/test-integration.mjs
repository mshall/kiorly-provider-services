// The integration suite as a fixed number of sequential jest processes ("shards"), in deterministic path order.
//
//   npm run test:integration -w apps/api                      # all shards, one after another (INTEGRATION_SHARDS, default 4)
//   npm run test:integration -w apps/api -- --shard=2/4       # one shard only (a CI matrix leg, or reproducing a failure from its log)
//   npm run test:integration -w apps/api -- test/booking      # a pattern: the matching files are sharded the same way (empty shards pass)
//   INTEGRATION_SHARDS=1 npm run test:integration -w apps/api # the old single process
//
// Why: jest keeps every test file's vm context alive for the life of the process. One process for ~107 files grew to a ~4.8 GB heap with event-loop stalls of seconds
// (module evaluation at each file start, long GC pauses), and a stall longer than a pool wait (5 s to connect, 2 s to start a transaction) surfaces as "timeout exceeded
// when trying to connect" / "Unable to start a transaction in the given time" in a test that only touches the database for milliseconds. Shards of ~27 files bound the heap
// to about a quarter. Every shard gets its own throw-away database (or reuses TEST_DATABASE_URL), the harness resets between tests as before, and all shards always run so one
// pass reports every failure; the exit code is non-zero when any shard failed.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const api = fileURLToPath(new URL('..', import.meta.url));
const { waitForPostgres, assertConsistentTestDatabase, maskUrl, DEFAULT_ADMIN } = require('../../../scripts/pg-ready.cjs');

const argv = process.argv.slice(2);
const own = argv.find((a) => /^--shard(=|$)/.test(a));
const patterns = argv.filter((a) => !a.startsWith('-'));
const total = Math.max(1, Number(process.env.INTEGRATION_SHARDS ?? 4) || 4);
const plan = own
  ? [own.includes('=') ? own.split('=')[1] : argv[argv.indexOf(own) + 1]]
  : Array.from({ length: total }, (_, i) => `${i + 1}/${total}`);
const passthrough = argv.filter((a, i) => a !== own && !(own && !own.includes('=') && argv[i - 1] === own) && !patterns.includes(a));

if (!process.env.TEST_DATABASE_URL) assertConsistentTestDatabase();
const admin = process.env.KX_TEST_ADMIN_URL || DEFAULT_ADMIN;
try {
  const r = await waitForPostgres({ url: process.env.TEST_DATABASE_URL || admin });
  console.log(`[integration] postgres ${maskUrl(process.env.TEST_DATABASE_URL || admin)} ready (${r.attempts} attempt(s), ${r.elapsedMs} ms)`);
} catch (e) {
  console.error(`::error::${String(e.message).split('\n')[0]}\n${e.message}`);
  process.exit(1);
}

const jestBin = require.resolve('jest/bin/jest');
const runShard = (shard) => new Promise((resolve) => {
  const args = [jestBin, '--selectProjects', 'integration', '--runInBand', '--forceExit', '--passWithNoTests', '--reporters=default', `--reporters=${new URL('../test/diag-reporter.cjs', import.meta.url).pathname}`,
    ...(total > 1 || own ? [`--shard=${shard}`] : []), ...passthrough, ...patterns];
  const t0 = Date.now();
  const grouped = shard && total > 1; // GitHub log groups only when there is more than one
  if (grouped) console.log(`::group::integration shard ${shard}`);
  const p = spawn(process.execPath, args, { cwd: api, stdio: 'inherit', env: { ...process.env, NODE_OPTIONS: `--experimental-vm-modules --max-old-space-size=${process.env.INTEGRATION_HEAP_MB ?? 8192} ${process.env.NODE_OPTIONS ?? ''}`.trim() } });
  p.on('exit', (code, sig) => { if (grouped) console.log('::endgroup::'); resolve({ shard: shard ?? 'pattern', code: code ?? (sig ? 1 : 0), sig, s: Math.round((Date.now() - t0) / 1000) }); });
});

const results = [];
for (const s of plan) results.push(await runShard(s));
console.log('\n[integration] shard summary');
for (const r of results) console.log(`  ${r.code === 0 ? 'PASS' : 'FAIL'}  shard ${r.shard}  ${r.s}s${r.sig ? `  (killed by ${r.sig})` : r.code ? `  (exit ${r.code})` : ''}`);
process.exit(results.some((r) => r.code !== 0) ? 1 : 0);
