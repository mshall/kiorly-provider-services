import { createCtx, TestCtx } from './harness';
import { ProviderDomainsService } from '../src/provider-domains/provider-domains-public';
import { ClinicSiteService } from '../src/provider-site-clinic/provider-site-clinic-public';
import { PrismaActionLedger } from '../src/provider-site-worklist/ledger';

/** V6-B03 on the real application graph and database: sign-in, the switch, live relationship checks, the stored request and the ledger. Synthetic data only. */
const BASE = '/api/v1/provider/my-website/requests';
const ORG = 'org-v6b03';

describe('staff worklist for site requests (real application)', () => {
  let c: TestCtx;
  let siteId: string;
  const before = process.env.PROVIDER_SITES_ENABLED;
  const relate = (sourceId: string, type: string, permissions: string[], targetId = ORG, extra: Record<string, unknown> = {}) =>
    c.prisma.identityRelationship.create({ data: { type, sourceKind: 'ACCOUNT', sourceId, targetKind: 'ORGANIZATION', targetId, permissions, status: 'ACTIVE', requestedBy: 'seed', requestedSide: 'SOURCE', ...extra } });
  const journey = { journeyId: 'csr_v6b03', correlationId: 'corr-v6b03', siteId: '', product: 'CLINIC', request: 'RECEIVED', payment: 'NOT_REQUIRED', fulfillment: 'NOT_STARTED', release: 'NOT_RELEASED', seq: { request: 0, payment: 0, fulfillment: 0, release: 0 }, seen: [], reservation: { held: false, expiresAt: null }, emitted: [], version: 1 };

  beforeAll(async () => {
    c = await createCtx();
    ({ site: { siteId } } = await c.get(ProviderDomainsService).provisionSite({ sub: 'u-v6b03', organizationIds: [ORG], ops: false }, { organizationId: ORG, market: 'EG', branchId: null, slug: 'v6b03-sample' }));
    await relate('v6b03-staff', 'EMPLOYED_BY', ['VIEW_ORG', 'SCHEDULE']);
    await relate('v6b03-viewer', 'MEMBER_OF', ['VIEW_ORG']);
    await relate('v6b03-gone', 'EMPLOYED_BY', ['SCHEDULE'], ORG, { status: 'REVOKED' });
    await relate('v6b03-other', 'EMPLOYED_BY', ['SCHEDULE'], 'org-other');
    await c.prisma.clinicSiteBooking.create({ data: { requestId: 'csr_v6b03', siteId, organizationId: ORG, correlationId: 'corr-v6b03', requestKey: 'k1', bookingId: 'kx_bk_v6b03', providerId: 'p', clinicId: 'c', clinicianId: 'd', typeId: 't', startsAt: new Date(Date.now() + 86_400_000), endsAt: new Date(Date.now() + 88_200_000), ownerSub: 'guest:x', ownerKind: 'GUEST', journey: { ...journey, siteId }, channel: 'CLINIC_LINK', commercialSource: 'DIRECT' } });
  });
  afterEach(() => { if (before === undefined) delete process.env.PROVIDER_SITES_ENABLED; else process.env.PROVIDER_SITES_ENABLED = before; });
  afterAll(async () => { await c.app.close(); });

  const list = async (sub: string) => c.http().get(`${BASE}?organizationId=${ORG}`).set(await c.as(sub));
  const act = async (sub: string, action: string, key = 'v6b03-key-0001') => c.http().post(`${BASE}/clinic/${siteId}/csr_v6b03/actions`).set(await c.as(sub)).set('idempotency-key', key).send({ action });

  it('is closed while the switch is off and needs a sign-in', async () => {
    delete process.env.PROVIDER_SITES_ENABLED;
    expect((await list('v6b03-staff')).body.code).toBe('FEATURE_DISABLED');
    expect((await act('v6b03-staff', 'DECLINE')).status).toBe(403);
    process.env.PROVIDER_SITES_ENABLED = 'true';
    expect((await c.http().get(`${BASE}?organizationId=${ORG}`)).status).toBe(401);
    expect((await c.http().post(`${BASE}/clinic/${siteId}/csr_v6b03/actions`).send({ action: 'DECLINE' })).status).toBe(401);
  });

  it('only a member holding the scheduling right today may see or act', async () => {
    process.env.PROVIDER_SITES_ENABLED = 'true';
    for (const sub of ['v6b03-outsider', 'v6b03-viewer', 'v6b03-gone', 'v6b03-other']) {
      expect([(await list(sub)).status, sub]).toEqual([403, sub]);
      const r = await act(sub, 'DECLINE');
      expect([r.status, r.body.code, sub]).toEqual([404, 'REQUEST_NOT_FOUND', sub]);
    }
    const ok = await list('v6b03-staff');
    expect(ok.status).toBe(200);
    expect(ok.body.items).toHaveLength(1);
    expect(ok.body.items[0]).toMatchObject({ product: 'CLINIC', requestId: 'csr_v6b03', correlationId: 'corr-v6b03' });
    expect(Object.keys(ok.body.items[0])).not.toContain('ownerSub');
  });

  it('refuses an action the booking system cannot back, records the attempt and leaves the request as it was', async () => {
    process.env.PROVIDER_SITES_ENABLED = 'true';
    expect(c.get(ClinicSiteService)).toBeDefined();
    const r = await act('v6b03-staff', 'CONFIRM');
    expect([r.status, r.body.code]).toEqual([409, 'INVALID_TRANSITION']);
    const events = await c.prisma.providerSiteEvent.findMany({ where: { siteId, event: 'request.staff_action' }, orderBy: { createdAt: 'asc' } });
    expect(events.map((e) => (e.detail as { outcome: string }).outcome)).toEqual(['ATTEMPT', 'REFUSED']);
    expect(((await c.prisma.clinicSiteBooking.findUniqueOrThrow({ where: { requestId: 'csr_v6b03' } })).journey as { request: string }).request).toBe('RECEIVED');
    expect(await c.prisma.kvState.count({ where: { key: { startsWith: 'site-worklist:' } } })).toBe(0);
  });

  it('the ledger lets one caller through at the database, and replays a finished key', async () => {
    const ledger = new PrismaActionLedger(c.prisma as never);
    const won = await Promise.all([ledger.lock(ORG, 'x'), ledger.lock(ORG, 'x'), ledger.lock(ORG, 'x')]);
    expect(won.filter(Boolean)).toHaveLength(1);
    await ledger.unlock(ORG, 'x');
    const call = { organizationId: ORG, actorSub: 'u', key: 'key-abcdefgh' };
    expect(await ledger.begin({ ...call, fingerprint: 'f1' })).toBe('NEW');
    expect(await ledger.begin({ ...call, fingerprint: 'f1' })).toBe('BUSY');
    await ledger.done(call);
    expect(await ledger.begin({ ...call, fingerprint: 'f1' })).toBe('REPLAY');
    expect(await ledger.begin({ ...call, fingerprint: 'f2' })).toBe('MISMATCH');
  });
});
