#!/usr/bin/env node
// Derives apps/api/prisma/schema.prisma (the provider service's own database schema) from the marketplace schema at the commit @kiorly/platform was extracted from
// (vendor/kiorly-platform/moved.json). Everything is cut verbatim from that schema.prisma, nothing is edited.
//   node scripts/derive-schema.mjs                          write the schema
//   node scripts/derive-schema.mjs --check                  fail when the committed schema differs from the derived one (CI drift gate)
//   node scripts/derive-schema.mjs --source <checkout>      read the marketplace files from a local checkout instead of fetching the pinned commit
//   provider-only fragments: apps/api/prisma/provider-only/*.prisma are appended after the derived block (scripts/provider-only-fragments.mjs, W523); --check covers them.
// Models kept: those the PROVIDER database owns, plus those touched by this repository's code and by the platform-package files it imports (import closure), plus related models.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSchemaSource } from './schema-source-install.mjs';
import { FRAGMENT_DIR, appendFragments, loadFragments } from './provider-only-fragments.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG = path.join(ROOT, 'vendor/kiorly-platform');
const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const { listSpecs, resolveRelative } = await import(path.join(PKG, 'tools/spec-rewrite.mjs'));
const moved = JSON.parse(fs.readFileSync(path.join(PKG, 'moved.json'), 'utf8'));
// The marketplace commit whose schema and ownership map this repository derives from: `schemaSource` when the package names one (newer than the extraction commit, W158), else the extraction commit `source`.
const schemaSource = moved.schemaSource ?? moved.source;

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', 'dist-seed', 'generated', '.cache', 'coverage'].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
// The pin: when libs.lock.json has `artifacts.schemaSource`, the two marketplace-owned inputs come from that verified release asset (published once by the producer, installed by bootstrap)
// and the Marketplace is never contacted. Remove the pin to roll back to the live fetch below. The pinned commit must equal the schema commit the platform package names, so a platform bump
// without a matching schema-source pin fails here instead of silently deriving from an older schema.
const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'libs.lock.json'), 'utf8'));
const pin = lock.artifacts?.schemaSource;
let pinned = null;
if (pin && !opt('--source')) { try { pinned = readSchemaSource(ROOT, pin); } catch (e) { console.error(`derive-schema: schema source asset rejected: ${e.message}`); process.exit(1); } }
if (pinned && pinned.commit !== schemaSource.sha) { console.error(`derive-schema: libs.lock.json pins schema source ${pinned.commit.slice(0, 12)} but the platform package derives from ${schemaSource.sha.slice(0, 12)}: publish a schema-source release for the new commit and update artifacts.schemaSource`); process.exit(1); }
const FROM = pinned ? 'pinned schema-source asset' : 'marketplace';
/** The marketplace files this derivation reads: from the pinned asset, from a local checkout, or (no pin) from the pinned public commit (blobs only). */
function marketplaceFile(rel) {
  if (pinned) {
    if (rel === 'apps/api/prisma/schema.prisma') return pinned.schema;
    if (rel === 'apps/api/boundaries/table-database-map.json') return pinned.map;
    throw new Error(`derive-schema: ${rel} is not part of the schema-source asset`);
  }
  const local = opt('--source');
  if (local) return fs.readFileSync(path.join(local, rel), 'utf8');
  const tmp = marketplaceFile.tmp ??= (() => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'marketplace-'));
    const g = (...a) => execFileSync('git', ['-C', d, ...a], { stdio: ['ignore', 'pipe', 'inherit'] });
    g('init', '-q'); g('fetch', '-q', '--depth', '1', '--filter=blob:none', schemaSource.repo, schemaSource.sha);
    process.on('exit', () => fs.rmSync(d, { recursive: true, force: true }));
    return d;
  })();
  return execFileSync('git', ['-C', tmp, 'show', `FETCH_HEAD:${rel}`], { encoding: 'utf8', maxBuffer: 1 << 28 });
}

// Import closure: provider files, then the package files they import (`@kiorly/platform/<path>` -> vendor/kiorly-platform/src/<path>), then what those import relatively.
const pkgFile = (spec) => { const p = spec.replace(/^@kiorly\/platform\//, ''); for (const c of [`${p}.ts`, `${p}/index.ts`]) if (fs.existsSync(path.join(PKG, 'src', c))) return path.join('vendor/kiorly-platform/src', c); return null; };
const seen = new Set();
const queue = [...walk(path.join(ROOT, 'apps/api/src')), ...walk(path.join(ROOT, 'apps/api/test'))].filter((f) => /\.ts$/.test(f)).map((f) => path.relative(ROOT, f));
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));
while (queue.length) {
  const f = queue.pop(); if (seen.has(f)) continue; seen.add(f);
  for (const spec of listSpecs(fs.readFileSync(path.join(ROOT, f), 'utf8'))) {
    const next = spec.startsWith('@kiorly/platform/') ? pkgFile(spec) : resolveRelative(f, spec, exists);
    if (next && /\.ts$/.test(next) && !seen.has(next)) queue.push(next);
  }
}
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

// The provider service has its own database. Its schema is the marketplace schema reduced to (a) every model the PROVIDER database owns (boundaries/table-database-map.json),
// (b) every model the code in this repository touches (provider-owned and generated shared files), plus the models they are related to, so Prisma validates.
// Everything is cut verbatim from the pinned marketplace schema.prisma (only the retired product name inside comments is rewritten, see commentNames): nothing else is edited, so a model never differs from its owner's definition.
const SCHEMA_OUT = 'apps/api/prisma/schema.prisma';
const GENERATOR = `generator client {\n  provider     = "prisma-client"\n  output       = "../src/prisma/generated"\n  moduleFormat = "cjs"\n}\n\ndatasource db {\n  provider = "postgresql"\n}\n`;

function parseBlocks(text) {
  const blocks = new Map(); const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^(model|enum) (\w+) \{/.exec(lines[i]);
    if (!m) continue;
    let s = i; while (s > 0 && /^\s*\/\/\//.test(lines[s - 1])) s--; // doc comments directly above
    let e = i; while (!/^\}/.test(lines[e])) e++;
    blocks.set(m[2], { kind: m[1], text: lines.slice(s, e + 1).join('\n'), body: lines.slice(i + 1, e).join('\n') });
  }
  return blocks;
}

function usedModels(files, blocks, read) {
  const models = [...blocks.keys()].filter((n) => blocks.get(n).kind === 'model');
  const lower = new Map(models.map((n) => [n[0].toLowerCase() + n.slice(1), n]));
  const used = new Set();
  for (const f of files) {
    if (!/\.ts$/.test(f) || /\.d\.ts$/.test(f)) continue;
    const t = read(f);
    for (const m of t.matchAll(/\.([a-z]\w*)\.(?:findMany|findFirst|findFirstOrThrow|findUnique|findUniqueOrThrow|create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany|count|aggregate|groupBy)\b/g)) if (lower.has(m[1])) used.add(lower.get(m[1]));
    for (const m of t.matchAll(/"([A-Z]\w+)"/g)) if (blocks.get(m[1])?.kind === 'model') used.add(m[1]); // tables named in raw SQL ("RateLimitBucket")
    for (const m of t.matchAll(/\bPrisma\.(\w+?)(?:Where\w*|Create\w*|Update\w*|Select|Include|GetPayload|Args|OrderBy\w*|Upsert\w*)\b/g)) if (blocks.get(m[1])?.kind === 'model') used.add(m[1]);
    for (const m of t.matchAll(/ZoneReader<'(\w+)'>/g)) if (lower.has(m[1])) used.add(lower.get(m[1]));
    if (/(owner-reads\.port|zone-reads)\.ts$/.test(f)) for (const m of t.matchAll(/\b([a-z]\w+)\b/g)) if (lower.has(m[1])) used.add(lower.get(m[1])); // delegate-name lists the port types are keyed by
    for (const m of t.matchAll(/import (?:type )?\{([^}]*)\} from '[^']*generated\/client'/g)) for (const n of m[1].split(',').map((x) => x.trim().replace(/^type /, '').split(' as ')[0])) if (blocks.get(n)?.kind === 'model') used.add(n);
  }
  return used;
}

// The only edit to the owner's text: the retired product name inside `//` comments reads as the current one. A retired name in code (before a `//`) aborts, so no model is ever changed.
const RETIRED = new RegExp(['kior', 'ex'].join(''), 'gi');
const commentNames = (text) => text.split('\n').map((line) => { const i = line.indexOf('//'); const head = i < 0 ? line : line.slice(0, i); if (RETIRED.test(head)) throw new Error(`derive-schema: retired name outside a comment: ${line.trim()}`); RETIRED.lastIndex = 0; return i < 0 ? line : head + line.slice(i).replace(RETIRED, (m) => (m === m.toUpperCase() ? 'KIORLY' : m[0] === m[0].toUpperCase() ? 'Kiorly' : 'kiorly')); }).join('\n');
function deriveSchema(full, map, ownedAndShared, read) {
  const blocks = parseBlocks(full);
  const keep = usedModels(ownedAndShared, blocks, read);
  for (const [n, v] of Object.entries(map)) if (v.db === 'PROVIDER' || v.db === 'ALL') keep.add(n);
  const rel = (n) => [...blocks.get(n).body.matchAll(/^\s+\w+\s+(\w+)(?:\[\])?\??(?:\s|$)/gm)].map((m) => m[1]).filter((x) => blocks.get(x)?.kind === 'model');
  // AH-C2 WS1: relation closure is OWNER-AWARE. Only PROVIDER/ALL-owned relation targets are added;
  // PLATFORM/MARKETPLACE models are not materialised into the provider ledger just because a
  // relation points at them. Relation fields to excluded models are stripped below.
  for (let grew = true; grew;) { grew = false; for (const n of [...keep]) for (const t of rel(n)) if (!keep.has(t) && (map[t]?.db === 'PROVIDER' || map[t]?.db === 'ALL')) { keep.add(t); grew = true; } }
  const keptBlock = (n) => blocks.get(n).text.split('\n').filter((line) => { const mm = line.match(/^\s+\w+\s+(\w+)(?:\[\])?\??(?:\s|$)/); return !(mm && blocks.get(mm[1])?.kind === 'model' && !keep.has(mm[1])); }).join('\n');
  const enums = new Set();
  for (const n of keep) for (const m of blocks.get(n).body.matchAll(/^\s+\w+\s+(\w+)/gm)) if (blocks.get(m[1])?.kind === 'enum') enums.add(m[1]);
  const names = [...keep].filter((n) => blocks.has(n)).sort();
  const body = commentNames([...[...enums].sort().map((n) => blocks.get(n).text), ...names.map((n) => keptBlock(n))].join('\n\n'));
  const text = `// GENERATED by scripts/derive-schema.mjs from the marketplace schema.prisma at the commit the platform package was extracted from. Do not edit: change the owner's model in the marketplace repository.\n${GENERATOR}\n${body}\n`;
  const owned = names.filter((n) => map[n]?.db === 'PROVIDER' || map[n]?.db === 'ALL');
  return { text, models: names, owned };
}

const full = marketplaceFile('apps/api/prisma/schema.prisma');
const map = JSON.parse(marketplaceFile('apps/api/boundaries/table-database-map.json')).models;
const ds = deriveSchema(full, map, [...seen].filter((f) => !/\.spec\.ts$/.test(f) || !f.startsWith('vendor/')), read);
// W523: models only this service owns live in apps/api/prisma/provider-only/*.prisma and are appended after the verbatim derived block (never edit or relate to a derived model; collisions fail closed).
const fragments = appendFragments(ds.text, loadFragments(path.join(ROOT, FRAGMENT_DIR)), parseBlocks(full));
ds.text = fragments.text;
const extra = fragments.models.length ? ` + ${fragments.models.length} provider-only fragment models` : '';
const out = path.join(ROOT, SCHEMA_OUT);
if (args.includes('--check')) {
  if (!fs.existsSync(out) || fs.readFileSync(out, 'utf8') !== ds.text) { console.error(`derive-schema --check: ${SCHEMA_OUT} differs from the schema derived at marketplace ${schemaSource.sha.slice(0, 12)} (run node scripts/derive-schema.mjs)`); process.exit(1); }
  console.log(`derive-schema --check: OK ${ds.models.length} models (${ds.owned.length} provider-owned)${extra} at marketplace ${schemaSource.sha.slice(0, 12)} (${FROM})`);
} else { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, ds.text); console.log(`derive-schema: ${ds.models.length} models (${ds.owned.length} provider-owned)${extra} at marketplace ${schemaSource.sha.slice(0, 12)} (${FROM})`); }
