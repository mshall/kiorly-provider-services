import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * W265 guard for AH-C1 PR-7 (remaining embedded-Pay callers). Provider domain code should reach Pay through the owner port handles (PayOrderHandle, PayReadsHandle), not through the embedded PayService. The files that still
 * import an embedded runtime value are listed in test/pay-embedded-callers.json with their reason and the design PR that retires them. This spec fails when:
 *  - a new source file imports PayModule, PayService, PayOrchestratorService, PayControlPlaneService or PatientPayModule (the list only shrinks);
 *  - a listed file no longer imports the listed symbols (delete the entry in the same PR: a stale entry hides progress);
 *  - the list grows past its ceiling.
 * Pure source scan: no Nest, no database, no network.
 */
const API = path.resolve(__dirname, '..');
const SRC = path.join(API, 'src');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(API, 'test', 'pay-embedded-callers.json'), 'utf8')) as { ceiling: number; callers: Record<string, { symbols: string[]; why: string; retiredBy: string; owner: string }> };
const EMBEDDED = ['PayModule', 'PayService', 'PayOrchestratorService', 'PayControlPlaneService', 'PatientPayModule'];
const FROM = /import\s+(type\s+)?\{([^}]*)\}\s+from\s+'@kiorly\/platform\/(?:pay\/pay-public|patient-pay\/patient-pay-public|pay\/[^']*)'/g;

/** The embedded runtime values a file imports from the Pay entries of @kiorly/platform (type-only imports and `type X` specifiers are reads of owner facts, not embedding). */
export function embeddedImports(source: string): string[] {
  const found = new Set<string>();
  for (const m of source.matchAll(FROM)) {
    if (m[1]) continue; // import type { ... }
    for (const raw of m[2]!.split(',')) {
      const spec = raw.trim();
      if (!spec || spec.startsWith('type ')) continue;
      const name = spec.split(/\s+as\s+/)[0]!.trim();
      if (EMBEDDED.includes(name)) found.add(name);
    }
  }
  return [...found].sort();
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.ts') && !/\.(spec|test|node\.test|int\.spec|unit\.spec)\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

describe('embedded Pay callers in provider-services (AH-C1 PR-7, shrink-only)', () => {
  const actual = new Map<string, string[]>();
  for (const f of walk(SRC)) { const s = embeddedImports(fs.readFileSync(f, 'utf8')); if (s.length) actual.set(path.relative(API, f).split(path.sep).join('/'), s); }

  it('prints the remaining embedded callers', () => {
    console.log(`PAY_EMBEDDED_CALLERS ${actual.size}/${MANIFEST.ceiling} (ceiling):\n${[...actual].map(([f, s]) => `  ${f} [${s.join(', ')}] retired by ${MANIFEST.callers[f]?.retiredBy ?? 'UNLISTED'}`).join('\n')}`);
    expect(actual.size).toBeLessThanOrEqual(MANIFEST.ceiling);
  });
  it('no new file embeds Pay: every importer is listed with a reason and a retiring PR', () => {
    expect([...actual.keys()].filter((f) => !(f in MANIFEST.callers)).sort()).toEqual([]);
    for (const [f, row] of Object.entries(MANIFEST.callers)) { expect(row.why.length).toBeGreaterThan(20); expect(row.retiredBy.length).toBeGreaterThan(3); expect(row.owner.length).toBeGreaterThan(1); expect(f).toMatch(/^src\//); }
  });
  it('no stale entry: a listed file still imports exactly the listed symbols (remove the row in the PR that removes the import)', () => {
    for (const [f, row] of Object.entries(MANIFEST.callers)) expect({ file: f, symbols: actual.get(f) ?? [] }).toEqual({ file: f, symbols: [...row.symbols].sort() });
    expect(Object.keys(MANIFEST.callers).length).toBeLessThanOrEqual(MANIFEST.ceiling);
  });
  describe('the scanner itself (negative controls)', () => {
    it('sees value imports, aliases and multi-line lists', () => {
      expect(embeddedImports("import { PayService, ledger } from '@kiorly/platform/pay/pay-public';")).toEqual(['PayService']);
      expect(embeddedImports("import {\n  PayModule as M,\n  PayOrchestratorService,\n} from '@kiorly/platform/pay/pay-public';")).toEqual(['PayModule', 'PayOrchestratorService']);
      expect(embeddedImports("import { PatientPayModule } from '@kiorly/platform/patient-pay/patient-pay-public';")).toEqual(['PatientPayModule']);
    });
    it('ignores type-only imports and unrelated modules', () => {
      expect(embeddedImports("import type { PayService } from '@kiorly/platform/pay/pay-public';")).toEqual([]);
      expect(embeddedImports("import { type PayFact, type PayOrderHandle } from '@kiorly/platform/pay/pay-public';")).toEqual([]);
      expect(embeddedImports("import { PayService } from './elsewhere';")).toEqual([]);
    });
  });
});
