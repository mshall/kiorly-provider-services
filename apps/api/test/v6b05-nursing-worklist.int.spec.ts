import { createCtx, TestCtx } from './harness';
import { ProviderDomainsService } from '../src/provider-domains/provider-domains-public';

/** V6-B05 on the real application graph and database: the Nursing staff port over live relationship rows, the stored request and the worklist routes. Synthetic data only. */
const BASE = '/api/v1/provider/my-website/requests';
const ORG = 'org-v6b05';

describe('staff worklist: nursing requests (real application)', () => {
  let c: TestCtx;
  let siteId: string;
  const before = process.env.PROVIDER_SITES_ENABLED;
  const relate = (sourceId: string, permissions: string[], targetId = ORG, extra: Record<string, unknown> = {}) =>
    c.prisma.identityRelationship.create({ data: { type: 'EMPLOYED_BY', sourceKind: 'ACCOUNT', sourceId, targetKind: 'ORGANIZATION', targetId, permissions, status: 'ACTIVE', requestedBy: 'seed', requestedSide: 'SOURCE', ...extra } });

  beforeAll(async () => {
    process.env.PROVIDER_SITES_ENABLED = 'true';
    c = await createCtx();
    ({ site: { siteId } } = await c.get(ProviderDomainsService).provisionSite({ sub: 'u-v6b05', organizationIds: [ORG], ops: false }, { organizationId: ORG, market: 'EG', branchId: null, slug: 'v6b05-sample' }));
    await relate('v6b05-staff', ['VIEW_ORG', 'SCHEDULE']);
    await relate('v6b05-viewer', ['VIEW_ORG', 'MANAGE_STAFF']);
    await relate('v6b05-gone', ['SCHEDULE'], ORG, { status: 'REVOKED' });
    await relate('v6b05-other', ['SCHEDULE'], 'org-other');
    const journey = { journeyId: 'nsr_v6b05', correlationId: 'corr-v6b05', siteId, product: 'NURSING', request: 'RECEIVED', payment: 'NOT_REQUIRED', fulfillment: 'NOT_STARTED', release: 'NOT_RELEASED', seq: { request: 0, payment: 0, fulfillment: 0, release: 0 }, seen: [], reservation: { held: false, expiresAt: null }, emitted: [], version: 1 };
    await c.prisma.nursingSiteRequest.create({ data: { requestId: 'nsr_v6b05', siteId, organizationId: ORG, correlationId: 'corr-v6b05', requestKey: 'k1', providerId: 'p', clinicId: 'c', serviceKind: 'SERVICE', serviceRef: 's', typeId: 't', district: 'd', careNeed: 'INJECTION', requesterSub: 'guest:x', requesterKind: 'GUEST', subjectSub: 'guest:x', preferredFrom: new Date(Date.now() + 86_400_000), preferredTo: new Date(Date.now() + 100_000_000), durationMinutes: 30, visitsTotal: 1, perWeek: 1, addressState: 'NOT_PROVIDED', eligibility: 'PENDING_REVIEW', journey, channel: 'CLINIC_LINK', commercialSource: 'DIRECT', quotedPerVisitMinor: 100, quotedServiceMinor: 100, quotedTravelMinor: 0, quotedTotalMinor: 100, currency: 'EGP' } });
  });
  afterAll(async () => { if (before === undefined) delete process.env.PROVIDER_SITES_ENABLED; else process.env.PROVIDER_SITES_ENABLED = before; await c.app.close(); });

  const list = async (sub: string) => c.http().get(`${BASE}?organizationId=${ORG}&product=nursing`).set(await c.as(sub));
  const act = async (sub: string, action: string, key: string) => c.http().post(`${BASE}/nursing/${siteId}/nsr_v6b05/actions`).set(await c.as(sub)).set('idempotency-key', key).send({ action });
  const state = async () => ((await c.prisma.nursingSiteRequest.findUniqueOrThrow({ where: { requestId: 'nsr_v6b05' } })).journey as { request: string }).request;

  it('refuses anonymous, unprivileged, revoked and other-tenant callers, and the switch off', async () => {
    expect((await c.http().get(`${BASE}?organizationId=${ORG}`)).status).toBe(401);
    for (const sub of ['v6b05-outsider', 'v6b05-viewer', 'v6b05-gone', 'v6b05-other']) {
      expect([(await list(sub)).status, sub]).toEqual([403, sub]);
      expect([(await act(sub, 'DECLINE', 'v6b05-key-denied')).status, sub]).toEqual([404, sub]);
    }
    delete process.env.PROVIDER_SITES_ENABLED;
    expect((await list('v6b05-staff')).body.code).toBe('FEATURE_DISABLED');
    process.env.PROVIDER_SITES_ENABLED = 'true';
    expect(await state()).toBe('RECEIVED');
  });

  it('a holder of the scheduling right sees it, takes it into review and declines it', async () => {
    const seen = await list('v6b05-staff');
    expect(seen.body.items).toHaveLength(1);
    expect(seen.body.items[0]).toMatchObject({ product: 'NURSING', actions: ['START_REVIEW', 'DECLINE'] });
    expect(JSON.stringify(seen.body.items[0])).not.toMatch(/INJECTION|guest:x/);
    expect((await act('v6b05-staff', 'CONFIRM', 'v6b05-key-confirm')).status).toBe(409);
    expect((await act('v6b05-staff', 'START_REVIEW', 'v6b05-key-review')).body.item.request).toBe('UNDER_REVIEW');
    expect((await act('v6b05-staff', 'DECLINE', 'v6b05-key-decline')).body.item.request).toBe('DECLINED');
    expect(await state()).toBe('DECLINED');
  });
});
