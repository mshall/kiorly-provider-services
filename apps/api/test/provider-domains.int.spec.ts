import { createCtx, TestCtx } from './harness';
import { PrismaRegistry } from '../src/provider-domains/prisma-registry';
import { HostTakenError, SlugTakenError, VersionConflictError } from '../src/provider-domains/registry.port';
import { NO_TLS, type BindingRecord, type SiteRecord } from '../src/provider-domains/registry-core';

/** PROVIDER DOMAINS V5-A registry on a real database: the unique indexes are the atomicity guarantee. Synthetic data only. */
describe('provider domains registry (real database)', () => {
  let c: TestCtx; let repo: PrismaRegistry;
  const now = new Date().toISOString();
  const site = (slug: string, org = 'org-synthetic-a'): SiteRecord => ({ siteId: '', organizationId: org, market: 'EG', branchId: null, slug, publication: 'UNPUBLISHED', publicationVersion: 1, entitlement: { state: 'ACTIVE', customDomain: 'ADDON', maxCustomHosts: 2, graceUntil: null }, marketplace: 'NONE', createdAt: now, updatedAt: now });
  const binding = (siteId: string, host: string, o: Partial<BindingRecord> = {}): BindingRecord => ({ bindingId: '', siteId, host, origin: 'CUSTOM', hostKind: 'APEX', isPrimary: false, state: 'REQUESTED', dnsTarget: 'sites.edge.example', challenge: null, proofVerifiedAt: null, lastCheckAt: null, nextRetryAt: null, retryCount: 0, lastError: null, tls: NO_TLS, activatedAt: null, detachedAt: null, graceUntil: null, version: 1, createdAt: now, updatedAt: now, ...o });
  beforeAll(async () => { c = await createCtx(); repo = new PrismaRegistry(c.prisma as never); });
  afterAll(async () => { await c.app.close(); });
  beforeEach(async () => { await c.prisma.providerDomainBinding.deleteMany(); await c.prisma.providerDomainAudit.deleteMany(); await c.prisma.providerSlugQuarantine.deleteMany(); await c.prisma.providerSite.deleteMany(); });

  it('slug is globally unique', async () => {
    await repo.createSite(site('clinic-demo'));
    await expect(repo.createSite(site('clinic-demo', 'org-synthetic-b'))).rejects.toBeInstanceOf(SlugTakenError);
  });
  it('concurrent claims for one hostname have exactly one winner', async () => {
    const a = await repo.createSite(site('clinic-a')); const b = await repo.createSite(site('clinic-b', 'org-synthetic-b'));
    const r = await Promise.allSettled([repo.insertBinding(binding(a.siteId, 'shared.example')), repo.insertBinding(binding(b.siteId, 'shared.example'))]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect((r.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason).toBeInstanceOf(HostTakenError);
  });
  it('detach releases the hostname and the primary flag; a later claim by another site succeeds', async () => {
    const a = await repo.createSite(site('clinic-a')); const b = await repo.createSite(site('clinic-b', 'org-synthetic-b'));
    const x = await repo.insertBinding(binding(a.siteId, 'moved.example', { state: 'ACTIVE' }));
    await repo.setPrimary(a.siteId, x.bindingId);
    await repo.updateBinding(x.bindingId, x.version, { state: 'DETACHED', detachedAt: now });
    expect((await repo.getBinding(x.bindingId))).toMatchObject({ state: 'DETACHED', isPrimary: false });
    await expect(repo.insertBinding(binding(b.siteId, 'moved.example'))).resolves.toMatchObject({ siteId: b.siteId });
    expect((await repo.lookupHost('moved.example'))!.site!.siteId).toBe(b.siteId);
  });
  it('exactly one primary per site, switched atomically', async () => {
    const a = await repo.createSite(site('clinic-a'));
    const x = await repo.insertBinding(binding(a.siteId, 'one.example', { state: 'ACTIVE' })); const y = await repo.insertBinding(binding(a.siteId, 'two.example', { state: 'ACTIVE' }));
    await repo.setPrimary(a.siteId, x.bindingId); await repo.setPrimary(a.siteId, y.bindingId);
    expect((await repo.listBindings(a.siteId)).filter((q) => q.isPrimary).map((q) => q.host)).toEqual(['two.example']);
    expect((await repo.lookupHost('one.example'))!.primaryHost).toBe('two.example');
  });
  it('a stale version is rejected, not overwritten', async () => {
    const a = await repo.createSite(site('clinic-a'));
    const x = await repo.insertBinding(binding(a.siteId, 'one.example'));
    await repo.updateBinding(x.bindingId, x.version, { lastError: 'first' });
    await expect(repo.updateBinding(x.bindingId, x.version, { lastError: 'second' })).rejects.toBeInstanceOf(VersionConflictError);
    expect((await repo.getBinding(x.bindingId))!.lastError).toBe('first');
  });
  it('slug quarantine is counted as taken until it ends', async () => {
    await repo.quarantineSlug({ slug: 'old-name', siteId: 's', until: new Date(Date.now() + 86400e3).toISOString(), reason: 'RENAMED' });
    await repo.quarantineSlug({ slug: 'older-name', siteId: 's', until: new Date(Date.now() - 86400e3).toISOString(), reason: 'RENAMED' });
    expect([...(await repo.takenSlugs(['old-name', 'older-name', 'free-name'], new Date()))]).toEqual(['old-name']);
  });
});
