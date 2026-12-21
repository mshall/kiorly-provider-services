import { MemoryRegistry } from './memory-registry';
import { ProviderDomainsService, type DnsProbe, type ProviderDomainsConfig } from './provider-domains.service';
import { ProviderDomainsSelfController } from './provider-domains-self.controller';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { ProviderDomainsGuard } from './provider-domains.config';
import type { DnsObservation } from './registry-core';

const ZONE = 'test.kiorly.example';
const cfg: ProviderDomainsConfig = {
  env: 'test', platformZones: ['kiorly.example', ZONE], includedZone: ZONE, routingTarget: 'sites.edge.example', routingAddresses: ['203.0.113.10'], platformAaaa: [], caaIssuers: ['letsencrypt.org'],
  challengeSecret: 'challenge-secret', ingressSecrets: ['s'], reservedHosts: new Set([ZONE]), wildcardCertRef: 'wildcard-test',
};
class FakeDns implements DnsProbe {
  txts = new Map<string, string[]>(); routes = new Map<string, DnsObservation>();
  async txt(n: string) { return this.txts.get(n) ?? []; }
  async routing(h: string) { return this.routes.get(h) ?? { cname: [], a: [], aaaa: [], caa: [] }; }
}
// who may manage which organisation (MANAGE_STAFF read now from the relationship registry in production)
const grants: Record<string, string[]> = { 'u-a': ['orgA'], 'u-b': ['orgB'], 'u-revoked': [] };
const identity = { authorize: async (_db: unknown, sub: string, perm: string, ctx: { organizationId?: string }) => ({ allowed: perm === 'MANAGE_STAFF' && (grants[sub] ?? []).includes(ctx.organizationId ?? '') }) };
const U = (sub: string) => ({ sub } as AuthUser);
const status = async (p: Promise<unknown>) => { try { await p; return 200; } catch (e) { return (e as { getStatus?: () => number }).getStatus?.() ?? 500; } };

function setup() {
  const repo = new MemoryRegistry(() => new Date('2026-12-20T10:00:00Z')); const dns = new FakeDns();
  const svc = new ProviderDomainsService(repo, cfg, dns, { purge: async () => undefined }, { notify: async () => undefined }, () => new Date('2026-12-20T10:00:00Z'));
  const ctl = new ProviderDomainsSelfController(svc, repo, {} as never, identity as never);
  return { repo, dns, ctl };
}

describe('provider self-service website and domains (synthetic data)', () => {
  it('provisions an unpublished included site, lists it, and never leaks internals', async () => {
    const { ctl } = setup();
    const r = await ctl.provision(U('u-a'), { organizationId: 'orgA', slug: 'dr-fixture' });
    expect(r.site.publication).toBe('UNPUBLISHED');
    expect(r.binding.host).toBe(`dr-fixture.${ZONE}`);
    expect(JSON.stringify(r)).not.toMatch(/nonce|certRef|"version"/);
    expect((await ctl.sites(U('u-a'), 'orgA')).sites).toHaveLength(1);
  });
  it('another organisation, a revoked member and an unknown id all get the same 404', async () => {
    const { ctl } = setup();
    const { site, binding } = await ctl.provision(U('u-a'), { organizationId: 'orgA', slug: 'dr-fixture' });
    for (const who of ['u-b', 'u-revoked']) {
      expect(await status(ctl.site(U(who), site.siteId))).toBe(404);
      expect(await status(ctl.publication(U(who), site.siteId, { publication: 'PUBLISHED' }))).toBe(404);
      expect(await status(ctl.connect(U(who), site.siteId, { host: 'dr-fixture.example' }))).toBe(404);
      expect(await status(ctl.detach(U(who), binding.bindingId))).toBe(404);
      expect(await status(ctl.sites(U(who), 'orgA'))).toBe(404);
    }
    expect(await status(ctl.site(U('u-a'), 'nope'))).toBe(404);
  });
  it('publication: tenants may publish, unpublish or withdraw but never suspend', async () => {
    const { ctl } = setup();
    const { site } = await ctl.provision(U('u-a'), { organizationId: 'orgA', slug: 'dr-fixture' });
    expect((await ctl.publication(U('u-a'), site.siteId, { publication: 'published' })).site.publication).toBe('PUBLISHED');
    expect(await status(ctl.publication(U('u-a'), site.siteId, { publication: 'SUSPENDED' }))).toBe(400);
  });
  it('custom domain wizard up to proof and routing, expected versus observed, then a refused activation without TLS', async () => {
    const { ctl, dns, repo } = setup();
    const { site } = await ctl.provision(U('u-a'), { organizationId: 'orgA', slug: 'dr-fixture' });
    await repo.updateSite(site.siteId, { entitlement: { state: 'ACTIVE', customDomain: 'ADDON', maxCustomHosts: 2, graceUntil: null } });
    const ins = await ctl.connect(U('u-a'), site.siteId, { host: 'www.fixture-owned.example' });
    expect(ins.challenge.name).toBe('_kiorly-challenge.www.fixture-owned.example');
    expect(ins.doNotTouch.join(' ')).toMatch(/MX/);
    expect((await ctl.proof(U('u-a'), ins.bindingId)).proof).toBe('NOT_FOUND');
    dns.txts.set(ins.challenge.name, ['unrelated', ins.challenge.value]);
    expect((await ctl.proof(U('u-a'), ins.bindingId)).proof).toBe('VERIFIED');
    dns.routes.set('www.fixture-owned.example', { cname: ['wrong.example'], a: [], aaaa: [], caa: [] });
    const bad = await ctl.routing(U('u-a'), ins.bindingId);
    expect(bad.verdict.ok).toBe(false);
    expect(bad.verdict.issues).toContain('CNAME_MISMATCH');
    expect(await status(ctl.activate(U('u-a'), ins.bindingId))).toBe(409);
    // a second tenant cannot claim the same host
    await ctl.provision(U('u-b'), { organizationId: 'orgB', slug: 'other-fixture' });
    const other = (await ctl.sites(U('u-b'), 'orgB')).sites[0]!;
    await repo.updateSite(other.site.siteId, { entitlement: { state: 'ACTIVE', customDomain: 'ADDON', maxCustomHosts: 2, graceUntil: null } });
    expect(await status(ctl.connect(U('u-b'), other.site.siteId, { host: 'www.fixture-owned.example' }))).toBe(409);
  });
  it('transfer request is recorded in the audit and moves nothing', async () => {
    const { ctl } = setup();
    const { site } = await ctl.provision(U('u-a'), { organizationId: 'orgA', slug: 'dr-fixture' });
    expect(await ctl.requestTransfer(U('u-a'), site.siteId, { host: 'Held.Example', note: 'we own it' })).toEqual({ requested: true, host: 'held.example' });
    expect((await ctl.audit(U('u-a'), site.siteId)).some((e) => e.event === 'TRANSFER_REQUESTED')).toBe(true);
    expect(await status(ctl.requestTransfer(U('u-a'), site.siteId, { host: '' }))).toBe(400);
  });
});

describe('self-service surface switch', () => {
  it('is closed with FEATURE_DISABLED while PROVIDER_DOMAINS_ENABLED is not true, and the controller sits behind that guard', () => {
    const before = process.env.PROVIDER_DOMAINS_ENABLED;
    try {
      delete process.env.PROVIDER_DOMAINS_ENABLED;
      expect(() => new ProviderDomainsGuard().canActivate()).toThrow();
      process.env.PROVIDER_DOMAINS_ENABLED = 'true';
      expect(new ProviderDomainsGuard().canActivate()).toBe(true);
    } finally { if (before === undefined) delete process.env.PROVIDER_DOMAINS_ENABLED; else process.env.PROVIDER_DOMAINS_ENABLED = before; }
    expect(Reflect.getMetadata('__guards__', ProviderDomainsSelfController)).toContain(ProviderDomainsGuard);
  });
});
