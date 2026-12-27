/**
 * G01 S12-R024 / R021 follow-up (lane W463), provider-services part: the regression guard for every read of the `Provider` table.
 * Coordinator rule (26 Dec 2026): a catalogue path that counts, groups, suggests or rolls up listings applies the same organisation listing
 * opt-out (`clinic.kiorly_listing`) and the same market filter as search. Three paths missed it once; this makes a fourth fail at review time.
 * Synthetic, no database: every read of the Provider table (client calls and raw SQL) is found in the source, attributed to its method and
 * must be registered with a class. A new read fails until a reviewer classifies it. A PUBLIC_DISCOVERY path must show all three markers in its
 * own method body: LIVE status, a market, and the listing gate. The reachable-by-id public handlers must call the by-id gate.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = __dirname;
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*$/gm, '$1');
type Src = { file: string; raw: string; text: string };
const sources = (): Src[] => {
  const out: Src[] = [];
  const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (n.endsWith('.ts') && !/\.(unit|int|e2e)\.spec\.ts$/.test(n) && !n.endsWith('.d.ts')) { const raw = readFileSync(p, 'utf8'); out.push({ file: relative(SRC, p), raw, text: strip(raw) }); } } };
  walk(SRC);
  return out;
};

/** One list or aggregate read of the Provider table (primary-key lookups are covered by the by-id test below): client call (`prisma.provider.count|groupBy|findMany|findFirst|aggregate`) or raw SQL naming the table. */
const READ = /\b(?:prisma|db)\.provider\.(?:count|groupBy|findMany|findFirst|aggregate)\b|FROM\s+"Provider"/g;
const METHOD = /^ {2}(?:public\s+|private\s+|protected\s+|static\s+|async\s+)*([A-Za-z_]\w*)\s*(?:<[^>]*>)?\(/;

export type ReadSite = { file: string; method: string; hits: number; body: string };
/** Reads grouped by file and enclosing class method (or the module-level function name). */
export function readSites(files: Src[]): ReadSite[] {
  const sites = new Map<string, ReadSite>();
  for (const f of files) {
    const lines = f.text.split('\n');
    let method = '(module)';
    let start = 0;
    const bodies: Array<{ method: string; from: number; to: number }> = [];
    lines.forEach((line, i) => {
      const m = METHOD.exec(line);
      const fn = /^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_]\w*)/.exec(line);
      if (m && !/^ {2}(?:if|for|while|switch|return|catch|constructor)\b/.test(line)) { bodies.push({ method, from: start, to: i }); method = m[1]; start = i; }
      else if (fn) { bodies.push({ method, from: start, to: i }); method = fn[1]; start = i; }
    });
    bodies.push({ method, from: start, to: lines.length });
    for (const b of bodies) {
      const body = lines.slice(b.from, b.to).join('\n');
      const n = (body.match(READ) ?? []).length;
      if (!n) continue;
      const key = `${f.file}::${b.method}`;
      const prev = sites.get(key);
      sites.set(key, { file: f.file, method: b.method, hits: (prev?.hits ?? 0) + n, body: (prev?.body ?? '') + body });
    }
  }
  return [...sites.values()].sort((a, b) => `${a.file}::${a.method}`.localeCompare(`${b.file}::${b.method}`));
}

export type ReadClass = 'PUBLIC_DISCOVERY' | 'ORG_SCOPED' | 'OPS_MARKET_SCOPED' | 'ID_LOOKUP' | 'SYNC' | 'INTERNAL_UNROUTED';
/** Every read of the Provider table. Reviewed classification; a new read, a moved read or a removed read fails until this list is updated by a reviewer. */
export const READ_REGISTER: ReadonlyArray<{ file: string; method: string; cls: ReadClass; why: string }> = [
  { file: 'booking/booking.service.ts', method: 'liquidity', cls: 'OPS_MARKET_SCOPED', why: 'ops aggregate, always limited to the caller markets (empty = none)' },
  { file: 'booking/booking.service.ts', method: 'opsList', cls: 'OPS_MARKET_SCOPED', why: 'ops booking list, empty markets return nothing' },
  { file: 'booking/booking.service.ts', method: 'opsTimeline', cls: 'OPS_MARKET_SCOPED', why: 'ops timeline, the provider market must be in the caller markets' },
  { file: 'catalog/catalog.service.ts', method: 'careTypes', cls: 'PUBLIC_DISCOVERY', why: 'category tile counts' },
  { file: 'catalog/catalog.service.ts', method: 'homeDistricts', cls: 'PUBLIC_DISCOVERY', why: 'home-visit district directory' },
  { file: 'catalog/catalog.service.ts', method: 'homeGateMetric', cls: 'INTERNAL_UNROUTED', why: 'release-gate metric over all markets, no caller and no route: wiring it to a route needs the market and listing gate first' },
  { file: 'catalog/catalog.service.ts', method: 'listingHiddenTenants', cls: 'PUBLIC_DISCOVERY', why: 'the gate itself: LIVE listings of a market, then the per-organisation flag' },
  { file: 'catalog/catalog.service.ts', method: 'opsList', cls: 'OPS_MARKET_SCOPED', why: 'ops catalogue list, empty markets return nothing' },
  { file: 'catalog/catalog.service.ts', method: 'outOfCoverage', cls: 'PUBLIC_DISCOVERY', why: 'alternative providers suggested to a patient' },
  { file: 'catalog/catalog.service.ts', method: 'pushProfileViews', cls: 'SYNC', why: 'daily push of own view counters to Kiorly, by provider id' },
  { file: 'catalog/catalog.service.ts', method: 'refreshSlotIndex', cls: 'SYNC', why: 'next-slot index warmer over LIVE rows of the search filter or the whole index' },
  { file: 'catalog/catalog.service.ts', method: 'search', cls: 'PUBLIC_DISCOVERY', why: 'the search, the reference for the gate' },
  { file: 'catalog/catalog.service.ts', method: 'syncOnce', cls: 'SYNC', why: 'projection of Kiorly listings' },
  { file: 'marketplace-bridge/provider-availability.ts', method: 'providerAvailabilityHandle', cls: 'INTERNAL_UNROUTED', why: 'market open decision from own supply; returns a state, never a listing' },
  { file: 'provider-availability/provider-market.gate.ts', method: 'supply', cls: 'INTERNAL_UNROUTED', why: 'PMA supply fact for the provider-side market gate (count only, never a listing)' },
  { file: 'partner-onboarding/partner-onboarding.service.ts', method: 'runChecks', cls: 'ORG_SCOPED', why: 'own organisation only (tenantId = the applicant)' },
  { file: 'professional/profile.service.ts', method: 'providersOf', cls: 'ORG_SCOPED', why: 'rows the signed-in professional is linked to' },
  { file: 'provider-site-clinic/marketplace-clinic-backend.ts', method: 'getProvider', cls: 'ORG_SCOPED', why: 'limited to the clinics of the site target' },
  { file: 'provider-site-clinic/marketplace-clinic-backend.ts', method: 'listProviders', cls: 'ORG_SCOPED', why: 'limited to the clinics of the site target' },
  { file: 'provider-site-nursing/marketplace-nursing-backend.ts', method: 'listProviders', cls: 'ORG_SCOPED', why: 'limited to the clinics of the site target' },
  { file: 'provider-site-nursing/marketplace-nursing-backend.ts', method: 'scope', cls: 'ORG_SCOPED', why: 'limited to the provider ids of the site target' },
  { file: 'provider-site-nursing/provider-site-nursing.module.ts', method: 'onModuleInit', cls: 'ORG_SCOPED', why: 'count for the mapped clinics of one site' },
  { file: 'provider-success/provider-success.service.ts', method: 'snapshots', cls: 'OPS_MARKET_SCOPED', why: 'ops listing health read, behind the ops guard' },
  { file: 'verticals/survey.service.ts', method: 'displayName', cls: 'ORG_SCOPED', why: 'own organisation name for a survey' },
  { file: 'waitlist/waitlist.service.ts', method: 'list', cls: 'ID_LOOKUP', why: 'providers of the signed-in patient waitlist entries' },
  { file: 'widget/widget.controller.ts', method: 'config', cls: 'ORG_SCOPED', why: 'the embedding organisation own providers (widget token org)' },
];

/** The text of each Provider read statement in a body: balanced call arguments for a client call, the enclosing template literal for raw SQL. */
export function statements(body: string): string[] {
  const out: string[] = [];
  for (const m of body.matchAll(READ)) {
    const at = m.index!;
    if (m[0].startsWith('FROM')) { const s = body.lastIndexOf('`', at); const e = body.indexOf('`', at); out.push(body.slice(s, e + 1)); continue; }
    let i = body.indexOf('(', at); let depth = 0; const s = i;
    for (; i < body.length; i++) { if (body[i] === '(') depth++; else if (body[i] === ')' && --depth === 0) break; }
    out.push(body.slice(s, i + 1));
  }
  return out;
}
/** The three surfaces fixed under R024 repeat the markers in EVERY Provider read of the method (a count added later in the same method cannot skip them). */
const PER_STATEMENT = new Set(['catalog/catalog.service.ts::careTypes', 'catalog/catalog.service.ts::homeDistricts', 'catalog/catalog.service.ts::outOfCoverage']);
const hasGateToken = (s: string) => /\b(?:shown|gate|hidden)\b/.test(s);
export function statementsMissingMarkers(sites: ReadSite[]): string[] {
  const bad: string[] = [];
  for (const s of sites) {
    if (!PER_STATEMENT.has(`${s.file}::${s.method}`)) continue;
    statements(s.body).forEach((st, i) => { const miss = [!hasLive(st) && 'LIVE', !hasMarket(st) && 'market', !hasGateToken(st) && 'listing-gate'].filter(Boolean); if (miss.length) bad.push(`${s.file}::${s.method} read #${i + 1} lacks ${miss.join(', ')}`); });
  }
  return bad;
}

const hasLive = (b: string) => /status\s*:\s*'LIVE'|status\s*=\s*'LIVE'|p\.status\s*=\s*'LIVE'/.test(b);
const hasMarket = (b: string) => /\bmarket\b/.test(b);
const hasListingGate = (b: string) => /listingHiddenTenants|clinic\.kiorly_listing/.test(b);
/** Methods that are themselves the gate or build the filter that search passes in need not repeat each marker. */
const SELF_GATE = new Set(['catalog/catalog.service.ts::listingHiddenTenants']);

export function publicPathsMissingMarkers(sites: ReadSite[], register: typeof READ_REGISTER): string[] {
  const bad: string[] = [];
  for (const r of register) {
    if (r.cls !== 'PUBLIC_DISCOVERY') continue;
    const s = sites.find((x) => x.file === r.file && x.method === r.method);
    if (!s) continue;
    const missing = [!hasLive(s.body) && 'LIVE', !hasMarket(s.body) && 'market', !SELF_GATE.has(`${r.file}::${r.method}`) && !hasListingGate(s.body) && 'listing-gate'].filter(Boolean);
    if (missing.length) bad.push(`${r.file}::${r.method} lacks ${missing.join(', ')}`);
  }
  return bad;
}

describe('G01 S12 every read of the Provider table is classified; public discovery paths carry LIVE, market and the listing gate', () => {
  const all = sources();
  const sites = readSites(all);
  it('the reads found in the source equal the register: a new, moved or removed read fails until reviewed', () => {
    expect(sites.map((s) => `${s.file}::${s.method}`)).toEqual(READ_REGISTER.map((r) => `${r.file}::${r.method}`).sort());
    expect(all.length).toBeGreaterThan(300);
  });
  it('every PUBLIC_DISCOVERY method has LIVE, a market filter and the listing gate in its own body', () => {
    expect(READ_REGISTER.filter((r) => r.cls === 'PUBLIC_DISCOVERY').length).toBeGreaterThanOrEqual(5);
    expect(publicPathsMissingMarkers(sites, READ_REGISTER)).toEqual([]);
  });
  it('every Provider read inside careTypes, homeDistricts and outOfCoverage carries LIVE, the market and the listing gate on its own', () => {
    const per = sites.filter((s) => PER_STATEMENT.has(`${s.file}::${s.method}`));
    expect(per.map((s) => s.method).sort()).toEqual(['careTypes', 'homeDistricts', 'outOfCoverage']);
    expect(per.flatMap((s) => statements(s.body)).length).toBeGreaterThanOrEqual(4);
    expect(statementsMissingMarkers(sites)).toEqual([]);
  });
  it('the unrouted metric stays unrouted: no other file calls it (a route to it needs the market and listing gate first)', () => {
    const callers = all.filter((f) => f.file !== 'catalog/catalog.service.ts' && /homeGateMetric/.test(f.text)).map((f) => f.file);
    expect(callers).toEqual([]);
  });
  it('the public by-id handlers (profile, slots, view counter) call the by-id listing gate', () => {
    const svc = all.find((f) => f.file === 'catalog/catalog.service.ts')!.text;
    const ctl = all.find((f) => f.file === 'catalog/catalog.controller.ts')!.text;
    expect(svc).toMatch(/async\s+getPublicRow\s*\(/);
    for (const route of [/@Get\('providers\/:id'\)/, /@Get\('providers\/:id\/slots'\)/, /@Post\('providers\/:id\/view'\)/]) {
      const i = ctl.search(route);
      expect(i).toBeGreaterThan(-1);
      const handler = ctl.slice(i, ctl.indexOf('\n  @', i + 10) > 0 ? ctl.indexOf('\n  @', i + 10) : undefined);
      expect({ route: String(route), gated: /getPublicRow|svc\.profile\(|svc\.recordProfileView\(/.test(handler) }).toEqual({ route: String(route), gated: true });
    }
    expect(svc).toMatch(/async\s+profile\([^)]*\)\s*{\s*const p = await this\.getPublicRow\(/);
    expect(svc).toMatch(/async\s+recordProfileView\([^)]*\)[\s\S]{0,260}getPublicRow\(/);
  });
  it('red-first: the scanner catches a synthetic public path without the gate, without the market, and an unregistered read', () => {
    const mk = (body: string): Src[] => [{ file: 'x/x.service.ts', raw: body, text: body }];
    const noGate = readSites(mk("export class S {\n  async counts() {\n    return this.prisma.provider.count({ where: { status: 'LIVE', market } });\n  }\n}"));
    expect(publicPathsMissingMarkers(noGate, [{ file: 'x/x.service.ts', method: 'counts', cls: 'PUBLIC_DISCOVERY', why: 't' }])).toEqual(['x/x.service.ts::counts lacks listing-gate']);
    const noMarket = readSites(mk("export class S {\n  async counts() {\n    const hidden = await this.listingHiddenTenants();\n    return this.prisma.$queryRaw`SELECT 1 FROM \"Provider\" p WHERE p.status = 'LIVE'`;\n  }\n}"));
    expect(publicPathsMissingMarkers(noMarket, [{ file: 'x/x.service.ts', method: 'counts', cls: 'PUBLIC_DISCOVERY', why: 't' }])).toEqual(['x/x.service.ts::counts lacks market']);
    expect(noGate.map((s) => s.method)).toEqual(['counts']);
    const ok = readSites(mk("export class S {\n  async counts(market: string) {\n    const hidden = await this.listingHiddenTenants(market);\n    return this.prisma.provider.groupBy({ by: ['careType'], where: { status: 'LIVE', market } });\n  }\n}"));
    expect(publicPathsMissingMarkers(ok, [{ file: 'x/x.service.ts', method: 'counts', cls: 'PUBLIC_DISCOVERY', why: 't' }])).toEqual([]);
    const two = (second: string): ReadSite[] => [{ file: 'catalog/catalog.service.ts', method: 'careTypes', hits: 2, body: `this.prisma.provider.groupBy({ by: ['careType'], where: { status: 'LIVE', market, ...shown } }); ${second}` }];
    expect(statementsMissingMarkers(two("this.prisma.provider.count({ where: { status: 'LIVE', market, ...shown } });"))).toEqual([]);
    expect(statementsMissingMarkers(two("this.prisma.provider.count({ where: { status: 'LIVE', market } });"))).toEqual(['catalog/catalog.service.ts::careTypes read #2 lacks listing-gate']);
    expect(statementsMissingMarkers(two("this.prisma.provider.count({ where: { status: 'LIVE', ...shown } });"))).toEqual(['catalog/catalog.service.ts::careTypes read #2 lacks market']);
    expect(statements("a(); this.prisma.provider.count({ where: { status: 'LIVE', market, ...shown } }); b(); this.prisma.provider.count({ where: { status: 'LIVE', market } });")).toEqual(["({ where: { status: 'LIVE', market, ...shown } })", "({ where: { status: 'LIVE', market } })"]);
  });
});
