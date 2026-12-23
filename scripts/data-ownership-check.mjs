#!/usr/bin/env node
// V20.1 section 07 (static part): application code writes only models this service owns; any other write must be declared in docs/DATA_OWNERSHIP.json.
// Scans apps/api/src (not specs, not the generated prisma wrapper) for `<prisma|tx|db|client>.<model>.<create|update|upsert|delete...>(`.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
// The generated model->database ownership map is published once by @kiorly/platform (dist/model-databases.json via the './*.json' export).
const md = JSON.parse(readFileSync(createRequire(import.meta.url).resolve('@kiorly/platform/model-databases.json'), 'utf8'));
const reg = JSON.parse(readFileSync('docs/DATA_OWNERSHIP.json', 'utf8'));
const low = Object.fromEntries(Object.keys(md).map((k) => [k[0].toLowerCase() + k.slice(1), k]));
const declared = new Set(reg.exceptions.map((e) => e.model));
const re = /(?:prisma|tx|db|client)\.(\w+)\.(?:create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany)\s*\(/g;
const found = new Map();
const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); const s = statSync(p); if (s.isDirectory()) { if (n === 'prisma' && d.endsWith('/src')) continue; walk(p); } else if (p.endsWith('.ts') && !p.endsWith('.spec.ts')) scan(p); } };
const scan = (p) => { const t = readFileSync(p, 'utf8'); for (const m of t.matchAll(re)) { const model = low[m[1]]; if (model && md[model] !== 'PROVIDER' && md[model] !== 'ALL') { if (!found.has(model)) found.set(model, new Set()); found.get(model).add(p); } } };
walk('apps/api/src');
const bad = [];
for (const [model, files] of found) if (!declared.has(model)) bad.push(`undeclared write to ${md[model]}-owned ${model} in ${[...files][0]}`);
for (const e of reg.exceptions) if (!found.has(e.model)) bad.push(`declared exception ${e.model} has no write in the code any more (remove the row)`);
for (const e of reg.exceptions) for (const k of ['owner', 'reason', 'removal', 'status']) if (!e[k]) bad.push(`${e.model}: missing ${k}`);
if (bad.length) { console.error(bad.join('\n')); console.error('data-ownership-check: FAIL'); process.exit(1); }
console.log(`data-ownership-check: OK (${found.size} declared foreign-owned write targets)`);
