import { PRODUCTS, PRODUCT_ROUTE_PREFIX, RESERVED_PATH_SEGMENTS, checkPublishContext, contentHash, diffModels, presetModel, projectPublic, validateSiteModel, contrast, type SiteModel } from './site-model';

const seed = { organizationId: 'orgA', displayNameI18n: { en: 'Sample Clinic', ar: 'عيادة تجريبية' }, phone: '+201000000001' };
const base = (p: (typeof PRODUCTS)[number] = 'CLINIC'): SiteModel => presetModel(p, seed);
const codes = (m: unknown) => validateSiteModel(m).map((i) => i.code);
const edit = (f: (m: any) => void): SiteModel => { const m = structuredClone(base()) as any; f(m); return m; };
const ctx = (o: Partial<{ ent: string[]; media: string[] }> = {}) => ({ entitledModules: new Set(o.ent ?? ['clinic.booking', 'clinic.practitioners', 'platform.portal_handoff']), consentedMedia: new Set(o.media ?? []), prerequisites: [] });

describe('V6-B site model', () => {
  it('a preset is valid for every one of the six products', () => { for (const p of PRODUCTS) expect(validateSiteModel(base(p))).toEqual([]); });
  it('rejects unknown fields, markup, script-like text and non-https links', () => {
    expect(codes(edit((m) => { m.extra = 1; }))).toContain('UNKNOWN_FIELD');
    expect(codes(edit((m) => { m.pages[0].sections[0].bodyI18n = { en: '<script>alert(1)</script>' }; }))).toContain('UNSAFE_MARKUP');
    expect(codes(edit((m) => { m.pages[0].sections[0].bodyI18n = { en: 'x javascript:alert(1)' }; }))).toContain('UNSAFE_MARKUP');
    expect(codes(edit((m) => { m.pages[0].sections[0].bodyI18n = { en: 'a onclick=do()' }; }))).toContain('UNSAFE_MARKUP');
    expect(codes(edit((m) => { m.contact.mapUrl = 'http://maps.example/x'; }))).toContain('URL_NOT_HTTPS');
    expect(codes(edit((m) => { m.contact.mapUrl = 'https://user:pw@maps.example/x'; }))).toContain('URL_NOT_HTTPS');
  });
  it('refuses live commercial or sensitive fields: the model references, never copies', () => {
    for (const k of ['price', 'stock', 'availableSlots', 'diagnosis', 'password', 'apiKey', 'balance']) expect(codes(edit((m) => { m.pages[0].sections[0][k] = 1; }))).toContain('FORBIDDEN_FIELD');
  });
  it('page slugs may not collide with product prefixes, legacy or platform paths (one shared reserved list)', () => {
    for (const s of ['p', 'b', 's', 'patient', 'api', 'dental', 'clinics', 'check-in']) expect(RESERVED_PATH_SEGMENTS).toContain(s);
    expect(codes(edit((m) => { m.pages.push({ pageId: 'pg-x', slug: 'patient', titleI18n: { en: 'x' }, visible: true, sections: [] }); }))).toContain('SLUG_RESERVED');
    expect(codes(edit((m) => { m.pages.push({ pageId: 'pg-x', slug: 'about', titleI18n: { en: 'x' }, visible: true, sections: [] }, { pageId: 'pg-y', slug: 'about', titleI18n: { en: 'y' }, visible: true, sections: [] }); }))).toContain('SLUG_DUPLICATE');
  });
  it('modules must be registered and belong to the product', () => {
    expect(codes(edit((m) => { m.products[0].moduleRefs.push('made.up'); }))).toContain('MODULE_UNREGISTERED');
    expect(codes(edit((m) => { m.products[0].moduleRefs.push('lab.booking'); }))).toContain('MODULE_WRONG_PRODUCT');
    expect(codes(edit((m) => { m.pages[0].sections[1].moduleRef = 'nope'; }))).toContain('MODULE_UNREGISTERED');
  });
  it('media needs a consent reference and alt text; locales must be enabled; contrast must reach 4.5:1', () => {
    expect(codes(edit((m) => { m.pages[0].sections.push({ sectionId: 'sc-g', type: 'GALLERY', media: [{ mediaId: 'media-1', altI18n: { en: 'x' } }] }); }))).toContain('MEDIA_CONSENT_MISSING');
    expect(codes(edit((m) => { m.pages[0].titleI18n = { fr: 'x' }; }))).toContain('LOCALE_NOT_ENABLED');
    expect(codes(edit((m) => { m.theme.palette.text = '#CCCCCC'; }))).toContain('LOW_CONTRAST');
    expect(contrast('#000000', '#FFFFFF')).toBeCloseTo(21, 0);
  });
  it('structured sections need their refs; duplicate product and prefix are refused', () => {
    expect(codes(edit((m) => { m.pages[0].sections.push({ sectionId: 'sc-s', type: 'SERVICES' }); }))).toContain('REFS_REQUIRED');
    expect(codes(edit((m) => { m.products.push({ ...m.products[0] }); }))).toEqual(expect.arrayContaining(['DUPLICATE_PRODUCT', 'ROUTE_PREFIX_DUPLICATE']));
    expect(codes(edit((m) => { m.products[0].routePrefix = '/anything'; }))).toContain('ROUTE_PREFIX_NOT_ALLOWED');
  });
  it('hash is stable under key order; diff reports added, removed and changed paths by id', () => {
    const a = base(); const b = JSON.parse(JSON.stringify(a)); b.theme = Object.fromEntries(Object.entries(b.theme).reverse());
    expect(contentHash(a)).toBe(contentHash(b));
    const c = edit((m) => { m.pages[0].sections[0].titleI18n = { en: 'Changed' }; m.pages.push({ pageId: 'pg-new', slug: 'team', titleI18n: { en: 'Team' }, visible: true, sections: [] }); m.contact.phone = null; });
    const d = diffModels(a, c);
    expect(d).toEqual(expect.arrayContaining([{ path: '$.pages[pg-new]', change: 'ADDED' }, { path: '$.contact.phone', change: 'CHANGED' }]));
    expect(d.some((x) => x.path.includes('pg-home') && x.path.includes('titleI18n'))).toBe(true);
  });
  it('publish context: unentitled module, missing prerequisite and stale media consent are blockers with fix links', () => {
    const m = edit((x) => { x.pages[0].sections.push({ sectionId: 'sc-g', type: 'GALLERY', media: [{ mediaId: 'media-1', consentRef: 'cons-1', altI18n: { en: 'x', ar: 'س' } }] }); });
    expect(checkPublishContext(m, { ...ctx(), consentedMedia: new Set(['media-1']), prerequisites: [] })).toEqual([]);
    const b = checkPublishContext(m, { ...ctx({ ent: ['clinic.practitioners'] }), prerequisites: [{ code: 'PROFILE_NOT_VERIFIED', fixLink: 'profile' }] });
    expect(b.map((x) => x.code)).toEqual(expect.arrayContaining(['PROFILE_NOT_VERIFIED', 'MODULE_NOT_ENTITLED', 'MEDIA_CONSENT_NOT_CURRENT']));
    expect(b.every((x) => x.fixLink)).toBe(true);
  });
  it('public projection applies HIDE, hidden pages, unentitled modules and media consent; carries no identity or draft data', () => {
    const m = edit((x) => {
      x.pages[0].sections.push({ sectionId: 'sc-g', type: 'GALLERY', media: [{ mediaId: 'media-1', consentRef: 'c1', altI18n: { en: 'a', ar: 'أ' } }, { mediaId: 'media-2', consentRef: 'c2', altI18n: { en: 'b', ar: 'ب' } }] });
      x.pages.push({ pageId: 'pg-draft', slug: 'draft', titleI18n: { en: 'D' }, visible: false, sections: [] });
      x.fieldVisibility['$.contact.phone'] = 'HIDE';
    });
    const p = projectPublic(m, { siteId: 's1', revisionNumber: 3, publicationVersion: 9 }, ctx({ media: ['media-1'] }));
    expect(p.pages.map((q) => q.pageId)).toEqual(['pg-home']);
    expect(p.contact.phone).toBeNull();
    expect(p.pages[0].sections.find((s) => s.type === 'GALLERY')!.media!.map((x) => x.mediaId)).toEqual(['media-1']);
    expect(p.products[0].moduleRefs).toEqual(['clinic.booking', 'platform.portal_handoff']);
    expect(p.portalHandoff).toEqual({ route: '/patient', enabled: true });
    expect(JSON.stringify(p)).not.toMatch(/organizationId|authorSub|fieldVisibility/);
    const none = projectPublic(m, { siteId: 's1', revisionNumber: 3, publicationVersion: 9 }, ctx({ ent: [] }));
    expect(none.products).toEqual([]); expect(none.portalHandoff.enabled).toBe(false);
    expect(none.pages[0].sections.some((s) => s.type === 'CTA')).toBe(false);
  });
  it('every product has a distinct default route prefix and /patient is not one of them', () => { const v = Object.values(PRODUCT_ROUTE_PREFIX); expect(new Set(v).size).toBe(6); expect(v).not.toContain('/patient'); });
});
