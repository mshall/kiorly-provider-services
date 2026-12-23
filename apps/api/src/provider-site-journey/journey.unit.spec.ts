import { SlidingWindowLimiter } from '@kiorly/platform/common/rate-limit';
import type { Resolution } from '../provider-domains/provider-domains-public';
import { SITE_A, SITE_B, T0, at, build, slot } from '../provider-site-clinic/clinic-site.testkit';
import { refOf } from '../provider-site-clinic/clinic-site-core';
import { AdapterError, type PublicProjection } from '../provider-sites/provider-sites-public';
import { journeyLimits, type JourneyLimits } from './journey-limits';
import { issueGuestSession, readGuestSession } from './journey-session';
import { GUEST_SESSION_HEADER, ProviderSiteJourneyService, publicError, type Caller } from './journey.service';

/** The B01 threat cases against the REAL adapter gateway and Clinic adapter (synthetic in-memory clinic). The registry resolution is a double keyed on a header the "edge" sets. */
const SECRET = 'unit-secret';
const SITES = { 'a.test': SITE_A, 'b.test': SITE_B } as const;
const WIN = { from: at(0, 0, 22), to: at(23, 0, 22) };
const sv = refOf({ kind: 'SERVICE', providerId: 'p1', typeId: 't1' });
const sl = (h: number) => refOf({ kind: 'SLOT', providerId: 'p1', typeId: 't1', startsAt: at(h) });
const contact = { name: 'Test Patient', phone: '+201000000001' };

function setup(o: { limits?: Partial<JourneyLimits>; products?: PublicProjection['products'] } = {}) {
  const env = build();
  for (const p of env.backend.providers) env.backend.slotsBy.set(`${p.providerId}|t1`, [9, 10, 11, 12].map((h) => slot(h)));
  const state = { products: o.products ?? ([{ product: 'CLINIC', routePrefix: '/clinics', moduleRefs: ['clinic.booking'] }] as PublicProjection['products']), action: 'RENDER' as 'RENDER' | 'REDIRECT_TEMPORARY', now: T0, projectionReads: 0 };
  const limiter = new SlidingWindowLimiter();
  const svc = new ProviderSiteJourneyService({
    resolve: async (h) => {
      const s = SITES[h['x-test-edge'] as keyof typeof SITES];
      if (!s) return { kind: 'NOT_SERVED', reason: 'UNTRUSTED_INGRESS', host: null, httpStatus: 421 } as Resolution;
      return { kind: 'SERVE', action: state.action, siteId: s.siteId, organizationId: s.organizationId, branchId: s.branchId } as Resolution;
    },
    projection: async () => { state.projectionReads++; return { defaultLocale: 'ar', locales: ['ar', 'en'], products: state.products } as PublicProjection; },
    gateway: env.gateway, limiter, limits: () => ({ ...journeyLimits({}), ...o.limits }), sessionSecret: () => SECRET, clientHash: (ip) => ip ?? 'none', now: () => state.now,
  });
  const who = (host = 'a.test', session?: string, ip = '10.0.0.1'): Caller => ({ ip, headers: { 'x-test-edge': host, host: 'b.test', ...(session ? { [GUEST_SESSION_HEADER]: session } : {}) } });
  const session = async (host = 'a.test') => (await svc.session(who(host))).guestSession;
  const quote = async (s: string, h = 10, host = 'a.test') => (await svc.quote(who(host, s), 'clinic', { serviceRefs: [sv], resourceRef: sl(h) })) as { quoteId: string };
  const book = async (s: string, key: string, h = 10, host = 'a.test') => svc.request(who(host, s), 'clinic', { quoteId: (await quote(s, h, host)).quoteId, consent: true, contact }, key);
  return { env, svc, state, who, session, quote, book };
}
const fail = async (p: Promise<unknown>): Promise<[number, string]> => {
  try { await p; } catch (e) { const a = e as { getStatus(): number; code: string }; return [a.getStatus(), a.code]; }
  return [200, 'NO_ERROR'];
};

describe('public patient journey (B01)', () => {
  it('walks catalog, availability, quote, request, status, cancel for a guest', async () => {
    const t = setup();
    expect((await t.svc.capabilities(t.who())).products).toEqual([{ product: 'clinic', open: true }]);
    expect(((await t.svc.catalog(t.who(), 'clinic', {})) as { items: unknown[] }).items.length).toBeGreaterThan(0);
    expect(((await t.svc.availability(t.who(), 'clinic', { serviceRef: sv, ...WIN })) as { options: unknown[] }).options.length).toBeGreaterThan(0);
    const s = await t.session();
    const ack = await t.book(s, 'key-00000001');
    expect(Object.keys(ack).sort()).toEqual(['correlationId', 'expectedResponse', 'paymentRequired', 'requestId', 'reservationExpiresAt', 'state']);
    expect(ack.state).toBe('RECEIVED');
    const st = await t.svc.status(t.who('a.test', s), 'clinic', ack.requestId);
    expect(Object.keys(st).sort()).toEqual(['endsAt', 'fulfillment', 'payment', 'release', 'request', 'requestId', 'startsAt', 'updatedAt']);
    expect((await t.svc.cancel(t.who('a.test', s), 'clinic', ack.requestId, {}, 'key-cancel-01')).request).toBe('CANCELLED');
    expect(t.env.bs.claimedKeys()).toEqual([]);
  });

  it('T2: no tenant without the signed edge, on an alias host, or from Host', async () => {
    const t = setup();
    expect(await fail(t.svc.session({ ip: '1', headers: { host: 'a.test' } }))).toEqual([404, 'SITE_NOT_AVAILABLE']);
    t.state.action = 'REDIRECT_TEMPORARY';
    expect(await fail(t.svc.catalog(t.who(), 'clinic', {}))).toEqual([404, 'SITE_NOT_AVAILABLE']);
    expect(t.state.projectionReads).toBe(0);
  });

  it('T3: client tenant, branch, actor, price and unlisted fields are refused before any adapter', async () => {
    const t = setup(); const s = await t.session(); const q = await t.quote(s);
    for (const extra of [{ siteId: 'site-b' }, { organizationId: 'org-b' }, { branchId: 'x' }, { actor: { kind: 'PASSPORT' } }, { correlationId: 'c' }, { price: 1 }]) {
      expect(await fail(t.svc.quote(t.who('a.test', s), 'clinic', { serviceRefs: [sv], resourceRef: sl(11), ...extra }))).toEqual([400, 'FIELD_NOT_ALLOWED']);
    }
    for (const extra of [{ payload: { rebookOf: 'x' } }, { address: {} }, { documents: [] }, { contact: { ...contact, email: 'a@b.test' } }]) {
      expect(await fail(t.svc.request(t.who('a.test', s), 'clinic', { quoteId: q.quoteId, consent: true, contact, ...extra }, 'key-00000002'))).toEqual([400, 'FIELD_NOT_ALLOWED']);
    }
    expect(await fail(t.svc.request(t.who('a.test', s), 'clinic', { quoteId: q.quoteId, contact }, 'key-00000002'))).toEqual([400, 'CONSENT_REQUIRED']);
    expect(t.env.store.recs.size).toBe(0);
  });

  it('T4: an unpublished, unentitled or unknown product is closed; an existing request stays cancellable', async () => {
    const t = setup(); const s = await t.session(); const ack = await t.book(s, 'key-00000003');
    t.state.products = [{ product: 'CLINIC', routePrefix: '/clinics', moduleRefs: ['clinic.practitioners'] }];
    expect((await t.svc.capabilities(t.who())).products).toEqual([{ product: 'clinic', open: false }]);
    expect(await fail(t.svc.catalog(t.who(), 'clinic', {}))).toEqual([404, 'PRODUCT_NOT_AVAILABLE']);
    expect(await fail(t.svc.quote(t.who('a.test', s), 'clinic', { serviceRefs: [sv], resourceRef: sl(11) }))).toEqual([404, 'PRODUCT_NOT_AVAILABLE']);
    for (const p of ['lab', 'CLINIC', 'constructor', '__proto__']) expect(await fail(t.svc.catalog(t.who(), p, {}))).toEqual([404, 'PRODUCT_NOT_AVAILABLE']);
    expect((await t.svc.status(t.who('a.test', s), 'clinic', ack.requestId)).requestId).toBe(ack.requestId);
    expect((await t.svc.cancel(t.who('a.test', s), 'clinic', ack.requestId, {}, 'key-cancel-02')).requestId).toBe(ack.requestId);
    // published and entitled but no adapter registered: closed, not an empty success
    t.state.products = [{ product: 'LAB', routePrefix: '/lab', moduleRefs: ['lab.booking'] }];
    expect(await fail(t.svc.catalog(t.who(), 'lab', {}))).toEqual([503, 'OPERATION_UNAVAILABLE']);
  });

  it('T13: a product system that cannot answer the published view is closed, not empty', async () => {
    const t = setup();
    (t.svc as unknown as { d: { projection: unknown } }).d.projection = async () => { throw new Error('backend down'); };
    expect(await fail(t.svc.catalog(t.who(), 'clinic', {}))).toEqual([503, 'TEMPORARILY_UNAVAILABLE']);
  });

  it('T5: another guest, another site, an unknown id and a forged or expired session get nothing', async () => {
    const t = setup(); const s = await t.session(); const other = await t.session(); const onB = await t.session('b.test');
    const ack = await t.book(s, 'key-00000004');
    const answers = [
      await fail(t.svc.status(t.who('a.test', other), 'clinic', ack.requestId)),
      await fail(t.svc.status(t.who('a.test', other), 'clinic', 'csr_999')),
      await fail(t.svc.status(t.who('b.test', onB), 'clinic', ack.requestId)),
      await fail(t.svc.cancel(t.who('a.test', other), 'clinic', ack.requestId, {}, 'key-cancel-03')),
      await fail(t.svc.cancel(t.who('b.test', onB), 'clinic', ack.requestId, {}, 'key-cancel-04')),
    ];
    for (const a of answers) expect(a).toEqual([404, 'REQUEST_NOT_FOUND']);
    // a session of site A is not a session on site B
    expect(await fail(t.svc.status(t.who('b.test', s), 'clinic', ack.requestId))).toEqual([401, 'GUEST_SESSION_INVALID']);
    for (const bad of [undefined, 'x', `${s.slice(0, -2)}AA`, s.replace('v1.', 'v2.')]) expect(await fail(t.svc.status(t.who('a.test', bad), 'clinic', ack.requestId))).toEqual([401, 'GUEST_SESSION_INVALID']);
    t.state.now = new Date(T0.getTime() + 8 * 86_400_000);
    expect(await fail(t.svc.status(t.who('a.test', s), 'clinic', ack.requestId))).toEqual([401, 'GUEST_SESSION_INVALID']);
    const own = issueGuestSession(SECRET, 'site-a', T0);
    expect(readGuestSession('other', 'site-a', own.guestSession, T0)).toBeNull();
  });

  it('T6, T7: idempotent for its owner, never a replay for another guest, refused on changed input', async () => {
    const t = setup(); const s = await t.session(); const other = await t.session();
    const q = await t.quote(s);
    const body = { quoteId: q.quoteId, consent: true, contact };
    const first = await t.svc.request(t.who('a.test', s), 'clinic', body, 'shared-key-1');
    expect(await t.svc.request(t.who('a.test', s), 'clinic', body, 'shared-key-1')).toEqual(first);
    expect(t.env.store.recs.size).toBe(1);
    // the same key and body from another session is its own namespace: it sees neither the answer nor the quote
    expect(await fail(t.svc.request(t.who('a.test', other), 'clinic', body, 'shared-key-1'))).toEqual([404, 'QUOTE_NOT_FOUND']);
    expect(await fail(t.svc.request(t.who('a.test', s), 'clinic', { ...body, contact: { ...contact, name: 'Someone Else' } }, 'shared-key-1'))).toEqual([409, 'IDEMPOTENCY_MISMATCH']);
    expect(await fail(t.svc.request(t.who('a.test', s), 'clinic', body, undefined))).toEqual([400, 'IDEMPOTENCY_KEY_REQUIRED']);
    expect(await fail(t.svc.cancel(t.who('a.test', s), 'clinic', first.requestId, {}, 'short'))).toEqual([400, 'IDEMPOTENCY_KEY_REQUIRED']);
    const c1 = await t.svc.cancel(t.who('a.test', s), 'clinic', first.requestId, {}, 'key-cancel-05');
    expect(await t.svc.cancel(t.who('a.test', s), 'clinic', first.requestId, {}, 'key-cancel-05')).toEqual(c1);
  });

  it('T7: a concurrent duplicate is told it is in progress and books once', async () => {
    const t = setup(); const s = await t.session(); const q = await t.quote(s);
    const body = { quoteId: q.quoteId, consent: true, contact };
    const r = await Promise.allSettled([t.svc.request(t.who('a.test', s), 'clinic', body, 'race-key-01'), t.svc.request(t.who('a.test', s), 'clinic', body, 'race-key-01')]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect((r.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason.code).toBe('IN_PROGRESS');
    expect(t.env.store.recs.size).toBe(1);
  });

  it('T8: limits per address, per site, per session and per phone; a broken limiter closes', async () => {
    const perIp = setup({ limits: { sessionPerMinIp: 2 } });
    await perIp.session(); await perIp.session();
    expect(await fail(perIp.session())).toEqual([429, 'GROWTH_RATE_LIMITED']);
    expect((await perIp.svc.session(perIp.who('a.test', undefined, '10.0.0.2'))).guestSession).toBeTruthy();

    const perSite = setup({ limits: { readPerMinSite: 1 } });
    await perSite.svc.catalog(perSite.who(), 'clinic', {});
    expect(await fail(perSite.svc.catalog(perSite.who('a.test', undefined, '10.0.0.9'), 'clinic', {}))).toEqual([429, 'GROWTH_RATE_LIMITED']);

    const perSession = setup({ limits: { requestPerHourSession: 1 } });
    const s = await perSession.session(); await perSession.book(s, 'key-00000005');
    expect(await fail(perSession.book(s, 'key-00000006', 11))).toEqual([429, 'GROWTH_RATE_LIMITED']);

    const perPhone = setup({ limits: { requestPerDayPhone: 1 } });
    await perPhone.book(await perPhone.session(), 'key-00000007');
    expect(await fail(perPhone.book(await perPhone.session(), 'key-00000008', 11))).toEqual([429, 'GROWTH_RATE_LIMITED']);

    const broken = setup();
    (broken.svc as unknown as { d: { limiter: unknown } }).d.limiter = { hit: async () => { throw new Error('db down'); } };
    expect(await fail(broken.svc.session(broken.who()))).toEqual([503, 'TEMPORARILY_UNAVAILABLE']);
  });

  it('T9, T11: hostile or oversized input is refused', async () => {
    const t = setup(); const s = await t.session();
    for (const body of [{ search: 'x'.repeat(81) }, { search: '<script>' }, { cursor: '-1' }, { locale: 'xx' }, [], 'x']) expect((await fail(t.svc.catalog(t.who(), 'clinic', body)))[0]).toBe(400);
    expect(await fail(t.svc.availability(t.who(), 'clinic', { serviceRef: sv, from: at(0), to: '2027-03-01T00:00:00Z' }))).toEqual([400, 'WINDOW_INVALID']);
    expect((await fail(t.svc.quote(t.who('a.test', s), 'clinic', { serviceRefs: Array(21).fill(sv) })))[0]).toBe(400);
    expect((await fail(t.svc.request(t.who('a.test', s), 'clinic', { quoteId: 'q', consent: true, contact: { name: 'A B', phone: 'call me' } }, 'key-00000009')))[0]).toBe(400);
  });

  it('T12, T13: only a stable code leaves; unwired and unknown failures are closed states', async () => {
    const answer = (e: AdapterError) => { const a = publicError(e); return [a.getStatus(), a.code, JSON.stringify(a.getResponse())] as const; };
    const leak = answer(new AdapterError('ADAPTER_FAILED', 'connect ECONNREFUSED 10.1.2.3 password=x'));
    expect(leak.slice(0, 2)).toEqual([503, 'TEMPORARILY_UNAVAILABLE']);
    expect(leak[2]).not.toContain('10.1.2.3');
    expect(answer(new AdapterError('ADAPTER_FAILED', 'm', { code: 'P2002' })).slice(0, 2)).toEqual([503, 'TEMPORARILY_UNAVAILABLE']);
    const wired = answer(new AdapterError('ADAPTER_FAILED', 'm', { code: 'PRACTICE_SYSTEM_NOT_WIRED', contactPhone: '123' }));
    expect(wired.slice(0, 2)).toEqual([503, 'PRACTICE_SYSTEM_NOT_WIRED']);
    expect(wired[2]).toContain('"closed":true');
    expect(wired[2]).not.toContain('123');
    for (const c of ['UNSUPPORTED', 'NOT_YET', 'NO_ADAPTER'] as const) expect(answer(new AdapterError(c, 'm')).slice(0, 2)).toEqual([503, 'OPERATION_UNAVAILABLE']);
  });
});
