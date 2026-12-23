import { signIngress } from '../provider-domains/provider-domains-public';
import { actorOf, buildEngine, domainsConfig } from '../provider-sites/testkit';
import type { ProductBinding } from '../provider-sites/provider-sites-public';
import { ProviderSitePageGuard } from './provider-site-page.controller';
import { ProviderSitePageService } from './provider-site-page.service';

const owner = actorOf('u-owner', ['orgA'], ['OWNER']);
const NOW = new Date('2026-12-21T10:00:00Z');
const cfg = { env: { noindexEnvironment: true, servedLocales: ['ar', 'en'] as const, indexableLocales: ['ar', 'en'] as const, defaultLocale: 'ar' as const }, legacyMode: 'OFF' as const, edgeCacheSeconds: 300 };
/** Built at runtime from the fixture config, so no secret-looking literal sits here. */
const signed = (host: string, secret = domainsConfig().ingressSecrets[0]!) => {
  const ts = Math.floor(NOW.getTime() / 1000);
  return { 'x-kiorly-edge-host': host, 'x-kiorly-edge-id': 'edge-test', 'x-kiorly-edge-ts': String(ts), 'x-kiorly-edge-sig': signIngress(secret, host, 'edge-test', ts) };
};

async function setup(opts: { publish?: boolean; bindings?: ProductBinding[] } = {}) {
  const e = await buildEngine({ clock: () => NOW });
  const site = await e.provision();
  e.world.grant('u-owner', ['OWNER']);
  const draft = await e.svc.openDraft(owner, site.siteId, { preset: { product: 'CLINIC', seed: { displayNameI18n: { en: 'Sample Clinic', ar: 'عيادة تجريبية' }, phone: '+201000000001' } } });
  const model = structuredClone(draft.model);
  model.pages[0]!.sections.push({ sectionId: 'sc-srv', type: 'SERVICES', titleI18n: { en: 'Services', ar: 'الخدمات' }, refs: ['srv-1', 'srv-hidden'] });
  const saved = await e.svc.saveDraft(owner, site.siteId, { revisionId: draft.revisionId, expectedVersion: draft.version, model });
  if (opts.publish !== false) await e.svc.publish(owner, site.siteId, { revisionId: saved.revisionId, publishKey: 'publish-key-1' });
  const host = (await e.registryRepo.listBindings(site.siteId))[0]!.host;
  const bindings = opts.bindings ?? [{ product: 'CLINIC', entitledModules: async () => [], offerings: async () => [{ ref: 'srv-1', product: 'CLINIC', label: { en: 'Check-up' } }] }];
  const page = new ProviderSitePageService(e.domains, e.registryRepo, e.svc, { list: () => bindings }, cfg);
  return { ...e, site, host, page };
}

describe('V5-R public page read', () => {
  const prior = process.env.PROVIDER_SITES_ENABLED;
  afterEach(() => { if (prior === undefined) delete process.env.PROVIDER_SITES_ENABLED; else process.env.PROVIDER_SITES_ENABLED = prior; });

  it('refuses while the provider-sites switch is off (the default) and allows only the exact value true', () => {
    delete process.env.PROVIDER_SITES_ENABLED;
    expect(() => new ProviderSitePageGuard().canActivate()).toThrow();
    process.env.PROVIDER_SITES_ENABLED = '1';
    expect(() => new ProviderSitePageGuard().canActivate()).toThrow();
    process.env.PROVIDER_SITES_ENABLED = 'true';
    expect(new ProviderSitePageGuard().canActivate()).toBe(true);
  });

  it('serves the published revision with canonical, hreflang and allowlisted content only', async () => {
    const t = await setup();
    const d = await t.page.page(signed(t.host), '/ar', {});
    if (d.kind !== 'RENDER') throw new Error(d.kind);
    expect(d.seo.canonical).toBe(`https://${t.host}/ar`);
    expect(d.seo.alternates.map((a) => a.hreflang)).toEqual(['ar', 'en', 'x-default']);
    expect(d.content!.name).toEqual({ en: 'Sample Clinic', ar: 'عيادة تجريبية' });
    expect(d.content!.pages[0]!.sections.find((s) => s.type === 'SERVICES')!.items).toEqual([{ en: 'Check-up' }]);
    const json = JSON.stringify(d.content);
    for (const leak of ['orgA', 'srv-hidden', 'sc-srv', 'moduleRef', 'consentRef', 'mediaId']) expect(json).not.toContain(leak);
  });

  it('has no content for an unknown host, an unsigned request, a bad signature or an unpublished site', async () => {
    const t = await setup();
    const cases = [signed('nobody.test.kiorly.example'), { host: t.host }, { 'x-forwarded-host': t.host }, signed(t.host, 'some-other-key')];
    for (const headers of cases) {
      const d = await t.page.page(headers, '/ar', {});
      expect(d.kind).toBe('NOT_SERVED');
      expect(d.content).toBeUndefined();
    }
    const u = await setup({ publish: false });
    const d = await u.page.page(signed(u.host), '/ar', {});
    expect([d.kind, d.content]).toEqual(['NOT_SERVED', undefined]);
  });

  it('answers redirects and unknown pages without content', async () => {
    const t = await setup();
    const root = await t.page.page(signed(t.host), '/', {});
    expect(root).toMatchObject({ kind: 'REDIRECT', location: `https://${t.host}/ar` });
    expect((await t.page.page(signed(t.host), '/ar/nope', {})).kind).toBe('NOT_FOUND');
    expect(root.content).toBeUndefined();
  });
});
