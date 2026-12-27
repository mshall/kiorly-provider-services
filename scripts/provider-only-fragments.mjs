// Provider-only schema fragments (W523, D-AR U3 unblock).
// apps/api/prisma/schema.prisma is derived VERBATIM from the pinned marketplace schema (scripts/derive-schema.mjs). A model that only this service owns
// does not belong in the marketplace schema, so it is written as a fragment under apps/api/prisma/provider-only/*.prisma and appended by the derive script
// AFTER the derived block, in one clearly delimited section. Fragments never edit, replace or relate to a derived model: any collision or cross reference fails closed.
import fs from 'node:fs';
import path from 'node:path';

export const FRAGMENT_DIR = 'apps/api/prisma/provider-only';
export const BEGIN = '// ==== BEGIN provider-only fragments (scripts/provider-only-fragments.mjs; owned by this repository, not derived from the marketplace) ====';
export const END = '// ==== END provider-only fragments ====';

const SCALARS = new Set(['String', 'Boolean', 'Int', 'BigInt', 'Float', 'Decimal', 'DateTime', 'Json', 'Bytes']);
// Naming gate: the retired product name never enters a fragment (same word the derive script and the tree gate refuse).
const RETIRED = new RegExp(['kior', 'ex'].join(''), 'i');
const fail = (file, msg) => { throw new Error(`provider-only fragments: ${file}: ${msg}`); };

/** Parse a fragment file into its `model` / `enum` blocks (doc comments directly above stay with the block). Anything else at top level is refused. */
export function parseFragment(file, text) {
  if (RETIRED.test(text)) fail(file, 'contains the retired product name (naming gate)');
  const lines = text.split('\n'); const blocks = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*$/.test(line) || /^\s*\/\//.test(line)) continue;
    const m = /^(model|enum) ([A-Z]\w*) \{\s*$/.exec(line);
    if (!m) fail(file, `line ${i + 1}: only top-level model and enum blocks are allowed (no generator, datasource, view, type or stray text): ${line.trim()}`);
    let s = i; while (s > 0 && /^\s*\/\/\//.test(lines[s - 1])) s--;
    let e = i + 1; while (e < lines.length && !/^\}\s*$/.test(lines[e])) e++;
    if (e >= lines.length) fail(file, `${m[2]}: block is not closed`);
    // `///` doc comments directly above a block stay with it; plain `//` comments between blocks are dropped
    blocks.push({ kind: m[1], name: m[2], file, text: lines.slice(s, e + 1).join('\n'), body: lines.slice(i + 1, e).join('\n') });
    i = e;
  }
  return blocks;
}

/** Fragment files of a directory, sorted by file name; a missing directory means no fragments. */
export function loadFragments(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => n.endsWith('.prisma')).sort().map((n) => ({ file: n, text: fs.readFileSync(path.join(dir, n), 'utf8') }));
}

const tableOf = (b) => /@@map\("([^"]+)"\)/.exec(b.text)?.[1] ?? b.name;

/**
 * Append the fragments to the derived schema text.
 * @param derivedText the derived schema (returned byte-identical when there are no fragments)
 * @param fragments   [{file, text}] from loadFragments
 * @param reserved    Map name -> {kind, text} of EVERY block of the marketplace schema (kept or not): a fragment may not reuse any of those names or tables,
 *                    otherwise a later marketplace model of the same name would collide with it
 * @returns {{text: string, models: string[]}}
 */
export function appendFragments(derivedText, fragments, reserved) {
  if (!fragments.length) return { text: derivedText, models: [] };
  const lowerReserved = new Map([...reserved].map(([n, b]) => [n.toLowerCase(), n]));
  const reservedTables = new Map([...reserved].filter(([, b]) => b.kind === 'model').flatMap(([n, b]) => [[n.toLowerCase(), n], [tableOf({ name: n, text: b.text }).toLowerCase(), n]]));
  const all = new Map();
  for (const f of fragments) {
    for (const b of parseFragment(f.file, f.text)) {
      if (reserved.has(b.name) || lowerReserved.has(b.name.toLowerCase())) fail(f.file, `${b.kind} ${b.name} collides with the derived/marketplace ${lowerReserved.get(b.name.toLowerCase())} (a fragment never overrides a derived block: rename it)`);
      if (all.has(b.name)) fail(f.file, `${b.kind} ${b.name} is already declared in ${all.get(b.name).file}`);
      if (b.kind === 'model') {
        const t = tableOf(b).toLowerCase();
        if (reservedTables.has(t)) fail(f.file, `model ${b.name} maps to table "${tableOf(b)}", which the marketplace model ${reservedTables.get(t)} already uses`);
      }
      all.set(b.name, b);
    }
  }
  for (const b of all.values()) {
    if (b.kind !== 'model') continue;
    for (const line of b.body.split('\n')) {
      const m = /^\s+\w+\s+(\w+)(?:\[\])?\??(?:\s|$)/.exec(line);
      if (!m || SCALARS.has(m[1]) || all.has(m[1])) continue;
      if (reserved.get(m[1])?.kind === 'model') fail(b.file, `model ${b.name} references the derived model ${m[1]}: relate by an opaque id column (String), never by a relation to a marketplace-derived model`);
      if (reserved.get(m[1])?.kind === 'enum' && derivedText.includes(`\nenum ${m[1]} {`)) continue; // a derived enum that is part of the derived block may be used (read-only)
      fail(b.file, `model ${b.name} uses the type ${m[1]}, which is neither a scalar, a fragment type nor an enum of the derived block`);
    }
  }
  const blocks = [...all.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const text = `${derivedText.replace(/\n*$/, '\n')}\n${BEGIN}\n\n${blocks.map((b) => b.text).join('\n\n')}\n\n${END}\n`;
  return { text, models: blocks.filter((b) => b.kind === 'model').map((b) => b.name) };
}
