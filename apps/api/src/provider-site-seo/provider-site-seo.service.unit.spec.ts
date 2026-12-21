import { MemoryRegistry } from '../provider-domains/memory-registry';
import { INGRESS_HEADERS, signIngress } from '../provider-domains/resolver-core';
import { ProviderDomainsService, type Actor, type DnsProbe, type ProviderDomainsConfig, noopNotifier, noopPurger } from '../provider-domains/provider-domains.service';
import type { DnsObservation } from '../provider-domains/registry-core';
import { ProviderSiteSeoService, type SiteProjectionPort, type SeoServiceConfig } from './provider-site-seo.service';
import type { SiteProjection } from './seo-core';
import { loadSeoServiceConfig } from './provider-site-seo.config';

const SECRET = 'ingress-secret-1'; const ZONE = 'test.kiorly.example';
const NOW = new Date('2026-12-20T10:00:00Z');
const cfg = (env: 'test' | 'prod'): ProviderDomainsConfig => ({ env, platformZones: ['kiorly.example', ZONE], includedZone: ZONE, routingTarget: 'sites.edge.example', routingAddresses: ['203.0.113.10'], platformAaaa: [], caaIssuers: ['letsencrypt.org'], challengeSecret: 'cs', ingressSecrets: [SECRET], reservedHosts: new Set([ZONE, `api.${ZONE}`]), wildcardCertRef: 'wc' });
class FakeDns implements DnsProbe { txts = new Map<string, string[]>(); routes = new Map<string, DnsObservation>(); async txt(n: string) { return this.txts.get(n) ?? []; } async routing(h: string) { return this.routes.get(h) ?? { cname: [], a: [], aaaa: [], caa: [] }; } }
const A: Actor = { sub: 'a', organizationIds: ['orgA'], ops: false }; const B: Actor = { sub: 'b', organizationIds: ['orgB'], ops: false }; const OPS: Actor = { sub: 'ops', organizationIds: [], ops: true };
const hdr = (host: string, ts = Math.floor(NOW.getTime() / 1000), secret = SECRET) => ({ [INGRESS_HEADERS.host]: host, [INGRESS_HEADERS.id]: 'e1', [INGRESS_HEADERS.ts]: String(ts), [INGRESS_HEADERS.sig]: signIngress(secret, host, 'e1', ts) });

/** Projection by slug: each tenant has its own name, so any cross-tenant leak shows up as the wrong name. */
const projections: SiteProjectionPort = {
  async get(site) {
    const name = site.slug === 'clinic-demo' ? 'Dr Demo' : 'Dr Sara';
    const p: SiteProjection = { siteId: site.siteId, publicationVersion: site.publicationVersion, defaultLocale: 'ar', pages: [{ path: '', locales: ['ar', 'en'] }, { path: '/services', locales: ['ar', 'en'] }], profiles: { ar: { vertical: 'DOCTOR', name }, en: { vertical: 'DOCTOR', name } } };
    return p;
  },
};
const prodCfg: SeoServiceConfig = { env: { noindexEnvironment: false, servedLocales: ['ar', 'en'], indexableLocales: ['ar', 'en'], defaultLocale: 'ar' }, legacyMode: 'REDIRECT', edgeCacheSeconds: 300 };
const testCfg: SeoServiceConfig = { ...prodCfg, env: { ...prodCfg.env, noindexEnvironment: true } };

async function setup(c: SeoServiceConfig = prodCfg) {
  const repo = new MemoryRegistry(() => NOW); const dns = new FakeDns();
  const domains = new ProviderDomainsService(repo, cfg(c.env.noindexEnvironment ? 'test' : 'prod'), dns, noopPurger, noopNotifier, () => NOW);
  const seo = new ProviderSiteSeoService(domains, repo, projections, c);
  const a = await domains.provisionSite(A, { organizationId: 'orgA', market: 'EG', slug: 'clinic-demo', entitlement: { customDomain: 'INCLUDED', maxCustomHosts: 2 } }); await domains.setPublication(A, a.site.siteId, 'PUBLISHED');
  const b = await domains.provisionSite(B, { organizationId: 'orgB', market: 'EG', slug: 'dr-sara' }); await domains.setPublication(B, b.site.siteId, 'PUBLISHED');
  return { repo, dns, domains, seo, a, b };
}
async function activateCustom(s: Awaited<ReturnType<typeof setup>>, actor: Actor, siteId: string, host: string, obs: DnsObservation) {
  const ins = await s.domains.connectHost(actor, siteId, host);
  s.dns.txts.set(ins.challenge.name, [ins.challenge.value]); await s.domains.checkProof(actor, ins.bindingId);
  s.dns.routes.set(host, obs); await s.domains.checkRouting(actor, ins.bindingId);
  await s.domains.recordTlsIssued(OPS, ins.bindingId, { certRef: `c-${host}`, notAfter: '2027-03-01T00:00:00Z' }); await s.domains.recordProbe(OPS, ins.bindingId, true);
  await s.domains.activate(actor, ins.bindingId); return ins;
}
const CNAME: DnsObservation = { cname: ['sites.edge.example'], a: [], aaaa: [], caa: [] };

describe('D01 / D05 tenant content, metadata and cache keys never cross', () => {
  it('each tenant gets its own name, canonical and cache key; alternating requests never mix', async () => {
    const s = await setup();
    const hA = hdr(`clinic-demo.${ZONE}`); const hB = hdr(`dr-sara.${ZONE}`);
    const seen: string[] = [];
    for (let i = 0; i < 6; i++) {
      const d = await s.seo.page(i % 2 ? hB : hA, '/en/services');
      if (d.kind !== 'RENDER') throw new Error(d.kind);
      const want = i % 2 ? 'Dr Sara' : 'Dr Demo'; const wantHost = i % 2 ? `dr-sara.${ZONE}` : `clinic-demo.${ZONE}`;
      expect(d.seo.og.siteName).toBe(want); expect(d.seo.canonical).toBe(`https://${wantHost}/en/services`);
      expect(d.seo.alternates.every((a) => a.href.startsWith(`https://${wantHost}/`))).toBe(true);
      expect(JSON.stringify(d.seo.jsonLd)).not.toContain(i % 2 ? 'Dr Demo' : 'Dr Sara');
      expect(d.headers['cache-tag']).toContain(`host:${wantHost}`); seen.push(d.cacheKey);
    }
    expect(new Set(seen).size).toBe(2); // one key per tenant, stable for the same tenant
  });
  it('the cache key changes with the publication version (publish invalidates every alias)', async () => {
    const s = await setup(); const h = hdr(`clinic-demo.${ZONE}`);
    const k1 = (await s.seo.page(h, '/en')) as { cacheKey: string };
    await s.domains.setPublication(A, s.a.site.siteId, 'UNPUBLISHED'); await s.domains.setPublication(A, s.a.site.siteId, 'PUBLISHED');
    const k2 = (await s.seo.page(h, '/en')) as { cacheKey: string };
    expect(k2.cacheKey).not.toBe(k1.cacheKey);
  });
  it('unknown, reserved, unpublished, suspended and untrusted hosts render nothing and are never cached', async () => {
    const s = await setup();
    for (const [h, status] of [[hdr(`nobody.${ZONE}`), 404], [hdr(`api.${ZONE}`), 404], [{ host: `clinic-demo.${ZONE}`, 'x-forwarded-host': `clinic-demo.${ZONE}` }, 421], [hdr(`clinic-demo.${ZONE}`, 1), 421], [hdr(`clinic-demo.${ZONE}`, undefined, 'wrong'), 421]] as const) {
      const d = await s.seo.page(h, '/en'); expect(d).toMatchObject({ kind: 'NOT_SERVED', status }); expect(d.headers['cache-control']).toBe('no-store');
    }
    await s.domains.setPublication(OPS, s.a.site.siteId, 'SUSPENDED');
    expect(await s.seo.page(hdr(`clinic-demo.${ZONE}`), '/en')).toMatchObject({ kind: 'NOT_SERVED', reason: 'SITE_SUSPENDED' });
    expect((await s.seo.robots(hdr(`clinic-demo.${ZONE}`))).body).toContain('Disallow: /');
    expect((await s.seo.sitemap(hdr(`clinic-demo.${ZONE}`))).status).toBe(404);
  });
});

describe('TEST environment: noindex everywhere', () => {
  it('page, robots and sitemap all say no', async () => {
    const s = await setup(testCfg); const h = hdr(`clinic-demo.${ZONE}`);
    const d = await s.seo.page(h, '/en'); expect(d).toMatchObject({ kind: 'RENDER', headers: { 'x-robots-tag': 'noindex, nofollow' }, seo: { indexable: false, robotsMeta: 'noindex,nofollow' } });
    expect((await s.seo.robots(h)).body).toBe('# Not for indexing (alias, test, degraded or unpublished host).\nUser-agent: *\nDisallow: /\n');
    const sm = await s.seo.sitemap(h); expect(sm.status).toBe(200); expect(sm.body).not.toContain('<url>'); expect(sm.headers['x-robots-tag']).toBe('noindex');
  });
});

describe('production: canonical host indexable, alias redirects once', () => {
  it('canonical page is index,follow with its own sitemap; the alias redirects (302) and has no sitemap or robots allow', async () => {
    const s = await setup(); const canon = `clinic-demo.${ZONE}`;
    expect(await s.seo.page(hdr(canon), '/en/services')).toMatchObject({ kind: 'RENDER', seo: { indexable: true }, headers: { 'cache-control': expect.stringContaining('s-maxage=300') } });
    const sm = await s.seo.sitemap(hdr(canon)); expect(sm.body).toContain(`<loc>https://${canon}/en/services</loc>`);
    await activateCustom(s, A, s.a.site.siteId, 'clinic-demo.example.org', CNAME);
    // the included host stays primary: the custom host is an alias
    const aliasHdr = hdr('clinic-demo.example.org');
    const red = await s.seo.page(aliasHdr, '/services/', { token: 'zzz', utm_source: 'qr' });
    expect(red).toMatchObject({ kind: 'REDIRECT', status: 302, location: `https://${canon}/ar/services?utm_source=qr`, headers: { 'cache-control': 'no-store' } });
    expect((await s.seo.sitemap(aliasHdr)).status).toBe(404);
    expect((await s.seo.robots(aliasHdr)).body).toContain('Disallow: /\n');
  });
  it('after the custom host becomes primary the included host is the alias, still one hop, still no chain', async () => {
    const s = await setup(); const ins = await activateCustom(s, A, s.a.site.siteId, 'clinic-demo.example.org', CNAME);
    await s.domains.setPrimary(A, s.a.site.siteId, ins.bindingId);
    const d = await s.seo.page(hdr(`clinic-demo.${ZONE}`), '/en/services');
    expect(d).toMatchObject({ kind: 'REDIRECT', status: 302, location: 'https://clinic-demo.example.org/en/services' });
    const final = await s.seo.page(hdr('clinic-demo.example.org'), '/en/services'); expect(final).toMatchObject({ kind: 'RENDER', seo: { canonical: 'https://clinic-demo.example.org/en/services' } });
  });
  it('a renamed slug redirects temporarily to the current primary (no stale canonical)', async () => {
    const s = await setup();
    await s.domains.renameSlug(A, s.a.site.siteId, 'clinic-demo-heart');
    expect(await s.seo.page(hdr(`clinic-demo.${ZONE}`), '/en')).toMatchObject({ kind: 'REDIRECT', status: 302, location: `https://clinic-demo-heart.${ZONE}/en` });
    expect(await s.seo.page(hdr(`clinic-demo-heart.${ZONE}`), '/en')).toMatchObject({ kind: 'RENDER', seo: { canonical: `https://clinic-demo-heart.${ZONE}/en` } });
  });
  it('private paths pass through noindex and are never language-redirected; unknown pages 404', async () => {
    const s = await setup(); const h = hdr(`clinic-demo.${ZONE}`);
    expect(await s.seo.page(h, '/checkout/abc')).toMatchObject({ kind: 'PRIVATE', headers: { 'x-robots-tag': 'noindex, nofollow', 'cache-control': 'private, no-store' } });
    expect(await s.seo.page(h, '/en/nope')).toMatchObject({ kind: 'NOT_FOUND', reason: 'PAGE_NOT_PUBLISHED' });
    expect(await s.seo.page(h, '/en/../x')).toMatchObject({ kind: 'NOT_FOUND', reason: 'DOT_SEGMENT' });
  });
});

describe('legacy portal links (D06)', () => {
  it('maps /p/:slug by registry site to the current primary host; mode OFF leaves it alone; unpublished leaves it alone', async () => {
    const s = await setup();
    expect(await s.seo.legacy('/p/clinic-demo', { claim: 'x' })).toEqual({ kind: 'REDIRECT', status: 302, reason: 'LEGACY_PORTAL', location: `https://clinic-demo.${ZONE}/ar` });
    expect(await s.seo.legacy('/en/b/dr-sara/services', {})).toMatchObject({ location: `https://dr-sara.${ZONE}/en/services` });
    expect(await s.seo.legacy('/p/nobody-here', {})).toEqual({ kind: 'NONE' });
    expect(await s.seo.legacy('/pay/abcdef', {})).toEqual({ kind: 'NONE' });
    const off = new ProviderSiteSeoService(s.domains, s.repo, projections, { ...prodCfg, legacyMode: 'OFF' });
    expect(await off.legacy('/p/clinic-demo', {})).toEqual({ kind: 'NONE' });
    await s.domains.setPublication(A, s.a.site.siteId, 'UNPUBLISHED');
    expect(await s.seo.legacy('/p/clinic-demo', {})).toEqual({ kind: 'NONE' });
  });
});

describe('configuration', () => {
  it('defaults are safe: TEST noindex, ar/en, legacy OFF', () => {
    expect(loadSeoServiceConfig({})).toMatchObject({ env: { noindexEnvironment: true, servedLocales: ['ar', 'en'], indexableLocales: ['ar', 'en'] }, legacyMode: 'OFF', edgeCacheSeconds: 300 });
    expect(loadSeoServiceConfig({ SITE_ENVIRONMENT: 'production', SITE_SERVED_LOCALES: 'fr,es', PROVIDER_SITE_LEGACY_REDIRECTS: 'REDIRECT', PROVIDER_SITE_EDGE_CACHE_SECONDS: '60' })).toMatchObject({ env: { noindexEnvironment: false, servedLocales: ['ar', 'en', 'fr', 'es'] }, legacyMode: 'REDIRECT', edgeCacheSeconds: 60 });
    expect(loadSeoServiceConfig({ PROVIDER_SITE_EDGE_CACHE_SECONDS: '999999' }).edgeCacheSeconds).toBe(300);
  });
});
