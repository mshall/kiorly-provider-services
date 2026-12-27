// Integration shard coverage proof (V22.2). The `integration` CI job runs as N matrix legs (`jest --shard=i/N`); this script proves that no test file is lost or run twice.
//
//   node scripts/integration-shard-check.mjs list   --shard i/N --out DIR          # leg, before the tests: write DIR/shard-i.json = { shard, total, full, files }
//   node scripts/integration-shard-check.mjs verify --list DIR/shard-i.json --jest-json REPORT.json   # leg, after the tests: the files jest ran == the files listed for this shard
//   node scripts/integration-shard-check.mjs union  --dir DIR --total N              # aggregate job: every leg present, same full list, union of shards == full list, no overlap
//
// `full` is the whole integration list (`jest --listTests`, no shard); `files` is this leg's slice (`--listTests --shard=i/N`). Paths are relative to apps/api. Every leg lists both, so
// the aggregate also detects two legs disagreeing about the full list. Nothing here relaxes a test, a threshold or a gate: a missing, extra, duplicated or unrun file fails.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const apiDir = fileURLToPath(new URL('../apps/api/', import.meta.url));

export function parseListTests(stdout, root = apiDir) {
  return stdout.split('\n').map((l) => l.trim()).filter((l) => path.isAbsolute(l) && l.endsWith('.ts'))
    .map((l) => path.relative(root, l).split(path.sep).join('/')).sort();
}

export function verifyRun(list, report, root = apiDir) {
  const errors = [];
  const ran = (report.testResults ?? []).map((r) => path.relative(root, r.name).split(path.sep).join('/')).sort();
  const want = [...list.files].sort();
  if (want.length === 0) errors.push(`shard ${list.shard} has an empty file list`);
  const missing = want.filter((f) => !ran.includes(f));
  const extra = ran.filter((f) => !want.includes(f));
  if (missing.length) errors.push(`shard ${list.shard}: listed but not run: ${missing.join(', ')}`);
  if (extra.length) errors.push(`shard ${list.shard}: run but not listed: ${extra.join(', ')}`);
  if (new Set(ran).size !== ran.length) errors.push(`shard ${list.shard}: a file ran twice`);
  return errors;
}

export function unionCheck(lists, total) {
  const errors = [];
  const byShard = new Map(lists.map((l) => [l.shard, l]));
  for (let i = 1; i <= total; i++) if (!byShard.has(`${i}/${total}`)) errors.push(`missing leg ${i}/${total}`);
  for (const l of lists) if (l.total !== total || !l.shard.endsWith(`/${total}`)) errors.push(`leg ${l.shard} was built for another shard count (expected ${total})`);
  const full = lists[0]?.full ?? [];
  if (full.length === 0) errors.push('the full integration list is empty');
  for (const l of lists) if (JSON.stringify(l.full) !== JSON.stringify(full)) errors.push(`leg ${l.shard} saw a different full list than leg ${lists[0].shard}`);
  const seen = new Map();
  for (const l of lists) for (const f of l.files) { if (seen.has(f)) errors.push(`${f} is in both shard ${seen.get(f)} and ${l.shard}`); else seen.set(f, l.shard); }
  const missing = full.filter((f) => !seen.has(f));
  const stray = [...seen.keys()].filter((f) => !full.includes(f));
  if (missing.length) errors.push(`in no shard: ${missing.join(', ')}`);
  if (stray.length) errors.push(`in a shard but not in the full list: ${stray.join(', ')}`);
  return { errors, files: full.length };
}

function listTests(extra) {
  const jest = createRequire(path.join(apiDir, 'package.json')).resolve('jest/bin/jest');
  const r = spawnSync(process.execPath, [jest, '--selectProjects', 'integration', '--listTests', ...extra], { cwd: apiDir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, NODE_OPTIONS: `--experimental-vm-modules ${process.env.NODE_OPTIONS ?? ''}`.trim() } });
  if (r.status !== 0) { console.error(r.stdout, r.stderr); process.exit(1); }
  return parseListTests(r.stdout);
}

const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  if (mode === 'list') {
    const shard = arg('shard'); const out = arg('out');
    const m = /^(\d+)\/(\d+)$/.exec(shard ?? ''); if (!m || !out) { console.error('usage: list --shard i/N --out DIR'); process.exit(2); }
    const full = listTests([]); const files = listTests([`--shard=${shard}`]);
    mkdirSync(out, { recursive: true });
    writeFileSync(path.join(out, `shard-${m[1]}.json`), JSON.stringify({ shard, total: Number(m[2]), full, files }, null, 1));
    console.log(`[shard-check] ${shard}: ${files.length} of ${full.length} integration files`);
  } else if (mode === 'verify') {
    const errors = verifyRun(JSON.parse(readFileSync(arg('list'), 'utf8')), JSON.parse(readFileSync(arg('jest-json'), 'utf8')));
    if (errors.length) { for (const e of errors) console.error(`::error::${e}`); process.exit(1); }
    console.log('[shard-check] every listed file ran, nothing else ran');
  } else if (mode === 'union') {
    const total = Number(arg('total')); const dir = arg('dir');
    const lists = readdirSync(dir, { recursive: true }).filter((f) => /shard-\d+\.json$/.test(String(f))).map((f) => JSON.parse(readFileSync(path.join(dir, String(f)), 'utf8')));
    const { errors, files } = unionCheck(lists, total);
    if (errors.length) { for (const e of errors) console.error(`::error::${e}`); process.exit(1); }
    console.log(`[shard-check] ${total} legs cover all ${files} integration files exactly once`);
  } else { console.error('usage: list | verify | union'); process.exit(2); }
}
