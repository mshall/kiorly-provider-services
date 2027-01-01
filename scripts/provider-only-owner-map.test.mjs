// AH-C2 C05 owner-map gap (provider-only tables): every table this service declares in the provider-only section of
// apps/api/prisma/schema.prisma needs an owner row in apps/api/boundaries/provider-only-models.json (owner PROVIDER), and every row
// must point at a live fragment model. The Marketplace table-database-map.json deliberately never lists these (see
// apps/api/prisma/provider-only/README.md), so without this companion map the catalog-ownership diff reports them as unmapped.
// Offline: reads files only. Run: node --test scripts/provider-only-owner-map.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { BEGIN, END, FRAGMENT_DIR, loadFragments, parseFragment } from './provider-only-fragments.mjs';

const root = new URL('../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), 'utf8');
const MAP_PATH = 'apps/api/boundaries/provider-only-models.json';

function schemaSectionModels() {
  const s = read('apps/api/prisma/schema.prisma');
  const a = s.indexOf(BEGIN), b = s.indexOf(END);
  assert.ok(a > 0 && b > a, 'schema.prisma has the provider-only section markers');
  const out = [];
  const re = /^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm;
  let m;
  const sect = s.slice(a, b);
  while ((m = re.exec(sect)) !== null) out.push({ model: m[1], table: (/@@map\("([^"]+)"\)/.exec(m[2]) ?? [])[1] ?? m[1] });
  return out;
}
const loadMap = () => (fs.existsSync(new URL(MAP_PATH, root)) ? JSON.parse(read(MAP_PATH)) : { models: {} });

// Expected set is derived, never listed: a model is provider-only when the schema declares it after the derived
// (Marketplace-cut) part, i.e. inside the provider-only block, and it is also a fragment model. No fixed table list here.
function derivedPartModels() {
  const s = read('apps/api/prisma/schema.prisma');
  const re = /^model\s+(\w+)\s*\{/gm;
  const out = new Set();
  let m;
  const head = s.slice(0, s.indexOf(BEGIN));
  while ((m = re.exec(head)) !== null) out.add(m[1]);
  return out;
}
function allSchemaModels() {
  const out = new Set();
  const re = /^model\s+(\w+)\s*\{/gm;
  let m;
  const s = read('apps/api/prisma/schema.prisma');
  while ((m = re.exec(s)) !== null) out.add(m[1]);
  return out;
}

test('every provider-only table (schema models absent from the derived Marketplace part) has an owner row with owner PROVIDER', () => {
  const derived = derivedPartModels();
  const providerOnly = [...allSchemaModels()].filter((n) => !derived.has(n)).sort();
  assert.ok(providerOnly.length > 0, 'the schema has at least one provider-only model');
  assert.deepEqual(providerOnly, schemaSectionModels().map((r) => r.model).sort(), 'provider-only models are exactly the models inside the provider-only block');
  const map = loadMap();
  for (const name of providerOnly) {
    assert.ok(map.models?.[name], `${name}: provider-only model has no owner row in ${MAP_PATH}`);
    assert.equal(map.models[name].db, 'PROVIDER', `${name}: owner must be PROVIDER`);
  }
});

test('every provider-only table has an owner row (owner PROVIDER)', () => {
  const map = loadMap();
  const missing = schemaSectionModels().filter((r) => !map.models?.[r.model]).map((r) => r.table);
  assert.deepEqual(missing, [], `provider-only tables without an owner row in ${MAP_PATH}: ${missing.join(', ')}`);
  for (const r of schemaSectionModels()) {
    const row = map.models[r.model];
    assert.equal(row.db, 'PROVIDER', `${r.model}: db must be PROVIDER`);
    assert.equal(row.table, r.table, `${r.model}: table must equal the physical table`);
  }
});

test('no stale row: every row names a model in a provider-only fragment, in the right file', () => {
  const map = loadMap();
  const byModel = new Map();
  for (const f of loadFragments(FRAGMENT_DIR)) for (const blk of parseFragment(f.file, f.text)) if (blk.kind === 'model') byModel.set(blk.name, f.file);
  const stale = Object.keys(map.models ?? {}).filter((k) => !byModel.has(k));
  assert.deepEqual(stale, [], `rows without a fragment model: ${stale.join(', ')}`);
  for (const [k, row] of Object.entries(map.models ?? {})) assert.equal(row.fragment, byModel.get(k), `${k}: fragment file`);
});

test('the file merges into a table-database-map models object unchanged (shape {db})', () => {
  const map = loadMap();
  assert.equal(map.version, 1);
  for (const row of Object.values(map.models ?? {})) assert.deepEqual(Object.keys(row).sort(), ['db', 'fragment', 'table']);
});
