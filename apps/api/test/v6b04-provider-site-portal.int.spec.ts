import { createCtx, TestCtx } from './harness';
import { phoneHash } from '../src/provider-site-clinic/clinic-site-core';
import { phoneHash as labPhoneHash } from '../src/provider-site-lab/lab-site-core';
import { ProviderSiteBookingService } from '../src/provider-site-booking/provider-site-booking-public';
import { PrismaRegistry } from '../src/provider-domains/prisma-registry';
import { PrismaSitesRepo } from '../src/provider-sites/prisma-sites-repo';
import { buildEngine } from '../src/provider-sites/testkit';

/** V6 B04 on the real application graph and database: sign-in, both switches, the verified-phone claim read from the token, single use, ownership move. Synthetic data only. */
const BASE = '/api/v1/public/provider-sites/portal';
const PHONE = '+201000000077';

describe('provider-site patient portal (real application)', () => {
  let c: TestCtx;
  const vars = ['PROVIDER_SITES_ENABLED', 'PROVIDER_SITE_PORTAL_LINK_ENABLED', 'PROVIDER_SITE_PLATFORM_ORIGIN'] as const;
  const before = Object.fromEntries(vars.map((v) => [v, process.env[v]]));
  beforeAll(async () => { process.env.PROVIDER_SITE_PLATFORM_ORIGIN = 'https://app.test.kiorly.example'; c = await createCtx(); });
  beforeEach(() => { process.env.PROVIDER_SITES_ENABLED = 'true'; process.env.PROVIDER_SITE_PORTAL_LINK_ENABLED = 'true'; });
  afterAll(async () => { await c.app.close(); for (const v of vars) { if (before[v] === undefined) delete process.env[v]; else process.env[v] = before[v]; } });

  const bearer = async (sub: string, phone: string, claims: Record<string, unknown> = { phone_number_verified: true }) => ({ authorization: `Bearer ${await c.token({ sub, phone, claims })}` });

  it('needs sign-in, and both switches', async () => {
    expect((await c.http().get(`${BASE}/requests`)).status).toBe(401);
    expect((await c.http().post(`${BASE}/links`).send({ ticket: 'x' })).status).toBe(401);
    for (const off of ['PROVIDER_SITES_ENABLED', 'PROVIDER_SITE_PORTAL_LINK_ENABLED']) {
      process.env[off] = 'false';
      const r = await c.http().get(`${BASE}/requests`).set(await bearer('sub_b04_a', PHONE));
      expect([r.status, r.body.code, r.headers['cache-control']]).toEqual([403, 'FEATURE_DISABLED', 'no-store']);
      process.env[off] = 'true';
    }
  });

  it('claims with a verified phone only, once, and lists only the owner\'s requests', async () => {
    const e = await buildEngine({ repo: new PrismaSitesRepo(c.prisma as never), registry: new PrismaRegistry(c.prisma as never) });
    const site = await e.provision('v6b04-sample', 'org-v6b04');
    const at = new Date(Date.now() + 86_400_000);
    await c.prisma.clinicSiteBooking.create({ data: {
      requestId: 'csr_v6b04', siteId: site.siteId, organizationId: 'org-v6b04', correlationId: 'corr', requestKey: 'rk', bookingId: 'bk_v6b04', providerId: 'p', clinicId: 'cl', clinicianId: 'cn', typeId: 't',
      startsAt: at, endsAt: new Date(at.getTime() + 1_800_000), ownerSub: 'guest:abc', ownerKind: 'GUEST', guestSessionHash: 'h', contactPhoneHash: phoneHash(site.siteId, PHONE),
      journey: { request: 'RECEIVED', payment: 'NOT_REQUIRED', fulfillment: 'NOT_STARTED', release: 'NOT_APPLICABLE' }, channel: 'DIRECT', commercialSource: 'KIORLY_DIRECT',
    } });
    const ticket = async () => {
      const out = await c.get(ProviderSiteBookingService).issueHandoff({ siteId: site.siteId, intent: 'SIGN_IN', returnPath: '/patient/site-requests/clinic/csr_v6b04', facts: { siteServes: true, canonicalHost: 'resolved', callerSub: null } });
      if (!out.ok) throw new Error(out.code);
      return out.url.split('/h/')[1]!;
    };
    const post = (who: Record<string, string>, body: Record<string, unknown>) => c.http().post(`${BASE}/links`).set(who).send(body);

    const k = await ticket();
    for (const claims of [{}, { phone_number_verified: false }, { phone_number_verified: 'false' }]) {
      const r = await post(await bearer('sub_b04_owner', PHONE, claims), { ticket: k });
      expect([r.status, r.body.code]).toEqual([403, 'PHONE_VERIFICATION_REQUIRED']);
    }
    const thief = await post(await bearer('sub_b04_thief', '+201999999999'), { ticket: k });
    expect([thief.status, thief.body.code]).toEqual([404, 'LINK_NOT_AVAILABLE']);
    expect((await post(await bearer('sub_b04_owner', PHONE), { ticket: k })).status).toBe(404);
    expect((await c.prisma.clinicSiteBooking.findUniqueOrThrow({ where: { requestId: 'csr_v6b04' } })).ownerKind).toBe('GUEST');

    const fresh = await ticket();
    const ok = await post(await bearer('sub_b04_owner', PHONE, { phone_number_verified: 'true' }), { ticket: fresh });
    expect([ok.status, ok.body]).toEqual([200, { linked: true }]);
    expect((await post(await bearer('sub_b04_owner', PHONE), { ticket: fresh })).status).toBe(404);
    const row = await c.prisma.clinicSiteBooking.findUniqueOrThrow({ where: { requestId: 'csr_v6b04' } });
    expect([row.ownerSub, row.ownerKind, row.guestSessionHash]).toEqual(['sub_b04_owner', 'PASSPORT', null]);

    const mine = await c.http().get(`${BASE}/requests`).set(await bearer('sub_b04_owner', PHONE));
    expect(mine.status).toBe(200);
    expect(mine.body.items.map((i: { reference: string; product: string }) => [i.product, i.reference])).toEqual([['clinic', 'csr_v6b04']]);
    expect(JSON.stringify(mine.body)).not.toContain(PHONE);
    // the same phone on another account, without a ticket, sees nothing
    expect((await c.http().get(`${BASE}/requests`).set(await bearer('sub_b04_other', PHONE))).body).toEqual({ items: [] });
  });

  it('claims a Lab order under the same rule', async () => {
    const e = await buildEngine({ repo: new PrismaSitesRepo(c.prisma as never), registry: new PrismaRegistry(c.prisma as never) });
    const site = await e.provision('v6b04-lab', 'org-v6b04l');
    await c.prisma.labSiteOrder.create({ data: {
      orderId: 'lso_v6b04', siteId: site.siteId, organizationId: 'org-v6b04l', correlationId: 'corr', requestKey: 'rk', quoteId: 'lq', bookingId: 'lb_v6b04', labId: 'lab', ownerSub: 'guest:lab', ownerKind: 'GUEST', guestSessionHash: 'h',
      contactPhoneHash: labPhoneHash(site.siteId, PHONE), journey: { request: 'RECEIVED', payment: 'NOT_REQUIRED', fulfillment: 'NOT_STARTED', release: 'NOT_APPLICABLE' }, commercialSource: 'KIORLY_DIRECT', specimen: {}, seenEvents: [],
    } });
    const out = await c.get(ProviderSiteBookingService).issueHandoff({ siteId: site.siteId, intent: 'SIGN_IN', returnPath: '/patient/site-requests/lab/lso_v6b04', facts: { siteServes: true, canonicalHost: 'resolved', callerSub: null } });
    if (!out.ok) throw new Error(out.code);
    const who = await bearer('sub_b04_lab', PHONE);
    const linked = await c.http().post(`${BASE}/links`).set(who).send({ ticket: out.url.split('/h/')[1] });
    expect([linked.status, linked.body]).toEqual([200, { linked: true }]);
    expect((await c.prisma.labSiteOrder.findUniqueOrThrow({ where: { orderId: 'lso_v6b04' } })).ownerSub).toBe('sub_b04_lab');
    const mine = await c.http().get(`${BASE}/requests`).set(who);
    expect(mine.body.items.map((i: { product: string; reference: string }) => [i.product, i.reference])).toEqual([['lab', 'lso_v6b04']]);
  });
});
