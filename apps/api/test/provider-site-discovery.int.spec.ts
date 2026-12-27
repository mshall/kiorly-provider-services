import { createCtx, TestCtx } from './harness';
import { PrismaFactSource } from '../src/provider-site-discovery/measurement-source';
import { PrismaViewCounter } from '../src/provider-site-discovery/view-counter';
import { DiscoveryService } from '../src/provider-site-discovery/discovery.service';
import { PrismaSitesRepo } from '../src/provider-sites/prisma-sites-repo';
import { newJourney } from '../src/provider-sites/journey-core';
import type { SiteRecord } from '../src/provider-domains/provider-domains-public';

/** V6-J on a real database: the whole app boots with the new module, counters are atomic and figures match known synthetic rows. Synthetic data only. */
describe('provider site discovery and measurement (real database)', () => {
  let c: TestCtx;
  const site = { siteId: 'site-v6j', organizationId: 'org-v6j' } as SiteRecord;
  const window = { from: '2026-12-01', to: '2027-01-01' };
  const at = new Date('2026-12-10T09:00:00Z');
  const journey = (id: string, request: 'RECEIVED' | 'CONFIRMED') => ({ ...newJourney({ journeyId: id, correlationId: id, siteId: site.siteId, product: 'CLINIC', paymentRequired: false }), request }) as never;
  const booking = (id: string, over: { siteId?: string; organizationId?: string } = {}) => ({
    requestId: id, siteId: site.siteId, organizationId: site.organizationId, correlationId: id, requestKey: id, bookingId: `bk-${id}`, providerId: 'p', clinicId: 'cl', clinicianId: 'dr', typeId: 't', startsAt: at, endsAt: at,
    ownerSub: `owner-${id}`, ownerKind: 'PASSPORT', journey: journey(id, 'CONFIRMED'), channel: 'DIRECT_SUBDOMAIN', commercialSource: 'KIORLY_DIRECT', createdAt: at, updatedAt: at, ...over,
  });
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.app.close(); });

  it('resolves the discovery service in the application graph', () => { expect(c.get(DiscoveryService)).toBeDefined(); });

  it('counts concurrent renders in one row and keeps them out of the publishing history', async () => {
    const views = new PrismaViewCounter(c.prisma as never);
    await Promise.all(Array.from({ length: 20 }, () => views.add(site.siteId, '2026-12-10', 'DIRECT_SUBDOMAIN')));
    expect(await views.read(site.siteId, window.from, window.to)).toEqual([{ day: '2026-12-10', channel: 'DIRECT_SUBDOMAIN', count: 20 }]);
    const repo = new PrismaSitesRepo(c.prisma as never);
    await repo.addEvent({ siteId: site.siteId, event: 'PUBLISHED', actor: 'u' });
    expect((await repo.listEvents(site.siteId, 10)).map((e) => e.event)).toEqual(['PUBLISHED']);
  });

  it('reads only this site of this organisation and marks demo rows', async () => {
    for (const row of [booking('a'), booking('b'), booking('demo'), booking('other-site', { siteId: 'site-other' }), booking('other-org', { organizationId: 'org-other' })]) await c.prisma.clinicSiteBooking.create({ data: row });
    await c.prisma.demoMarker.create({ data: { tableName: 'ClinicSiteBooking', rowId: 'demo' } });
    const facts = await new PrismaFactSource(c.prisma as never, async (id) => (id === 'bk-a' ? 'NO_SHOW' : id === 'bk-b' ? null : 'CONFIRMED')).read(site, window);
    expect(facts.requests.map((r) => [r.id, r.noShow, r.synthetic, r.confirmed, r.source]).sort()).toEqual([
      ['a', true, false, true, 'DIRECT'], ['b', null, false, true, 'DIRECT'], ['demo', false, true, true, 'DIRECT'],
    ]);
    expect(facts.quotes).toEqual([]);
  });
});
