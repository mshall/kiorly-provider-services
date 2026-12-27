/**
 * W428 (R6 re-measure, 25 Dec 2026): every top-level module directory of this service's own `apps/api/src` has a zone from the provider's OWN zone inputs
 * (`boundaries/generated/module-zones.json`, then the hand-written `boundaries/provider-zones.json` with its prefix rules; first map that knows a module wins,
 * the same resolution as the workspace `boundary-r1-r6` scanner). A new module directory with no zone fails here, so R6 cannot grow back unnoticed.
 * Pure file reads, no database. No allow-list: the fix for a failure is to classify the module in provider-zones.json.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const API = join(__dirname, '..');
const read = (rel: string) => JSON.parse(readFileSync(join(API, rel), 'utf8'));

type Gen = Record<string, { dir?: string; zone?: string }>;
type Own = { modules?: Record<string, { zone?: string }>; prefixRules?: Array<{ prefix: string; zone: string }> };

function zoneResolver() {
  const byDir = new Map<string, string>();
  const gen = read('boundaries/generated/module-zones.json') as Gen;
  for (const v of Object.values(gen)) if (v?.dir && v.zone && !byDir.has(v.dir)) byDir.set(v.dir, v.zone);
  const own = read('boundaries/provider-zones.json') as Own;
  for (const [d, v] of Object.entries(own.modules ?? {})) if (v?.zone && !byDir.has(d)) byDir.set(d, v.zone);
  const rules = [...(own.prefixRules ?? [])].sort((a, b) => b.prefix.length - a.prefix.length);
  return (dir: string): string => byDir.get(dir) ?? rules.find((r) => dir.startsWith(r.prefix))?.zone ?? 'UNCLASSIFIED';
}

const moduleDirs = (): string[] =>
  readdirSync(join(API, 'src')).filter((n) => {
    const p = join(API, 'src', n);
    return statSync(p).isDirectory() && n !== 'prisma' && readdirSync(p).some((f) => f.endsWith('.ts') && !/\.(spec|d)\.ts$/.test(f));
  });

describe('W428 provider module zones (R6)', () => {
  const zoneOf = zoneResolver();

  it('scans a plausible set of module directories (fail closed on an empty scan)', () => {
    expect(existsSync(join(API, 'src'))).toBe(true);
    expect(moduleDirs().length).toBeGreaterThan(30);
  });

  it('every module directory has a zone from the provider zone inputs (no UNCLASSIFIED)', () => {
    const missing = moduleDirs().filter((d) => zoneOf(d) === 'UNCLASSIFIED');
    expect(missing).toEqual([]);
  });

  it('document-intel (partner onboarding document reading) is PROVIDER-owned', () => {
    expect(zoneOf('document-intel')).toBe('PROVIDER');
  });

  it('a made-up directory stays UNCLASSIFIED (the resolver does not silently accept everything)', () => {
    expect(zoneOf('zz-w428-not-a-module')).toBe('UNCLASSIFIED');
  });
});
