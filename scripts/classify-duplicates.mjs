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
// Owner review (each rule was checked against the zone of the module that owns the code; boundaries/generated/module-zones.json for api dirs).
const zones = JSON.parse(fs.readFileSync(new URL('../apps/api/boundaries/generated/module-zones.json', import.meta.url), 'utf8'));
const dirZone = {}; for (const v of Object.values(zones)) dirZone[v.dir] = v.zone;
const reviewed = [
  [/^apps\/widget\/src\/brand\//, 'SHARED', 'genuine duplicate: the brand mark is shared UI, it belongs in kiorly-ui-components, not copied per app'],
  [/^apps\/web\/src\/features\/(my-website|provider-application|website-domains)\//, 'PROVIDER', 'provider product UI: it talks only to provider-zone modules (provider-sites, provider-applications, provider-domains)'],
  [/^apps\/widget\//, 'PROVIDER', 'the booking widget is served by the widget module (zone PROVIDER)'],
  [/^apps\/ops\/src\/pages\/provider-ops\//, 'PROVIDER', 'provider-ops console pages for the provider-ops module (zone PROVIDER)'],
  [/^docs\/(PROVIDER[A-Z_]*|ONBOARDING_KPIS_AND_PROVIDER_SUCCESS|VERTICALS|WIDGET)\.md$/, 'PROVIDER', 'contract or design doc of a provider-zone module; the owner keeps it, the marketplace copy is removed with the code'],
  [/^apps\/api\/src\/provider-ports\//, 'PROVIDER', 'the provider service ports (callee side) exist only because the provider is its own service; the marketplace has no business holding them'],
];
const ownerOf = (p) => { const r = reviewed.find(([re]) => re.test(p)); if (r) return { owner: r[1], why: r[2] }; const m = p.match(/^apps\/api\/src\/([^/]+)\//); if (m && dirZone[m[1]]) return { owner: dirZone[m[1]], why: 'zone of module dir ' + m[1] }; return { owner: 'UNREVIEWED', why: 'no rule: needs a review' }; };
const verdictOf = (o) => ({ PROVIDER: 'provider-owned: the provider is the single owner, the marketplace removes its copy', SHARED: 'shared: must live once in a package, not copied', MARKETPLACE: 'marketplace-zone code in the provider repo: genuinely misplaced, remove here', UNREVIEWED: 'needs owner review' })[o];
const out = [];
for (const line of input.split('\n')) {
  const m = line.match(/^(\S+) is byte-identical to marketplace (\S+)$/);
  if (!m) continue;
  const hit = rules.find(([, re]) => re.test(m[1]));
  const cls = hit ? hit[0] : 'business-logic'; const ow = ownerOf(m[1]);
  out.push({ file: m[1], marketplace: m[2], class: cls, owner: ow.owner, ownerWhy: ow.why, ...(cls === 'business-logic' ? { verdict: verdictOf(ow.owner) } : {}), fix: hit ? hit[2] : 'provider-owned code: the marketplace removes its copy (expand and contract); the provider is the single owner' });
}
const counts = {}; for (const o of out) counts[o.class] = (counts[o.class] ?? 0) + 1;
const byOwner = {}; for (const o of out.filter((x) => x.class === 'business-logic')) byOwner[o.owner] = (byOwner[o.owner] ?? 0) + 1;
process.stdout.write(JSON.stringify({ schema: 2, total: out.length, counts, businessLogicByOwner: byOwner, files: out }, null, 1) + '\n');
