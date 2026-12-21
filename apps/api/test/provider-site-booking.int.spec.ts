import { createCtx, TestCtx } from './harness';
import { PrismaBookingSiteStore } from '../src/provider-site-booking/prisma-store';
import { ProviderSiteBookingService, SiteBookingError } from '../src/provider-site-booking/provider-site-booking.service';

/** PROVIDER SITES V5-F on a real database: unique indexes decide the last-slot race, the single-use handoff and write-once attribution. Synthetic data only. */
describe('provider site booking (real database)', () => {
  let c: TestCtx; let svc: ProviderSiteBookingService; let store: PrismaBookingSiteStore;
  const direct = { version: 'direct-v1', contracted: false, percentBps: 0 };
  const attr = (via: 'SITE_HOST' | 'MARKETPLACE') => ({ entry: via === 'SITE_HOST' ? { via, host: 'dr-synthetic.test.example', siteId: 'site-syn', branchId: null, hostOrigin: 'INCLUDED' as const } : { via, siteId: 'site-syn', branchId: null, listingId: 'l1', listingActive: true }, direct, marketplace: { version: 'mkt-v1' } });
  const slot = { clinicianId: 'clin-syn', startsAtIso: '2027-02-01T09:00:00.000Z' };
  beforeAll(async () => { c = await createCtx(); store = new PrismaBookingSiteStore(c.prisma as never); svc = new ProviderSiteBookingService(store, 'https://app.test.example'); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await c.prisma.providerSlotClaim.deleteMany(); await c.prisma.providerBookingAttribution.deleteMany(); await c.prisma.providerSiteHandoff.deleteMany(); });

  it('the last slot through direct and Marketplace: one booking, one attribution', async () => {
    const r = await Promise.allSettled([svc.recordBooking({ bookingId: 'bk-d', ...slot, attribution: attr('SITE_HOST') }), svc.recordBooking({ bookingId: 'bk-m', ...slot, attribution: attr('MARKETPLACE') })]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(((r.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason as SiteBookingError).code).toBe('SLOT_TAKEN');
    expect(await c.prisma.providerBookingAttribution.count()).toBe(1);
    expect(await c.prisma.providerSlotClaim.count()).toBe(1);
  });
  it('release frees the slot; the old attribution row stays unchanged', async () => {
    await svc.recordBooking({ bookingId: 'bk-1', ...slot, attribution: attr('SITE_HOST') });
    await svc.releaseBooking('bk-1');
    await svc.recordBooking({ bookingId: 'bk-2', ...slot, attribution: attr('MARKETPLACE') });
    expect((await store.getAttribution('bk-1'))?.channel).toBe('DIRECT_SUBDOMAIN');
    expect((await store.getAttribution('bk-2'))?.channel).toBe('MARKETPLACE');
  });
  it('attribution is write-once: a second write returns the stored row', async () => {
    await svc.recordBooking({ bookingId: 'bk-1', ...slot, attribution: attr('SITE_HOST') });
    const again = await store.saveAttribution('bk-1', { channel: 'MARKETPLACE', commercialSource: 'KIORLY_DIRECT', siteId: 'other', branchId: null, hostAtBooking: null, campaign: {}, agreementVersion: 'v', directCommissionBps: null });
    expect(again.created).toBe(false); expect(again.stored.channel).toBe('DIRECT_SUBDOMAIN');
  });
  it('a handoff is consumed once, only by the bound patient, and is stored hashed', async () => {
    const i = await svc.issueHandoff({ siteId: 'site-syn', intent: 'PAY', returnPath: '/book/confirm', facts: { siteServes: true, canonicalHost: 'dr-synthetic.test.example', callerSub: 'pat-syn' } });
    if (!i.ok) throw new Error('issue failed');
    const f = { callerSub: 'pat-syn', siteServes: true, canonicalHost: 'dr-synthetic.test.example' };
    expect(await svc.redeemHandoff(i.ref, { ...f, callerSub: 'pat-other' })).toEqual({ ok: false, code: 'WRONG_PATIENT' });
    const r = await Promise.all([svc.redeemHandoff(i.ref, f), svc.redeemHandoff(i.ref, f)]);
    expect(r.filter((x) => x.ok)).toHaveLength(1);
    const row = await c.prisma.providerSiteHandoff.findFirstOrThrow();
    expect(JSON.stringify(row)).not.toContain(i.ref); expect(JSON.stringify(row)).not.toContain('pat-syn');
  });
});
