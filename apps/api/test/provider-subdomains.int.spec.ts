import { createCtx, TestCtx } from './harness';
import { PrismaRegistry } from '../src/provider-domains/prisma-registry';
import { ProviderDomainsService, type Actor, type ProviderDomainsConfig } from '../src/provider-domains/provider-domains.service';
import { PrismaRedirects, PrismaReservations, PrismaReviews } from '../src/provider-domains/subdomains/prisma-subdomain-repos';
import { ReservationAwareRegistry } from '../src/provider-domains/subdomains/reservation-aware-repo';
import { loadReservationPolicy } from '../src/provider-domains/subdomains/reservation-core';
import { ReservedNameRegistry } from '../src/provider-domains/subdomains/slug-policy';
import { ConfigHostVerifier, SubdomainError, SubdomainLifecycleService } from '../src/provider-domains/subdomains/subdomain-lifecycle.service';

/** V7 subdomain lifecycle on a real database: unique indexes are the atomicity guarantee. Synthetic data only. */
describe('provider subdomain lifecycle (real database)', () => {
  let c: TestCtx; let svc: SubdomainLifecycleService; let domains: ProviderDomainsService; let reservations: PrismaReservations; let repo: ReservationAwareRegistry;
  let now = new Date();
  const ZONE = 'test.kiorly.example';
  const cfg: ProviderDomainsConfig = { env: 'test', platformZones: [ZONE, 'kiorly.example'], includedZone: ZONE, routingTarget: null, routingAddresses: [], platformAaaa: [], caaIssuers: [], challengeSecret: 's', ingressSecrets: ['i'], reservedHosts: new Set(), wildcardCertRef: 'wild-test' };
  const actor = (org: string): Actor => ({ sub: `u-${org}`, organizationIds: [org], ops: false });
  const code = async (p: Promise<unknown>) => { try { await p; return 'OK'; } catch (e) { return e instanceof SubdomainError ? e.code : `ERR:${(e as Error).message}`; } };
  const mk = async (org: string, slug: string, publish = false) => {
    const { site } = await domains.provisionSite(actor(org), { organizationId: org, market: 'eg', slug });
    if (publish) await domains.setPublication(actor(org), site.siteId, 'PUBLISHED');
    return site;
  };
  beforeAll(async () => {
    c = await createCtx();
    reservations = new PrismaReservations(c.prisma as never);
    repo = new ReservationAwareRegistry(new PrismaRegistry(c.prisma as never), reservations, () => now);
    domains = new ProviderDomainsService(repo, cfg, { txt: async () => [], routing: async () => ({ cname: [], a: [], aaaa: [], caa: [] }) }, undefined, undefined, () => now);
    svc = new SubdomainLifecycleService(domains, repo, reservations, new PrismaRedirects(c.prisma as never), new PrismaReviews(c.prisma as never), new ReservedNameRegistry(), cfg, loadReservationPolicy({} as never), new ConfigHostVerifier(cfg), undefined, () => now);
  });
  afterAll(async () => { await c.app.close(); });
  beforeEach(async () => {
    now = new Date();
    for (const m of ['providerSlugReservation', 'providerSiteRedirect', 'providerSlugReview', 'providerDomainBinding', 'providerDomainAudit', 'providerSlugQuarantine', 'providerSite'] as const) await (c.prisma as never as Record<string, { deleteMany(): Promise<unknown> }>)[m].deleteMany();
  });

  it('ten concurrent reservations of one name: exactly one winner (unique slugKey)', async () => {
    const sites = await Promise.all(Array.from({ length: 10 }, (_, i) => mk(`org${i}`, `base-name-${i}`)));
    const res = await Promise.allSettled(sites.map((s, i) => svc.reserve(actor(`org${i}`), s.siteId, { slug: 'contested-name' })));
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await c.prisma.providerSlugReservation.count({ where: { status: 'ACTIVE', slug: 'contested-name' } })).toBe(1);
  });
  it('one active reservation per site and purpose, enforced by the database even for parallel calls', async () => {
    const s = await mk('orgA', 'clinic-demo');
    await Promise.allSettled(['pick-one', 'pick-two', 'pick-three', 'pick-four'].map((slug) => svc.reserve(actor('orgA'), s.siteId, { slug })));
    expect(await c.prisma.providerSlugReservation.count({ where: { siteId: s.siteId, purpose: 'INITIAL', status: 'ACTIVE' } })).toBeLessThanOrEqual(1);
  });
  it('idempotent create: same key, same row, one insert', async () => {
    const s = await mk('orgA', 'clinic-demo');
    const r = await Promise.all([1, 2, 3].map(() => svc.reserve(actor('orgA'), s.siteId, { slug: 'same-pick', idempotencyKey: 'abc' })));
    expect(new Set(r.map((x) => x.id)).size).toBe(1);
    expect(await c.prisma.providerSlugReservation.count({ where: { siteId: s.siteId } })).toBe(1);
  });
  it('reservation blocks a direct provision by another organisation; expiry (server clock) frees it with no sweeper', async () => {
    const s = await mk('orgA', 'clinic-demo'); await svc.reserve(actor('orgA'), s.siteId, { slug: 'precious-name' });
    await expect(domains.provisionSite(actor('orgB'), { organizationId: 'orgB', market: 'eg', slug: 'precious-name' })).rejects.toMatchObject({ code: 'SLUG_QUARANTINED' });
    now = new Date(now.getTime() + 25 * 3600e3);
    const b = await domains.provisionSite(actor('orgB'), { organizationId: 'orgB', market: 'eg', slug: 'precious-name' });
    expect(b.site.organizationId).toBe('orgB');
    await svc.sweep(); expect(await c.prisma.providerSlugReservation.count({ where: { status: 'ACTIVE' } })).toBe(0);
  });
  it('rename keeps the stable site id, old name redirects then quarantines, QR id is stable; failed verification keeps the old name', async () => {
    const s = await mk('orgA', 'clinic-demo', true); const qr = await svc.createQrRedirect(actor('orgA'), s.siteId);
    const bad = new SubdomainLifecycleService(domains, repo, reservations, new PrismaRedirects(c.prisma as never), new PrismaReviews(c.prisma as never), new ReservedNameRegistry(), cfg, loadReservationPolicy({} as never), { verify: async () => ({ ok: false, reason: 'X' }) }, undefined, () => now);
    const r1 = await svc.reserve(actor('orgA'), s.siteId, { slug: 'demo-clinic' });
    expect(await code(bad.commitRename(actor('orgA'), s.siteId, { reservationId: r1.id }))).toBe('VERIFICATION_FAILED');
    expect((await domains.resolveTrustedHost(`clinic-demo.${ZONE}`))).toMatchObject({ kind: 'SERVE', action: 'RENDER' });
    const out = await svc.commitRename(actor('orgA'), s.siteId, { reservationId: r1.id });
    expect(out.site.siteId).toBe(s.siteId);
    expect(await domains.resolveTrustedHost(`clinic-demo.${ZONE}`)).toMatchObject({ kind: 'SERVE', action: 'REDIRECT_TEMPORARY', canonicalHost: `demo-clinic.${ZONE}` });
    expect(await svc.resolveRedirect(qr.id)).toEqual({ kind: 'REDIRECT', location: `https://demo-clinic.${ZONE}/` });
    now = new Date(now.getTime() + 31 * 86400e3);
    expect(await domains.resolveTrustedHost(`clinic-demo.${ZONE}`)).toMatchObject({ kind: 'NOT_SERVED' });
    expect((await svc.stateOf('clinic-demo', null)).state).toBe('QUARANTINED');
  });
  it('expiry during publish: nothing changes', async () => {
    const s = await mk('orgA', 'clinic-demo', true);
    const slow = new SubdomainLifecycleService(domains, repo, reservations, new PrismaRedirects(c.prisma as never), new PrismaReviews(c.prisma as never), new ReservedNameRegistry(), cfg, loadReservationPolicy({} as never), { verify: async () => { now = new Date(now.getTime() + 25 * 3600e3); return { ok: true }; } }, undefined, () => now);
    const r = await svc.reserve(actor('orgA'), s.siteId, { slug: 'demo-clinic' });
    expect(await code(slow.commitRename(actor('orgA'), s.siteId, { reservationId: r.id }))).toBe('RESERVATION_EXPIRED');
    expect((await c.prisma.providerSite.findUniqueOrThrow({ where: { id: s.siteId } })).slug).toBe('clinic-demo');
  });
  it('two sites racing to rename to one name: one wins, the other keeps its old name', async () => {
    const a = await mk('orgA', 'clinic-demo', true); const b = await mk('orgB', 'nile-lab', true);
    const ra = await svc.reserve(actor('orgA'), a.siteId, { slug: 'shared-target' }).catch(() => null);
    const rb = await svc.reserve(actor('orgB'), b.siteId, { slug: 'shared-target' }).catch(() => null);
    expect([ra, rb].filter(Boolean)).toHaveLength(1);
    const direct = await Promise.allSettled([domains.renameSlug(actor('orgA'), a.siteId, 'direct-name'), domains.renameSlug(actor('orgB'), b.siteId, 'direct-name')]);
    expect(direct.filter((d) => d.status === 'fulfilled')).toHaveLength(1);
    const slugs = (await c.prisma.providerSite.findMany()).map((x) => x.slug); expect(new Set(slugs).size).toBe(slugs.length);
    const active = await c.prisma.providerDomainBinding.findMany({ where: { hostKey: { not: null } } }); expect(new Set(active.map((x) => x.host)).size).toBe(active.length);
  });
  it('release then reuse: new owner gets a new site, no QR, no audit, no redirect from the old one', async () => {
    const a = await mk('orgA', 'clinic-demo', true); const qr = await svc.createQrRedirect(actor('orgA'), a.siteId);
    await svc.releaseSite(actor('orgA'), a.siteId);
    expect(await domains.resolveTrustedHost(`clinic-demo.${ZONE}`)).toMatchObject({ kind: 'NOT_SERVED' });
    await expect(domains.provisionSite(actor('orgB'), { organizationId: 'orgB', market: 'eg', slug: 'clinic-demo' })).rejects.toMatchObject({ code: 'SLUG_QUARANTINED' });
    now = new Date(now.getTime() + 91 * 86400e3);
    const b = await domains.provisionSite(actor('orgB'), { organizationId: 'orgB', market: 'eg', slug: 'clinic-demo' });
    await domains.setPublication(actor('orgB'), b.site.siteId, 'PUBLISHED');
    expect(b.site.siteId).not.toBe(a.siteId);
    expect(await svc.resolveRedirect(qr.id)).toEqual({ kind: 'NOT_FOUND' });
    expect(await domains.resolveTrustedHost(`clinic-demo.${ZONE}`)).toMatchObject({ kind: 'SERVE', siteId: b.site.siteId, organizationId: 'orgB' });
    expect(await c.prisma.providerSiteRedirect.count({ where: { siteId: b.site.siteId } })).toBe(0);
    expect((await repo.listAudit(b.site.siteId, 100)).some((e) => JSON.stringify(e).includes(a.siteId))).toBe(false);
  });
  it('cross-tenant negative paths answer like "not found" and change nothing', async () => {
    const a = await mk('orgA', 'clinic-demo', true); const r = await svc.reserve(actor('orgA'), a.siteId, { slug: 'mine-only' });
    expect(await code(svc.reserve(actor('orgB'), a.siteId, { slug: 'steal-it' }))).toBe('SITE_NOT_FOUND');
    expect(await code(svc.extend(actor('orgB'), r.id))).toBe('RESERVATION_NOT_FOUND');
    expect(await code(svc.release(actor('orgB'), r.id))).toBe('RESERVATION_NOT_FOUND');
    expect(await code(svc.commitRename(actor('orgB'), a.siteId, { reservationId: r.id }))).toBe('SITE_NOT_FOUND');
    expect(await code(svc.releaseSite(actor('orgB'), a.siteId))).toBe('SITE_NOT_FOUND');
    expect(await code(svc.createQrRedirect(actor('orgB'), a.siteId))).toBe('SITE_NOT_FOUND');
    expect((await reservations.get(r.id))!.status).toBe('ACTIVE');
  });
});
