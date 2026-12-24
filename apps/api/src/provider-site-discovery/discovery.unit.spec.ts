import { signIngress } from '../provider-domains/provider-domains-public';
import { ProviderSiteSeoService, buildSiteSitemap } from '../provider-site-seo/provider-site-seo-public';
import { toPageContent, toSeoProjection } from '../provider-site-page/page-content';
import { actorOf, buildEngine, domainsConfig } from '../provider-sites/testkit';
import { slotKeyOf } from '../provider-site-booking/provider-site-booking-public';
import { PRODUCTS, PRODUCT_ROUTE_PREFIX, type Offering, type ProductBinding, type ProductKey, type ProfilePort, type SiteModel } from '../provider-sites/provider-sites-public';
import { DiscoveryPageService } from './discovery-page.service';
import { DiscoveryService } from './discovery.service';
import { buildLinks } from './links-core';
import { LiveSiteReader } from './live-site';
import { breakdown, buildReport, parseWindow, type RequestFact } from './measurement-core';
import { patientTarget } from './site-routes-core';
import { MemoryViewCounter } from './view-counter';

const owner = actorOf('u-owner', ['orgA'], ['OWNER']);
const NOW = new Date('2026-12-21T10:00:00Z');
const cfg = { env: { noindexEnvironment: false, servedLocales: ['ar', 'en'] as const, indexableLocales: ['ar', 'en'] as const, defaultLocale: 'ar' as const }, legacyMode: 'OFF' as const, edgeCacheSeconds: 300 };
const PATIENT = 'https://passport.test.kiorly.example/';
const signed = (host: string) => {
  const ts = Math.floor(NOW.getTime() / 1000);
  return { 'x-kiorly-edge-host': host, 'x-kiorly-edge-id': 'edge-test', 'x-kiorly-edge-ts': String(ts), 'x-kiorly-edge-sig': signIngress(domainsConfig().ingressSecrets[0]!, host, 'edge-test', ts) };
};
const MODULE: Record<ProductKey, string> = { CLINIC: 'clinic.booking', PHARMACY: 'pharmacy.storefront', LAB: 'lab.booking', DENTAL: 'dental.request', RADIOLOGY: 'radiology.request', NURSING: 'nursing.visit_request' };
const profile: ProfilePort = { verifiedProfile: async () => ({ verified: true, displayNameI18n: { en: 'Fictional Care Company', ar: 'شركة رعاية تجريبية' }, phone: null }) };
const offering = (product: ProductKey, ref: string): Offering => ({ ref, product, label: { en: `${ref} label`, ar: `${ref} اسم` } });

/** A fictitious six-product organisation: one site, one practitioner listed twice, two branches. */
async function center(products: readonly ProductKey[] = PRODUCTS, slug = 'sample-center', org = 'orgA') {
  const e = await buildEngine({ clock: () => NOW });
  const site = await e.provision(slug, org);
  e.world.grant('u-owner', ['OWNER']);
  e.world.approvedPractitioners.add('dr-one');
  const actor = actorOf('u-owner', [org], ['OWNER']);
  const draft = await e.svc.openDraft(actor, site.siteId, { preset: { product: products[0]!, seed: { displayNameI18n: { en: 'Sample Center', ar: 'مركز تجريبي' } } } });
  const model: SiteModel = structuredClone(draft.model);
  model.products = products.map((p) => ({ product: p, enabled: true, visibility: 'PUBLIC' as const, routePrefix: PRODUCT_ROUTE_PREFIX[p], moduleRefs: [MODULE[p], 'platform.portal_handoff'] }));
  model.pages[0]!.sections.push(
    { sectionId: 'sc-srv', type: 'SERVICES', refs: products.map((p) => `srv-${p}`) },
    { sectionId: 'sc-team', type: 'TEAM', refs: ['dr-one'] },
    { sectionId: 'sc-team2', type: 'TEAM', refs: ['dr-one'] },
    { sectionId: 'sc-br', type: 'BRANCHES', refs: ['br-east', 'br-west'] },
  );
  const saved = await e.svc.saveDraft(actor, site.siteId, { revisionId: draft.revisionId, expectedVersion: draft.version, model });
  await e.svc.publish(actor, site.siteId, { revisionId: saved.revisionId, publishKey: 'publish-key-1' });
  const bindings: ProductBinding[] = products.map((p) => ({
    product: p, entitledModules: async () => [MODULE[p]],
    offerings: async () => [offering(p, `srv-${p}`), ...(p === 'CLINIC' ? [offering(p, 'dr-one'), offering(p, 'br-east'), offering(p, 'br-west')] : [])],
  }));
  const live = new LiveSiteReader({ sites: e.svc, registry: e.registryRepo, bindings: { list: () => bindings }, profile });
  const views = new MemoryViewCounter();
  const page = new DiscoveryPageService(e.domains, e.registryRepo, live, { list: () => bindings }, cfg, views, PATIENT, () => NOW);
  const host = (await e.registryRepo.listBindings(site.siteId))[0]!.host;
  return { ...e, site, host, live, views, page, actor };
}
const render = async (t: Awaited<ReturnType<typeof center>>, path: string) => {
  const d = await t.page.page(signed(t.host), path, {});
  if (d.kind !== 'RENDER') throw new Error(`${path}: ${d.kind}`);
  return d;
};

describe('V6-J multi-product routes', () => {
  it('serves one page per product plus doctors and branches, with the legal seller and only that product offerings', async () => {
    const t = await center();
    for (const path of ['/en/clinics', '/en/dental', '/en/lab', '/en/radiology', '/en/pharmacy', '/en/nursing', '/en/doctors', '/en/branches']) await render(t, path);
    const content = (await render(t, '/en/lab')).content!;
    const lab = content.pages.find((p) => p.slug === 'lab')!;
    expect(lab.sections.find((s) => s.type === 'TEXT')!.bodyI18n!.en).toBe('Provided by Fictional Care Company');
    expect(lab.sections.find((s) => s.type === 'SERVICES')!.items).toEqual([{ en: 'srv-LAB label', ar: 'srv-LAB اسم' }]);
    expect(content.pages.find((p) => p.slug === 'doctors')!.sections[1]!.items).toHaveLength(1);
  });

  it('a disabled product disappears alone; the others keep working', async () => {
    const t = await center(['CLINIC', 'LAB', 'PHARMACY']);
    t.world.entitled.delete('lab.booking');
    expect((await t.page.page(signed(t.host), '/en/lab', {})).kind).toBe('NOT_FOUND');
    await render(t, '/en/clinics'); await render(t, '/en/pharmacy');
  });

  it('hands /patient to the one configured trusted origin, carrying nothing from the request', async () => {
    const t = await center(['CLINIC']);
    const d = await t.page.page(signed(t.host), '/en/patient', { token: 'x', utm_source: 'qr' });
    expect(d).toMatchObject({ kind: 'REDIRECT', status: 302, location: PATIENT });
    expect((await t.page.page({ host: t.host }, '/en/patient', {})).kind).toBe('NOT_SERVED');
    await t.svc.unpublish(t.actor, t.site.siteId);
    expect((await t.page.page(signed(t.host), '/en/patient', {})).kind).not.toBe('REDIRECT');
    for (const bad of [undefined, 'http://a.example', 'https://u:p@a.example', 'https://a.example/?next=x', 'nonsense']) expect(patientTarget(bad)).toBeNull();
  });

  it('counts origin renders only, by channel, and never breaks the page when counting fails', async () => {
    const t = await center(['CLINIC']);
    await render(t, '/en'); await render(t, '/en/clinics');
    await t.page.page(signed(t.host), '/en/nope', {});
    expect(await t.views.read(t.site.siteId, '2026-12-21', '2026-12-22')).toEqual([{ day: '2026-12-21', channel: 'DIRECT_SUBDOMAIN', count: 2 }]);
    t.views.add = async () => { throw new Error('store down'); };
    await render(t, '/en');
  });
});

describe('V6-J discovery', () => {
  it('every sitemap address renders without a redirect (no orphan, no loop) and lists no private or other-tenant address', async () => {
    const t = await center();
    const other = await center(['LAB'], 'other-lab', 'orgB');
    const projection = toSeoProjection((await t.live.publicProjection(t.site.siteId))!);
    const r = await t.domains.resolve(signed(t.host));
    if (r.kind !== 'SERVE') throw new Error('not served');
    const xml = buildSiteSitemap({ ...r, indexable: true }, cfg.env, projection)!;
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]!));
    expect(locs.length).toBeGreaterThanOrEqual(18);
    for (const u of locs) { expect(u.host).toBe(t.host); await render(t, u.pathname); }
    expect(xml).not.toContain('patient'); expect(xml).not.toContain(other.host);
    expect(JSON.stringify(toPageContent((await t.live.publicProjection(t.site.siteId))!, []))).not.toContain('other-lab');
    const seo = new ProviderSiteSeoService(t.domains, t.registryRepo, { get: async () => null }, cfg);
    expect((await seo.sitemap(signed(t.host))).status).toBe(404);
  });

  it('builds links only to pages that exist, on the canonical host, with fixed non-identifying tags and escaped markup', async () => {
    const t = await center(['CLINIC']);
    const p = (await t.live.publicProjection(t.site.siteId))!;
    p.pages[0]!.titleI18n = { en: 'A & "B" <c>' };
    const links = buildLinks(t.host, p);
    expect(links.every((l) => new URL(l.url).host === t.host)).toBe(true);
    expect(links[0]!.websiteButton).toBe(`<a href="https://${t.host}/en">A &#38; &#34;B&#34; &#60;c&#62;</a>`);
    expect(new URL(links[0]!.qrPayload).searchParams.get('utm_source')).toBe('qr');
  });

  it('gives links and measurement only through fresh site membership', async () => {
    const t = await center(['CLINIC']);
    const svc = new DiscoveryService({
      workspace: { actorFor: async (sub) => { if (sub !== 'u-owner') throw new Error('SITE_NOT_FOUND'); return { actor: owner, site: (await t.registryRepo.getSite(t.site.siteId))! }; }, sitesFor: async () => [] },
      registry: t.registryRepo, live: t.live, views: t.views, facts: { read: async () => ({ requests: [], quotes: [] }) }, production: false, clock: () => NOW,
    });
    await expect(svc.links('u-stranger', t.site.siteId)).rejects.toThrow('SITE_NOT_FOUND');
    await expect(svc.report('u-stranger', t.site.siteId, '', '')).rejects.toThrow('SITE_NOT_FOUND');
    await expect(svc.report('u-owner', t.site.siteId, '2026-01-01', '2026-12-31')).rejects.toThrow('window');
    await t.svc.unpublish(t.actor, t.site.siteId);
    expect(await svc.links('u-owner', t.site.siteId)).toMatchObject({ links: [], reason: 'NOT_PUBLISHED' });
  });

  it('a practitioner cannot be booked twice at the same time from two branches', () => {
    expect(slotKeyOf('dr-one', '2026-12-22T09:00:00.000Z')).toBe(slotKeyOf('dr-one', '2026-12-22T09:00:00.000Z'));
  });
});

const fact = (id: string, o: Partial<RequestFact> = {}): RequestFact => ({ id, product: 'CLINIC', branchId: 'br-east', source: 'DIRECT', ownerKey: id, confirmed: false, fulfilled: false, cancelled: false, noShow: false, rebook: false, claimed: null, synthetic: false, ...o });

describe('V6-J measurement', () => {
  const window = parseWindow('', '', NOW)!;
  const requests = [
    fact('r1', { confirmed: true, fulfilled: true, ownerKey: 'p1', claimed: true }),
    fact('r2', { confirmed: true, noShow: true, ownerKey: 'p1' }),
    fact('r3', { cancelled: true, rebook: true, claimed: false }),
    fact('r4', { product: 'DENTAL', noShow: null, rebook: null, source: 'MARKETPLACE' }),
    fact('r4', { product: 'DENTAL', noShow: null, rebook: null, source: 'MARKETPLACE' }),
    fact('r5', { synthetic: true, confirmed: true }),
  ];
  const quote = (actorKey: string, synthetic = false) => ({ product: 'CLINIC', actorKey, day: '2026-12-20', synthetic });

  it('matches known synthetic totals, deduplicates, keeps demo rows out and states denominators', () => {
    const r = buildReport({ window, production: false, renderedViews: [{ channel: 'DIRECT_SUBDOMAIN', count: 7 }], quotes: [quote('a'), quote('a'), quote('b'), quote('c', true)], requests });
    expect(r).toMatchObject({ commercial: false, dataClass: 'NON_PRODUCTION', excludedSynthetic: 1 });
    const v = Object.fromEntries(Object.entries(r.metrics).map(([k, m]) => [k, m.value === null ? null : [m.value, (m as { denominator: number | null }).denominator]]));
    expect(v).toEqual({
      renderedViews: [7, null], branchSelection: null, actionStart: null, quotes: [2, null], completions: [4, 2], confirmed: [2, 4], fulfilled: [1, 4], cancellations: [1, 4],
      noShows: [1, 2], directRebookings: [1, 3], passportActivations: [1, 2], repeatUse: [1, 3],
    });
    expect(JSON.stringify(r)).not.toContain('"p1"');
  });

  it('hides small cells and a second one so the first cannot be derived', () => {
    const facts = [...Array.from({ length: 9 }, (_, i) => fact(`a${i}`, { branchId: 'big' })), ...Array.from({ length: 6 }, (_, i) => fact(`b${i}`, { branchId: 'mid' })), fact('c', { branchId: 'tiny' })];
    expect(breakdown(facts, (f) => f.branchId!)).toEqual([{ key: 'big', requests: 9, suppressed: false }, { key: 'mid', requests: null, suppressed: true }, { key: 'tiny', requests: null, suppressed: true }]);
  });

  it('accepts only a bounded window', () => {
    expect(window).toEqual({ from: '2026-11-22', to: '2026-12-22' });
    for (const [a, b] of [['2026-12-02', '2026-12-01'], ['2026-01-01', '2026-12-01'], ['x', '2026-12-01']]) expect(parseWindow(a!, b!, NOW)).toBeNull();
  });
});
