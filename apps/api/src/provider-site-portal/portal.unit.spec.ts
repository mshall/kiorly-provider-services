import { SlidingWindowLimiter } from '@kiorly/platform/common/rate-limit';
import type { Resolution } from '../provider-domains/provider-domains-public';
import { MemoryBookingSiteStore } from '../provider-site-booking/memory-store';
import { ProviderSiteBookingService } from '../provider-site-booking/provider-site-booking-public';
import { SITE_A, SITE_B, T0, at, build, slot } from '../provider-site-clinic/clinic-site.testkit';
import { refOf } from '../provider-site-clinic/clinic-site-core';
import { journeyLimits } from '../provider-site-journey/journey-limits';
import { GUEST_SESSION_HEADER, ProviderSiteJourneyService, type Caller } from '../provider-site-journey/journey.service';
import type { PublicProjection, StatusView } from '../provider-sites/provider-sites-public';
import { PORTAL_LINK_VAR, readTicketPath, ticketPath } from './portal-core';
import { ProviderSitePortalService, type Patient, type PortalDeps } from './portal.service';

/** The B04 threat cases against the REAL journey service, Clinic adapter, Clinic claim rule and V5-F handoff service (synthetic in-memory clinic and stores). */
const SITES = { 'a.test': SITE_A, 'b.test': SITE_B } as const;
const sv = refOf({ kind: 'SERVICE', providerId: 'p1', typeId: 't1' });
const sl = (h: number) => refOf({ kind: 'SLOT', providerId: 'p1', typeId: 't1', startsAt: at(h) });
const PHONE = '+201000000001';
const owner: Patient = { sub: 'sub-owner', phone: PHONE, phoneVerified: true, ip: '10.0.0.9' };

beforeAll(() => { process.env[PORTAL_LINK_VAR] = 'true'; process.env.PROVIDER_SITE_PLATFORM_ORIGIN = 'https://app.test.kiorly.example'; });
afterAll(() => { delete process.env[PORTAL_LINK_VAR]; delete process.env.PROVIDER_SITE_PLATFORM_ORIGIN; });

function setup() {
  const env = build();
  for (const p of env.backend.providers) env.backend.slotsBy.set(`${p.providerId}|t1`, [9, 10, 11, 12].map((h) => slot(h)));
  const clock = { now: T0 };
  const handoffs = new ProviderSiteBookingService(new MemoryBookingSiteStore(), 'https://app.test.kiorly.example', () => clock.now);
  const limiter = new SlidingWindowLimiter();
  const journey = new ProviderSiteJourneyService({
    resolve: async (h) => {
      const s = SITES[h['x-test-edge'] as keyof typeof SITES];
      return (s ? { kind: 'SERVE', action: 'RENDER', siteId: s.siteId, organizationId: s.organizationId, branchId: s.branchId } : { kind: 'NOT_SERVED' }) as Resolution;
    },
    projection: async () => ({ defaultLocale: 'ar', locales: ['ar', 'en'], products: [{ product: 'CLINIC', routePrefix: '/clinics', moduleRefs: ['clinic.booking'] }] }) as PublicProjection,
    gateway: env.gateway, limiter, limits: () => journeyLimits({}), sessionSecret: () => 'unit-secret', clientHash: (ip) => ip ?? 'none', now: () => clock.now,
    issueTicket: (siteId, returnPath) => handoffs.issueHandoff({ siteId, intent: 'SIGN_IN', returnPath, facts: { siteServes: true, canonicalHost: 'resolved', callerSub: null } }),
  });
  const deps: PortalDeps = {
    redeem: (ticket) => handoffs.redeemHandoff(ticket, { callerSub: null, siteServes: true, canonicalHost: 'ticket.invalid', expectedIntent: 'SIGN_IN' }),
    site: async (siteId) => { const s = Object.values(SITES).find((x) => x.siteId === siteId); return s ? { organizationId: s.organizationId, slug: `slug-${siteId}` } : null; },
    claim: (_p, i) => env.svc.claimGuest(i),
    owned: async (product, sub) => (product === 'CLINIC' ? [...env.store.recs.values()].filter((r) => r.ownerSub === sub && r.ownerKind === 'PASSPORT').map((r) => ({ siteId: r.siteId, organizationId: r.organizationId, branchId: r.branchId, requestId: r.requestId, createdAt: r.createdAt })) : []),
    status: (product, r, sub) => env.gateway.call<StatusView | null>({ siteId: r.siteId, organizationId: r.organizationId, branchId: r.branchId, product, source: 'DIRECT' }, 'STATUS', { locale: 'ar', actor: { kind: 'PASSPORT', subjectId: sub } }, { requestId: r.requestId }),
    limiter, clientHash: (ip) => ip ?? 'none',
  };
  const portal = new ProviderSitePortalService(deps);
  const who = (session?: string, host = 'a.test'): Caller => ({ ip: '10.0.0.1', headers: { 'x-test-edge': host, ...(session ? { [GUEST_SESSION_HEADER]: session } : {}) } });
  const session = async (host = 'a.test') => (await journey.session(who(undefined, host))).guestSession;
  const book = async (s: string, key = 'key-00000001', h = 10, phone = PHONE) => {
    const q = (await journey.quote(who(s), 'clinic', { serviceRefs: [sv], resourceRef: sl(h) })) as { quoteId: string };
    return journey.request(who(s), 'clinic', { quoteId: q.quoteId, consent: true, contact: { name: 'Test Patient', phone } }, key);
  };
  const ticket = async (s: string, requestId: string) => (await journey.portalLink(who(s), 'clinic', requestId)).url.split('/h/')[1]!;
  return { env, journey, portal, deps, clock, who, session, book, ticket };
}
const fail = async (p: Promise<unknown>): Promise<[number, string]> => {
  try { await p; } catch (e) { const a = e as { getStatus(): number; code: string }; return [a.getStatus(), a.code]; }
  return [200, 'NO_ERROR'];
};
const GONE: [number, string] = [404, 'LINK_NOT_AVAILABLE'];

describe('provider-site patient view and portal handoff (B04)', () => {
  it('links a request and shows it after the original session is gone', async () => {
    const t = setup(); const s = await t.session(); const ack = await t.book(s);
    const link = await t.journey.portalLink(t.who(s), 'clinic', ack.requestId);
    // only the opaque reference is in the URL
    expect(link.url).toMatch(/^https:\/\/app\.test\.kiorly\.example\/h\/ho_[A-Za-z0-9_-]{22}$/);
    expect(await t.portal.link(owner, { ticket: link.url.split('/h/')[1] })).toEqual({ linked: true });
    const { items } = await t.portal.requests(owner);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ product: 'clinic', reference: ack.requestId, site: `slug-${SITE_A.siteId}`, available: true, request: 'RECEIVED' });
    expect(Object.keys(items[0]!).sort()).toEqual(['available', 'createdAt', 'endsAt', 'fulfillment', 'payment', 'product', 'reference', 'release', 'request', 'site', 'startsAt', 'updatedAt']);
  });

  it('P1: with the link switch off nothing is issued', async () => {
    const t = setup(); const s = await t.session(); const ack = await t.book(s);
    process.env[PORTAL_LINK_VAR] = 'false';
    try { expect(await fail(t.journey.portalLink(t.who(s), 'clinic', ack.requestId))).toEqual([403, 'FEATURE_DISABLED']); } finally { process.env[PORTAL_LINK_VAR] = 'true'; }
  });

  it('P2/P8/P9: a request id alone gets nothing: no session, another guest, another site, unknown id', async () => {
    const t = setup(); const s = await t.session(); const ack = await t.book(s);
    expect(await fail(t.journey.portalLink(t.who(), 'clinic', ack.requestId))).toEqual([401, 'GUEST_SESSION_INVALID']);
    const other = await t.session();
    expect(await fail(t.journey.portalLink(t.who(other), 'clinic', ack.requestId))).toEqual([404, 'REQUEST_NOT_FOUND']);
    expect(await fail(t.journey.portalLink(t.who(s, 'b.test'), 'clinic', ack.requestId))).toEqual([401, 'GUEST_SESSION_INVALID']);
    expect(await fail(t.journey.portalLink(t.who(await t.session('b.test'), 'b.test'), 'clinic', ack.requestId))).toEqual([404, 'REQUEST_NOT_FOUND']);
    expect(await fail(t.journey.portalLink(t.who(s), 'clinic', 'nope'))).toEqual([404, 'REQUEST_NOT_FOUND']);
    expect(await fail(t.portal.link(owner, { requestId: ack.requestId }))).toEqual([400, 'INPUT_INVALID']);
    expect(await fail(t.portal.link(owner, { ticket: ack.requestId }))).toEqual(GONE);
  });

  it('P3: a matching verified phone alone reveals and links nothing', async () => {
    const t = setup(); await t.book(await t.session());
    expect((await t.portal.requests(owner)).items).toEqual([]);
    expect([...t.env.store.recs.values()][0]!.ownerKind).toBe('GUEST');
  });

  it('P4/P8: a leaked link in another account is refused, burned, and moves nothing', async () => {
    const t = setup(); const s = await t.session(); const ack = await t.book(s);
    const k = await t.ticket(s, ack.requestId);
    const thief: Patient = { sub: 'sub-thief', phone: '+201999999999', phoneVerified: true, ip: '10.0.0.8' };
    expect(await fail(t.portal.link(thief, { ticket: k }))).toEqual(GONE);
    expect(await fail(t.portal.link(owner, { ticket: k }))).toEqual(GONE);
    expect([...t.env.store.recs.values()][0]!.ownerKind).toBe('GUEST');
    expect((await t.portal.requests(thief)).items).toEqual([]);
  });

  it('P5/P13: without a verified phone claim nothing is linked and the ticket survives', async () => {
    const t = setup(); const s = await t.session(); const ack = await t.book(s);
    const k = await t.ticket(s, ack.requestId);
    for (const who of [{ ...owner, phoneVerified: false }, { ...owner, phone: null }]) {
      expect(await fail(t.portal.link(who, { ticket: k }))).toEqual([403, 'PHONE_VERIFICATION_REQUIRED']);
    }
    expect(await t.portal.link(owner, { ticket: k })).toEqual({ linked: true });
  });

  it('P6: single use, expiring, and only one of two concurrent redemptions wins', async () => {
    const t = setup(); const s = await t.session(); const ack = await t.book(s);
    const late = await t.ticket(s, ack.requestId);
    t.clock.now = new Date(T0.getTime() + 301_000);
    expect(await fail(t.portal.link(owner, { ticket: late }))).toEqual(GONE);
    t.clock.now = T0;
    const k = await t.ticket(s, ack.requestId);
    const both = await Promise.all([fail(t.portal.link(owner, { ticket: k })), fail(t.portal.link(owner, { ticket: k }))]);
    expect(both.map((r) => r[0]).sort()).toEqual([200, 404]);
    expect(await fail(t.portal.link(owner, { ticket: k }))).toEqual(GONE);
    expect(await fail(t.portal.link(owner, { ticket: `ho_${'A'.repeat(22)}` }))).toEqual(GONE);
  });

  it('P6: attempts per account are limited', async () => {
    const t = setup();
    for (let i = 0; i < 10; i++) expect(await fail(t.portal.link(owner, { ticket: `ho_${'B'.repeat(22)}` }))).toEqual(GONE);
    expect(await fail(t.portal.link(owner, { ticket: `ho_${'B'.repeat(22)}` }))).toEqual([429, 'GROWTH_RATE_LIMITED']);
  });

  it('P7: a linked request is no longer the guest\'s, and an older ticket cannot move it to another account', async () => {
    const t = setup(); const s = await t.session(); const ack = await t.book(s);
    const older = await t.ticket(s, ack.requestId);
    const newer = await t.ticket(s, ack.requestId);
    await t.portal.link(owner, { ticket: newer });
    // a second account holding the same number (recycled or shared phone)
    const second: Patient = { ...owner, sub: 'sub-second', ip: '10.0.0.7' };
    expect(await fail(t.portal.link(second, { ticket: older }))).toEqual(GONE);
    expect(await fail(t.journey.portalLink(t.who(s), 'clinic', ack.requestId))).toEqual([404, 'REQUEST_NOT_FOUND']);
    expect((await t.portal.requests(second)).items).toEqual([]);
    expect((await t.portal.requests(owner)).items).toHaveLength(1);
  });

  it('P11: founder-gated and unsupported products are refused', async () => {
    const t = setup(); const s = await t.session();
    for (const p of ['dental', 'radiology', 'nursing', 'pharmacy']) expect(await fail(t.journey.portalLink(t.who(s), p, 'x'))).toEqual([404, 'PRODUCT_NOT_AVAILABLE']);
  });

  it('a product system that cannot answer is shown as unavailable, never as a status', async () => {
    const t = setup(); const s = await t.session(); const ack = await t.book(s);
    await t.portal.link(owner, { ticket: await t.ticket(s, ack.requestId) });
    t.deps.status = async () => { throw new Error('down'); };
    expect((await t.portal.requests(owner)).items[0]).toEqual(expect.objectContaining({ available: false, reference: ack.requestId }));
    expect((await t.portal.requests(owner)).items[0]).not.toHaveProperty('request');
  });

  it('the ticket path accepts only its own shape', () => {
    expect(readTicketPath(ticketPath('LAB', 'ord_1')!)).toEqual({ product: 'LAB', requestId: 'ord_1' });
    for (const p of ['/patient', '/patient/appointments/x', '/patient/site-requests/dental/x', '/patient/site-requests/clinic/a/b']) expect(readTicketPath(p)).toBeNull();
    expect(ticketPath('CLINIC', '../x')).toBeNull();
  });
});

describe('the page is told about linking only when it can complete (B04b)', () => {
  const ORIGIN = 'PROVIDER_SITE_PLATFORM_ORIGIN';
  const before = process.env[ORIGIN];
  afterAll(() => { if (before === undefined) delete process.env[ORIGIN]; else process.env[ORIGIN] = before; process.env[PORTAL_LINK_VAR] = 'true'; });

  it('needs the switch and a controlled https origin; names only linkable products with an adapter', async () => {
    const t = setup();
    const caps = () => t.journey.capabilities(t.who()) as Promise<{ accountLink?: string[] }>;
    for (const [on, origin] of [['false', 'https://app.test.kiorly.example'], ['true', ''], ['true', 'http://app.test.kiorly.example'], ['true', 'https://app.test.kiorly.example/path']]) {
      process.env[PORTAL_LINK_VAR] = on; process.env[ORIGIN] = origin;
      expect(await caps()).not.toHaveProperty('accountLink');
      expect(await fail(t.journey.portalLink(t.who(await t.session()), 'clinic', 'csr_x'))).toEqual([403, 'FEATURE_DISABLED']);
    }
    process.env[PORTAL_LINK_VAR] = 'true'; process.env[ORIGIN] = 'https://app.test.kiorly.example';
    // the fixture gateway has the Clinic adapter only
    expect((await caps()).accountLink).toEqual(['clinic']);
  });
});
