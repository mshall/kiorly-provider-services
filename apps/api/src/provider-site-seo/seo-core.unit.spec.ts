import {
  alternatesFor, buildPageSeo, buildRobotsTxt, buildSiteSitemap, buildStructuredData, marketplaceIndependent, normalizeSitePath, pageIndexability, parseLegacyPath, planDirectRedirect, planLegacyRedirect,
  type PublicProfile, type SeoEnvironment, type SiteProjection, type SiteServe, VERTICALS,
} from './seo-core';

const PROD: SeoEnvironment = { noindexEnvironment: false, servedLocales: ['ar', 'en', 'fr', 'es'], indexableLocales: ['ar', 'en'], defaultLocale: 'ar' };
const TEST: SeoEnvironment = { ...PROD, noindexEnvironment: true };
const serve = (o: Partial<SiteServe> = {}): SiteServe => ({ kind: 'SERVE', host: 'clinic-demo.kiorly.example', canonicalHost: 'clinic-demo.kiorly.example', isCanonical: true, action: 'RENDER', siteId: 's1', organizationId: 'o1', market: 'EG', branchId: null, publicationVersion: 3, bindingId: 'b1', degraded: false, indexable: true, ...o });
const PROFILE: PublicProfile = { vertical: 'DOCTOR', name: 'Dr Demo', description: 'Cardiology', logoUrl: 'https://cdn.example/logo.png', telephone: '+20 100 000 0000', address: { city: 'Cairo', country: 'EG' }, openingHours: [{ days: ['Monday', 'Tuesday'], opens: '09:00', closes: '17:00' }], sameAs: ['https://example.org/dr', 'javascript:alert(1)', 'http://insecure.example'] };
const PROJ: SiteProjection = {
  siteId: 's1', publicationVersion: 3, defaultLocale: 'ar',
  pages: [{ path: '', locales: ['ar', 'en', 'fr'], lastmod: '2026-12-01T00:00:00Z' }, { path: '/services', locales: ['ar', 'en'] }, { path: '/draft-thing', locales: ['ar'], noindex: true }, { path: '/checkout', locales: ['ar'] }],
  profiles: { ar: { ...PROFILE, name: 'د. أحمد' }, en: PROFILE, fr: { ...PROFILE, name: 'Dr Demo FR' } },
};

describe('normalizeSitePath', () => {
  it('lowercases, collapses slashes and trailing slash', () => { expect(normalizeSitePath('/AR//Services/')).toMatchObject({ ok: true, path: '/ar/services', changed: true }); expect(normalizeSitePath('/')).toMatchObject({ ok: true, path: '/', changed: false }); });
  it.each([['//evil.example', 'SCHEME_OR_AUTHORITY'], ['', 'EMPTY'], ['ar', 'NOT_ABSOLUTE'], ['/a\\b', 'BACKSLASH'], ['/a/%2f/b', 'ENCODED_SEPARATOR'], ['/a/../b', 'DOT_SEGMENT'], ['/a/%2e%2e/b', 'DOT_SEGMENT'], ['/a%00', 'CONTROL_CHARS'], ['/%E0%A4%A', 'BAD_ENCODING'], ['/' + 'a'.repeat(600), 'TOO_LONG']])('refuses %j', (p, why) => {
    expect(normalizeSitePath(p)).toMatchObject({ ok: false, reason: why });
  });
});

describe('D10 indexability: TEST, alias, draft, private, locale', () => {
  const page = { path: '/services' };
  it('canonical published production page in an indexable locale is indexable', () => expect(pageIndexability(serve(), PROD, 'en', page)).toEqual({ indexable: true, reasons: [] }));
  it('TEST is never indexable', () => expect(pageIndexability(serve(), TEST, 'en', page).reasons).toContain('NON_PRODUCTION'));
  it('an alias host, a degraded host, a noindex page and a private path are each refused', () => {
    expect(pageIndexability(serve({ isCanonical: false, action: 'REDIRECT_TEMPORARY', indexable: false }), PROD, 'en', page).reasons).toContain('NOT_CANONICAL_HOST');
    expect(pageIndexability(serve({ degraded: true, indexable: false }), PROD, 'en', page).reasons).toContain('DEGRADED_HOST');
    expect(pageIndexability(serve(), PROD, 'en', { path: '/x', noindex: true }).reasons).toContain('PAGE_NOINDEX');
    expect(pageIndexability(serve(), PROD, 'en', { path: '/checkout' }).reasons).toContain('PRIVATE_PATH');
    expect(pageIndexability(serve(), PROD, 'en', null).reasons).toContain('NOT_PUBLISHED');
  });
  it('fr and es are served but noindex until signed off', () => expect(pageIndexability(serve(), PROD, 'fr', page).reasons).toEqual(['LOCALE_NOT_INDEXABLE']));
});

describe('canonical and hreflang', () => {
  it('canonical is on the registry canonical host, never the request host', () => {
    const r = serve({ host: 'www.clinic-demo.example', isCanonical: false, indexable: false, action: 'REDIRECT_TEMPORARY' });
    const seo = buildPageSeo(r, PROD, PROJ, 'en', '/services')!;
    expect(seo.canonical).toBe('https://clinic-demo.kiorly.example/en/services');
    expect(seo.alternates.every((a) => a.href.startsWith('https://clinic-demo.kiorly.example/'))).toBe(true);
    expect(seo.indexable).toBe(false);
  });
  it('alternates list only indexable locales that really have the page, self reference always, x-default on the site default', () => {
    expect(alternatesFor('h.example', { path: '', locales: ['ar', 'en', 'fr'] }, 'en', PROD, 'ar')).toEqual([{ hreflang: 'ar', href: 'https://h.example/ar' }, { hreflang: 'en', href: 'https://h.example/en' }, { hreflang: 'x-default', href: 'https://h.example/ar' }]);
    // a noindex fr page names itself, but does not advertise es
    expect(alternatesFor('h.example', { path: '/services', locales: ['ar', 'en', 'fr'] }, 'fr', PROD, 'ar').map((a) => a.hreflang)).toEqual(['ar', 'en', 'fr', 'x-default']);
    // a page that exists only in Arabic has no en alternate (no dead alternates)
    expect(alternatesFor('h.example', { path: '/draft-thing', locales: ['ar'] }, 'ar', PROD, 'ar').map((a) => a.hreflang)).toEqual(['ar', 'x-default']);
  });
  it('all four locales are offered once fr and es are indexable', () => {
    const all: SeoEnvironment = { ...PROD, indexableLocales: ['ar', 'en', 'fr', 'es'] };
    expect(alternatesFor('h.example', { path: '', locales: ['ar', 'en', 'fr', 'es'] }, 'es', all, 'ar').map((a) => a.hreflang)).toEqual(['ar', 'en', 'fr', 'es', 'x-default']);
  });
  it('unknown page, locale without the page, and unserved locale give no model', () => {
    expect(buildPageSeo(serve(), PROD, PROJ, 'en', '/nope')).toBeNull();
    expect(buildPageSeo(serve(), PROD, PROJ, 'es', '/')).toBeNull();
    expect(buildPageSeo(serve(), { ...PROD, servedLocales: ['ar', 'en'] }, PROJ, 'fr', '/')).toBeNull();
  });
  it('RTL for Arabic, social preview and noindex header on TEST', () => {
    const ar = buildPageSeo(serve(), TEST, PROJ, 'ar', '/')!;
    expect(ar).toMatchObject({ dir: 'rtl', robotsMeta: 'noindex,nofollow', xRobotsTag: 'noindex, nofollow', og: { locale: 'ar_EG', url: 'https://clinic-demo.kiorly.example/ar', siteName: 'د. أحمد', image: 'https://cdn.example/logo.png' } });
    expect(buildPageSeo(serve(), PROD, PROJ, 'en', '/')!).toMatchObject({ dir: 'ltr', xRobotsTag: null, robotsMeta: expect.stringContaining('index,follow') });
  });
  it('the Marketplace profile stays an independent document', () => {
    const seo = buildPageSeo(serve(), PROD, PROJ, 'en', '/')!;
    expect(marketplaceIndependent(seo.canonical, 'https://kiorly.example/en/eg/doctors/clinic-demo', seo.alternates)).toBe(true);
    expect(marketplaceIndependent(seo.canonical, seo.canonical, seo.alternates)).toBe(false);
    expect(marketplaceIndependent(seo.canonical, 'https://kiorly.example/x', [{ hreflang: 'en', href: 'https://kiorly.example/en/x' }])).toBe(false);
  });
});

describe('structured data', () => {
  it('uses the allowlist only, https links only, no ratings', () => {
    const [org, site] = buildStructuredData(PROFILE, 'u', 'en', '/', 'h.example') as Array<Record<string, unknown>>;
    expect(org).toMatchObject({ '@type': 'Physician', name: 'Dr Demo', url: 'https://h.example/en', telephone: '+20 100 000 0000', sameAs: ['https://example.org/dr'] });
    expect(JSON.stringify(org)).not.toMatch(/aggregateRating|review|javascript:|http:\/\//);
    expect(site).toMatchObject({ '@type': 'WebSite' });
  });
  it('maps every vertical to a schema.org type and adds a breadcrumb on inner pages', () => {
    for (const v of VERTICALS) expect((buildStructuredData({ ...PROFILE, vertical: v }, 'u', 'en', '/', 'h.example')[0] as { '@type': string })['@type']).toMatch(/^(Physician|MedicalClinic|Dentist|Pharmacy|DiagnosticLab|MedicalBusiness)$/);
    expect(buildStructuredData(PROFILE, 'https://h.example/en/services', 'en', '/services', 'h.example')[1]).toMatchObject({ '@type': 'BreadcrumbList' });
  });
  it('drops bad phone, bad geo and malformed hours', () => {
    const [o] = buildStructuredData({ ...PROFILE, telephone: '<script>', geo: { lat: 200, lng: 0 }, openingHours: [{ days: ['Monday'], opens: '9am', closes: '5pm' }] }, 'u', 'en', '/', 'h.example') as Array<Record<string, unknown>>;
    expect(o).not.toHaveProperty('telephone'); expect(o).not.toHaveProperty('geo'); expect(o).not.toHaveProperty('openingHoursSpecification');
  });
});

describe('robots.txt and sitemap.xml', () => {
  it('production canonical host allows crawling and points at its own sitemap', () => {
    const t = buildRobotsTxt(serve(), PROD);
    expect(t).toContain('Sitemap: https://clinic-demo.kiorly.example/sitemap.xml'); expect(t).toContain('Allow: /ar/'); expect(t).toContain('Disallow: /checkout/'); expect(t).not.toContain('Allow: /fr/');
  });
  it.each([['TEST', serve(), TEST], ['alias', serve({ isCanonical: false, indexable: false, action: 'REDIRECT_TEMPORARY' }), PROD], ['degraded', serve({ degraded: true, indexable: false }), PROD], ['unknown', null, PROD]])('%s blocks everything', (_n, r, env) => {
    expect(buildRobotsTxt(r as SiteServe | null, env as SeoEnvironment)).toContain('Disallow: /\n');
  });
  it('sitemap lists only indexable pages in indexable locales, each with alternates', () => {
    const xml = buildSiteSitemap(serve(), PROD, PROJ)!;
    expect(xml).toContain('<loc>https://clinic-demo.kiorly.example/ar</loc>'); expect(xml).toContain('<loc>https://clinic-demo.kiorly.example/en/services</loc>');
    expect(xml).toContain('hreflang="x-default"');
    expect(xml).not.toContain('/fr'); expect(xml).not.toContain('draft-thing'); expect(xml).not.toContain('checkout');
  });
  it('TEST gets an empty urlset, an alias gets none', () => {
    expect(buildSiteSitemap(serve(), TEST, PROJ)).not.toContain('<url>');
    expect(buildSiteSitemap(serve({ isCanonical: false, indexable: false, action: 'REDIRECT_TEMPORARY' }), PROD, PROJ)).toBeNull();
  });
});

describe('redirects: one hop, safe, temporary across hosts', () => {
  const alias = serve({ host: 'clinic-demo.example', isCanonical: false, action: 'REDIRECT_TEMPORARY', indexable: false });
  it('alias to canonical keeps path, drops sensitive query, is 302', () => {
    expect(planDirectRedirect(alias, '/en/services', { utm_source: 'qr', token: 'secret', claim_token: 'c', s: 'x' }, PROD, 'ar')).toEqual({ kind: 'REDIRECT', status: 302, reason: 'ALIAS', location: 'https://clinic-demo.kiorly.example/en/services?s=x&utm_source=qr' });
  });
  it('alias + missing locale + messy path is ONE hop', () => {
    expect(planDirectRedirect(alias, '/Services/', {}, PROD, 'ar')).toEqual({ kind: 'REDIRECT', status: 302, reason: 'ALIAS_AND_PATH', location: 'https://clinic-demo.kiorly.example/ar/services' });
  });
  it('canonical host: normalisation is 301 same host, language choice is 302, a normal URL is left alone', () => {
    expect(planDirectRedirect(serve(), '/EN/Services/', {}, PROD, 'ar')).toMatchObject({ status: 301, reason: 'NORMALIZE_PATH', location: 'https://clinic-demo.kiorly.example/en/services' });
    expect(planDirectRedirect(serve(), '/', {}, PROD, 'en')).toMatchObject({ status: 302, reason: 'ADD_LOCALE', location: 'https://clinic-demo.kiorly.example/en' });
    expect(planDirectRedirect(serve(), '/en/services', {}, PROD, 'ar')).toEqual({ kind: 'NONE' });
  });
  it('never loops: the target of every redirect plans to NONE', () => {
    for (const p of ['/', '/Services/', '/en//x/', '/ar/', '/FR/a']) {
      const plan = planDirectRedirect(serve(), p, {}, PROD, 'ar');
      if (plan.kind === 'REDIRECT') expect(planDirectRedirect(serve(), new URL(plan.location).pathname, {}, PROD, 'ar')).toEqual({ kind: 'NONE' });
    }
  });
  it('unserved language, hostile paths and private paths on an alias are 404, never a redirect to attacker input', () => {
    expect(planDirectRedirect(serve(), '/fr/x', {}, { ...PROD, servedLocales: ['ar', 'en'] }, 'ar')).toMatchObject({ kind: 'NOT_FOUND' });
    for (const p of ['//evil.example', '/\\evil.example', '/%2f%2fevil.example', '/../etc', 'https://evil.example/']) expect(planDirectRedirect(alias, p, {}, PROD, 'ar')).toMatchObject({ kind: 'NOT_FOUND' });
    expect(planDirectRedirect(alias, '/checkout/abc', { token: 't' }, PROD, 'ar')).toEqual({ kind: 'NOT_FOUND', reason: 'PRIVATE_PATH_ON_ALIAS' });
    expect(planDirectRedirect(serve(), '/checkout/abc', { token: 't' }, PROD, 'ar')).toEqual({ kind: 'NONE' });
  });
});

describe('legacy portal links', () => {
  const T = { canonicalHost: 'clinic-demo.kiorly.example', defaultLocale: 'ar' as const, published: true, legacyMode: 'REDIRECT' as const };
  it('parses /p /b /s and refuses token paths', () => {
    expect(parseLegacyPath('/p/clinic-demo')).toEqual({ kind: 'p', slug: 'clinic-demo', rest: '' });
    expect(parseLegacyPath('/en/b/clinic-demo/services')).toEqual({ kind: 'b', slug: 'clinic-demo', rest: '/services' });
    for (const p of ['/pay/abc', '/q/abc', '/r/tok', '/f/tok', '/p/x']) expect(parseLegacyPath(p)).toBeNull();
  });
  it('is a temporary redirect to the canonical host, keeps language and one public sub-page, drops tokens', () => {
    expect(planLegacyRedirect('/en/p/clinic-demo/services', { claim: 'x', utm_campaign: 'qr1' }, T, PROD)).toEqual({ kind: 'REDIRECT', status: 302, reason: 'LEGACY_PORTAL', location: 'https://clinic-demo.kiorly.example/en/services?utm_campaign=qr1' });
    expect(planLegacyRedirect('/p/clinic-demo/pay/xyz', {}, T, PROD)).toMatchObject({ location: 'https://clinic-demo.kiorly.example/ar' });
  });
  it('mode OFF, unpublished or unknown site leaves the legacy page where it is', () => {
    expect(planLegacyRedirect('/p/clinic-demo', {}, { ...T, legacyMode: 'OFF' }, PROD)).toEqual({ kind: 'NONE' });
    expect(planLegacyRedirect('/p/clinic-demo', {}, { ...T, published: false }, PROD)).toEqual({ kind: 'NONE' });
    expect(planLegacyRedirect('/p/clinic-demo', {}, null, PROD)).toEqual({ kind: 'NONE' });
  });
});
