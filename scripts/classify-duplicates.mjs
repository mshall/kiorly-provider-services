#!/usr/bin/env node
// Classifies every file the duplicate-guard reports (stdin or --from <file>) into one of six classes and writes a machine-readable report.
// Usage: node scripts/duplicate-guard.mjs 2>&1 | node scripts/classify-duplicates.mjs > docs/DUPLICATE_OWNERSHIP_REPORT.json
// This only CLASSIFIES; it never allows or hides a duplicate. Ownership fix per class is in `fix` (the owner removes or regenerates; nothing is deleted here).
import fs from 'node:fs';
const input = fs.readFileSync(process.argv[2] === '--from' ? process.argv[3] : 0, 'utf8');
const rules = [
  ['generated', /(^|\/)boundaries\/generated\/|(^|\/)gen\/|\.generated\.|prisma\/schema\.prisma$/, 'regenerate from the owner (derive-schema or the boundaries generator); never hand-copied'],
  ['contract', /(^|\/)(contracts?|dto|events?)\/|\.contract\.ts$|-public\.ts$|\.port\.ts$/, 'lives once in the contract package; consumers import it'],
  ['test-utility', /(^|\/)(test|__tests__|test-kit)\/|\.(unit|int|e2e)\.spec\.ts$|\.spec\.tsx?$/, 'the owning service keeps its tests; the other side drops its copy together with the code'],
  ['config', /(^|\/)(Dockerfile[^/]*|\.github\/|scripts\/[^/]+\.mjs|[^/]+\.config\.[cm]?[jt]s|package\.json|[^/]*\.ya?ml|[^/]*\.toml)$/, 'repository-local; diverge on purpose or move into the package tools'],
  ['infra', /(^|\/)(common|service-ports|prisma|app\.module|app\.setup|service-bootstrap|health|config)(\/|\.ts$)/, 'shared infrastructure belongs in the package (selective entry point)'],
];
const out = [];
for (const line of input.split('\n')) {
  const m = line.match(/^(\S+) is byte-identical to marketplace (\S+)$/);
  if (!m) continue;
  const hit = rules.find(([, re]) => re.test(m[1]));
  out.push({ file: m[1], marketplace: m[2], class: hit ? hit[0] : 'business-logic', fix: hit ? hit[2] : 'provider-owned code: the marketplace removes its copy (expand and contract); the provider is the single owner' });
}
const counts = {}; for (const o of out) counts[o.class] = (counts[o.class] ?? 0) + 1;
process.stdout.write(JSON.stringify({ schema: 1, total: out.length, counts, files: out }, null, 1) + '\n');
