import { createCtx, TestCtx } from './harness';
import { PrismaRegistry } from '../src/provider-domains/prisma-registry';
import { INGRESS_HEADERS, signIngress } from '../src/provider-domains/resolver-core';
import { PrismaSitesRepo } from '../src/provider-sites/prisma-sites-repo';
import { actorOf, buildEngine, domainsConfig } from '../src/provider-sites/testkit';
import { contentHash } from '../src/provider-sites/site-model';
import { PrismaBookingSiteStore } from '../src/provider-site-booking/prisma-store';
import { ProviderSiteBookingService } from '../src/provider-site-booking/provider-site-booking.service';
import { MinimalProjectionPort, ProviderSiteSeoService } from '../src/provider-site-seo/provider-site-seo.service';
import type { DnsObservation } from '../src/provider-domains/registry-core';

/**
 * V5 D11: rollback while synthetic bookings are active, on a real database. Service level only: no HTTP server, CDN, DNS or certificate authority.
 * "Booking" means the shared slot claim plus its attribution row (V5-F). Synthetic data only.
 */
describe('D11 rollback drill (real database)', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.app.close(); });

  it('restores routing, cache version, certificate record and legacy links without touching bookings', async () => {
    const log: string[] = []; const step = (s: string) => log.push(`${String(log.length + 1).padStart(2, '0')}. ${s}`);
    let nowMs = Date.parse('2026-12-23T10:00:00Z'); const clock = () => new Date((nowMs += 1000));
    const registry = new PrismaRegistry(c.prisma as never);
    const e = await buildEngine({ repo: new PrismaSitesRepo(c.prisma as never), registry, clock });
    const dns: { txt: string[]; routing: DnsObservation } = { txt: [], routing: { cname: [], a: [], aaaa: [], caa: [] } };
    const purges: string[][] = [];
    // the testkit's DNS and purger are replaced so this drill can prove ownership and record every purge
    Object.assign(e.domains as unknown as Record<string, unknown>, { dns: { txt: async () => dns.txt, routing: async () => dns.routing }, purger: { purge: async (t: string[]) => { purges.push([...t]); } } });
    const ops = { sub: 'u-ops', organizationIds: [], ops: true };
    const owner = actorOf('u-owner', ['orgA'], ['OWNER']); e.world.grant('u-owner', ['OWNER']);
    const tenant = { sub: 'u-owner', organizationIds: ['orgA'], ops: false };
    const bookings = new ProviderSiteBookingService(new PrismaBookingSiteStore(c.prisma as never), 'https://app.test.example', clock);
    const seo = new ProviderSiteSeoService(e.domains, registry, new MinimalProjectionPort(['ar', 'en'], 'ar'), { env: { noindexEnvironment: true, servedLocales: ['ar', 'en'], indexableLocales: ['ar', 'en'], defaultLocale: 'ar' }, legacyMode: 'REDIRECT', edgeCacheSeconds: 60 });
    const key = domainsConfig().ingressSecrets[0]!;
    const visit = (host: string) => { const ts = Math.floor(clock().getTime() / 1000); return e.domains.resolve({ [INGRESS_HEADERS.host]: host, [INGRESS_HEADERS.id]: 'drill-edge', [INGRESS_HEADERS.ts]: String(ts), [INGRESS_HEADERS.sig]: signIngress(key, host, 'drill-edge', ts) }); };
    const book = (bookingId: string, hour: number, via: 'SITE_HOST' | 'MARKETPLACE', siteId: string, host: string) => bookings.recordBooking({
      bookingId, clinicianId: 'clin-drill', startsAtIso: `2027-02-01T${String(hour).padStart(2, '0')}:00:00.000Z`,
      attribution: { entry: via === 'SITE_HOST' ? { via, host, siteId, branchId: null, hostOrigin: 'INCLUDED' } : { via, siteId, branchId: null, listingId: 'l-drill', listingActive: true }, direct: { version: 'direct-v1', contracted: false, percentBps: 0 }, marketplace: { version: 'mkt-v1' } },
    });
    const rows = async () => ({
      claims: await c.prisma.providerSlotClaim.findMany({ orderBy: { id: 'asc' } }),
      attributions: await c.prisma.providerBookingAttribution.findMany({ orderBy: { bookingId: 'asc' } }),
    });

    // ── baseline ──
    const site = await e.provision('d11-drill'); const id = site.siteId;
    const d1 = await e.svc.openDraft(owner, id, { preset: { product: 'LAB', seed: { displayNameI18n: { en: 'Drill Lab', ar: 'معمل تجريبي' }, phone: '+201000000002' } } });
    await e.svc.publish(owner, id, { revisionId: d1.revisionId, publishKey: 'drill_publish_0001' });
    const original = (await registry.listBindings(id)).find((b) => b.origin === 'INCLUDED')!;
    expect(await visit(original.host)).toMatchObject({ kind: 'SERVE', action: 'RENDER', siteId: id });
    await book('bk-1-before', 9, 'SITE_HOST', id, original.host);
    const v0 = (await registry.getSite(id))!.publicationVersion;
    step(`baseline: revision 1 published, ${original.host} serves, version ${v0}, certificate ref ${original.tls.certRef}, booking bk-1-before`);

    // ── the change that will be rolled back ──
    await e.domains.applyEntitlement(ops, id, { customDomain: 'ADDON', maxCustomHosts: 2 });
    const custom = 'www.d11-drill-custom.example';
    const ins = await e.domains.connectHost(tenant, id, custom);
    dns.txt = [ins.challenge.value]; expect((await e.domains.checkProof(tenant, ins.bindingId)).proof).toBe('VERIFIED');
    dns.routing = { cname: ['sites.edge.example'], a: [], aaaa: [], caa: [] }; expect((await e.domains.checkRouting(tenant, ins.bindingId)).verdict.ok).toBe(true);
    await e.domains.recordTlsIssued(ops, ins.bindingId, { certRef: 'fixture-cert-custom', notAfter: '2027-12-01T00:00:00.000Z' });
    await e.domains.recordProbe(ops, ins.bindingId, true);
    await e.domains.activate(tenant, ins.bindingId);
    await e.domains.setPrimary(tenant, id, ins.bindingId);
    const d2 = await e.svc.openDraft(owner, id); const m = structuredClone(d2.model); m.seo.titleI18n = { en: 'Change to undo' };
    const s2 = await e.svc.saveDraft(owner, id, { revisionId: d2.revisionId, expectedVersion: d2.version, model: m });
    await e.svc.publish(owner, id, { revisionId: s2.revisionId, publishKey: 'drill_publish_0002' });
    await e.domains.renameSlug(tenant, id, 'd11-drill-renamed');
    const renamed = (await registry.listBindings(id)).find((b) => b.origin === 'INCLUDED' && b.state === 'ACTIVE')!;
    expect(await visit(custom)).toMatchObject({ kind: 'SERVE', action: 'RENDER' });
    expect(await visit(original.host)).toMatchObject({ kind: 'SERVE', action: 'REDIRECT_TEMPORARY', canonicalHost: custom });
    const v1 = (await registry.getSite(id))!.publicationVersion; expect(v1).toBeGreaterThan(v0);
    step(`change: custom host ${custom} primary, revision 2 live, slug renamed to ${renamed.host}, version ${v1}`);

    await book('bk-2-during-custom', 10, 'SITE_HOST', id, custom);
    await book('bk-3-during-marketplace', 11, 'MARKETPLACE', id, custom);
    const before = await rows(); expect(before.claims).toHaveLength(3);
    step('bookings during the change: bk-2 on the custom host, bk-3 through Marketplace; 3 claims and 3 attributions snapshotted');

    // ── rollback, with a new booking arriving in the middle ──
    const purgesBefore = purges.length;
    const restoreRouting = async () => {
      await e.domains.renameSlug(tenant, id, 'd11-drill'); step('rollback A: slug renamed back to d11-drill');
      const back = (await registry.listBindings(id)).find((b) => b.origin === 'INCLUDED' && b.state === 'ACTIVE')!;
      await e.domains.setPrimary(tenant, id, back.bindingId); step('rollback B: included host is primary again');
      await e.domains.detach(tenant, ins.bindingId, 'ROLLBACK'); step('rollback C: custom host detached');
    };
    await Promise.all([restoreRouting(), book('bk-4-mid-rollback', 12, 'SITE_HOST', id, custom)]);
    const rb = await e.svc.rollback(owner, id, { toNumber: 1, publishKey: 'drill_publish_0003' });
    expect(rb.registryApplied).toBe(true);
    step(`rollback D: content rolled back to revision 1 as new revision ${rb.revision.number}; bk-4-mid-rollback accepted while A-C ran`);

    // ── verification ──
    const restored = (await registry.listBindings(id)).find((b) => b.origin === 'INCLUDED' && b.state === 'ACTIVE')!;
    expect(restored).toMatchObject({ host: original.host, isPrimary: true });
    expect(await visit(original.host)).toMatchObject({ kind: 'SERVE', action: 'RENDER', siteId: id, canonicalHost: original.host });
    step('verify routing: original host serves and is canonical');
    expect(await visit(renamed.host)).toMatchObject({ kind: 'SERVE', action: 'REDIRECT_TEMPORARY', canonicalHost: original.host });
    expect(await visit(custom)).toMatchObject({ kind: 'NOT_SERVED' });
    step('verify window links: renamed host redirects temporarily to the original; detached custom host is refused (not redirected)');
    expect(await seo.legacy('/p/d11-drill', {})).toMatchObject({ kind: 'REDIRECT', status: 302, location: `https://${original.host}/ar` });
    step('verify legacy link /p/d11-drill: 302 to the original host');
    const vEnd = (await registry.getSite(id))!.publicationVersion; expect(vEnd).toBeGreaterThan(v1);
    const rolledBackPurges = purges.slice(purgesBefore);
    expect(rolledBackPurges.length).toBeGreaterThan(0);
    for (const tags of rolledBackPurges) expect(tags).toContain(`site:${id}`);
    expect(rolledBackPurges.flat()).toEqual(expect.arrayContaining([`host:${original.host}`, `host:${custom}`, `host:${renamed.host}`]));
    step(`verify cache: version ${vEnd} is new (never reused), ${rolledBackPurges.length} purges sent covering site, original, renamed and custom hosts`);
    expect(restored.tls).toMatchObject({ state: 'ISSUED', certRef: original.tls.certRef });
    expect((await registry.getBinding(ins.bindingId))!).toMatchObject({ state: 'DETACHED', tls: expect.objectContaining({ certRef: 'fixture-cert-custom' }) });
    step('verify certificate records: included host has the wildcard ref; custom certificate ref kept on the detached row');
    expect(contentHash(rb.revision.model)).toBe(contentHash(d1.model));
    step('verify content: live revision equals revision 1');
    const after = await rows();
    expect(after.claims.filter((r) => r.id !== 'bk-4-mid-rollback')).toEqual(before.claims);
    expect(after.attributions.filter((r) => r.bookingId !== 'bk-4-mid-rollback')).toEqual(before.attributions);
    expect(after.claims).toHaveLength(4); expect(after.attributions).toHaveLength(4);
    await expect(book('bk-5-double', 10, 'MARKETPLACE', id, original.host)).rejects.toMatchObject({ code: 'SLOT_TAKEN' });
    step('verify bookings: bk-1..3 rows unchanged, bk-4 kept, a second booking of the bk-2 slot is refused');

    process.stdout.write(`\nD11 DRILL LOG\n${log.join('\n')}\n`);
  });
});
