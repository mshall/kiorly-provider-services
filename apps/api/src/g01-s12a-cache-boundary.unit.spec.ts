/**
 * G01 S12 R025 (lane s12a), provider-services part: every in-process cache and every shared-cache (CDN) header is registered with what it holds and what it is keyed by.
 * Synthetic, no database. A new cache, a changed key or a new public header fails until it is reviewed and registered (a reviewed boundary change).
 *  - SLOTS: public availability (start and end of a slot, no patient), keyed by clinic, clinician, type, hour window and service location/district (never coordinates or an address);
 *  - CONFIG: plan catalogue of a market, keyed by the market code;
 *  - the edge cache key of a published provider site is built from host, site id, publication version, locale and a digest of the path, so one organisation's site can never be served for
 *    another's host, and a private path is never shared-cacheable (`private, no-store`).
 * The marketplace and Clinic parts live in their own repositories.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = __dirname;
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*$/gm, '$1');
const files = (): Array<{ file: string; raw: string; text: string }> => {
  const out: Array<{ file: string; raw: string; text: string }> = [];
  const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (n.endsWith('.ts') && !/\.(unit|int|e2e)\.spec\.ts$/.test(n)) { const raw = readFileSync(p, 'utf8'); out.push({ file: relative(SRC, p), raw, text: strip(raw) }); } } };
  walk(SRC);
  return out;
};
export const cacheFields = (text: string): string[] =>
  [...text.matchAll(/\b(?:private|protected|public)\s+(?:readonly\s+)?(\w*[cC]ache\w*)\s*=\s*new\s+(?:Map|TtlCache|DegradedCache)\b/g)].map((m) => m[1]).sort();

type Entry = { file: string; fields: string[]; scope: 'SLOTS' | 'CONFIG'; holds: string; keyProof: string[] };
export const CACHE_REGISTER: readonly Entry[] = [
  { file: 'catalog/catalog.service.ts', fields: ['slotCache'], scope: 'SLOTS', holds: 'public slot windows of a clinician', keyProof: ["`${p.clinicId}|${p.clinicianId}|${typeId}|${from.toISOString().slice(0, 13)}|${to.toISOString().slice(0, 13)}|${home ? `HOME:${district ?? ''}` : 'IN_CLINIC'}`", 'k.includes(`|${clinicianId}|`)'] },
  { file: 'site-plans/site-plans.service.ts', fields: ['clinicCache'], scope: 'CONFIG', holds: 'plan catalogue of a market', keyProof: ['this.clinicCache.get(code)'] },
];
/** Files that may send a shared-cache (public or s-maxage) Cache-Control. */
export const PUBLIC_CACHE_HEADER_FILES: readonly string[] = ['provider-site-seo/provider-site-seo.service.ts', 'site-plans/site-plans.controller.ts', 'widget/embed.controller.ts'];
const PUBLIC_HEADER = /cache-control['"]?[^\n]{0,90}(?:public|s-maxage)/i;
const PERSON_KEY = /\b(?:patientId|patientSub|sub|userId|phone|email|nationalId|lat|lng|address)\b/;

describe('S12 R025 every in-process cache is registered and keyed without a person, coordinate or address', () => {
  const all = files();
  it('the cache fields in the source equal the register: a new cache fails until it is reviewed', () => {
    const found = all.map((f) => ({ file: f.file, fields: cacheFields(f.text) })).filter((f) => f.fields.length).sort((a, b) => a.file.localeCompare(b.file));
    expect(found).toEqual([...CACHE_REGISTER].map((e) => ({ file: e.file, fields: [...e.fields].sort() })).sort((a, b) => a.file.localeCompare(b.file)));
    expect(all.length).toBeGreaterThan(300);
  });
  it('each registered key expression is still in the source and names no person, coordinate or address', () => {
    for (const e of CACHE_REGISTER) {
      const f = all.find((x) => x.file === e.file)!;
      expect(f).toBeDefined();
      for (const k of e.keyProof) { expect(f.raw).toContain(k); expect({ key: k, hit: PERSON_KEY.test(k) }).toEqual({ key: k, hit: false }); }
    }
  });
  it('the slot cache never stores coordinates: the cached value is the slot list only, and the key is built before the engine call', () => {
    const s = all.find((x) => x.file === 'catalog/catalog.service.ts')!.raw;
    expect(s).toContain('this.slotCache.set(key, { at: Date.now(), slots })');
    expect(s.indexOf('const key = `')).toBeLessThan(s.indexOf('this.slotCache.get(key)'));
  });
});

describe('S12 R025 the edge cache key of a published provider site separates organisations, and private paths are never shared-cacheable', () => {
  const all = files();
  it('the key carries host, site id, publication version, locale and a path digest', () => {
    const r = all.find((x) => x.file === 'provider-domains/resolver-core.ts')!.raw;
    expect(r).toMatch(/export function cacheKey\(r: Pick<Extract<Resolution, \{ kind: 'SERVE' \}>, 'host' \| 'siteId' \| 'publicationVersion'>, path: string, locale: string\)/);
    expect(r).toContain("['ph1', part(r.host), part(r.siteId), String(r.publicationVersion), part(locale.toLowerCase()), createHash('sha256').update(path)");
  });
  it('a private path answers private, no-store before any public header is built', () => {
    const s = all.find((x) => x.file === 'provider-site-seo/provider-site-seo.service.ts')!.raw;
    const priv = s.indexOf("'cache-control': 'private, no-store'");
    expect(priv).toBeGreaterThan(0);
    expect(s.indexOf('isDirectSitePrivatePath(v.path)')).toBeLessThan(s.indexOf('s-maxage='));
    expect(s.indexOf('isDirectSitePrivatePath(v.path)')).toBeGreaterThan(0);
  });
});

describe('S12 R025 shared-cache headers are limited to public content', () => {
  const all = files();
  it('only the registered files send a public or s-maxage Cache-Control', () => {
    expect(all.filter((f) => PUBLIC_HEADER.test(f.text)).map((f) => f.file).sort()).toEqual([...PUBLIC_CACHE_HEADER_FILES].sort());
  });
});

describe('S12 red-first: the scanners fail on synthetic violations', () => {
  it('finds a new cache, a person or coordinate key and a public header', () => {
    expect(cacheFields('class A { private readonly sessionCache = new Map<string, X>(); }')).toEqual(['sessionCache']);
    expect(cacheFields('class A { private plain = new Map<string, X>(); }')).toEqual([]);
    expect(PERSON_KEY.test('`${patientId}|${typeId}`')).toBe(true);
    expect(PERSON_KEY.test('`${lat}|${lng}`')).toBe(true);
    expect(PERSON_KEY.test('`${p.clinicId}|${p.clinicianId}|${typeId}`')).toBe(false);
    expect(PUBLIC_HEADER.test("res.set({ 'Cache-Control': 'public, max-age=60' })")).toBe(true);
    expect(PUBLIC_HEADER.test("res.set({ 'Cache-Control': 'no-store' })")).toBe(false);
  });
});
