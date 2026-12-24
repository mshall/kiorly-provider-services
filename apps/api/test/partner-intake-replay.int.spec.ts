import { generateEnrolmentCode, newIntakeNonce, signIntakeRequest } from '@kiorly/contracts';
import { createCtx, TestCtx } from './harness';
import { resetIntakeLimits, PartnerOnboardingService } from '../src/partner-onboarding/partner-onboarding.service';
import { PrismaIntakeReplayStore, StoreBackedIntakeReplayLedger, DEFAULT_REPLAY_RETENTION_MS, MIN_REPLAY_RETENTION_MS } from '../src/partner-onboarding/intake-replay-ledger';

// V20.2 Finding B: the replay ledger of the public partner intake is owned by the provider (model ProviderIntakeNonce in the provider database),
// reached only through the IntakeReplayLedger port. Negative tests on a private test database with synthetic data.
const PATH = '/api/v1/partners/v1/connection-requests';
let n = 0;
const org = () => `rl_org_${Date.now().toString(36)}_${++n}`;
const clinicBody = (orgRef: string) => JSON.stringify({ nonce: newIntakeNonce(), kind: 'CLINIC', orgRef, name: 'Replay Test Clinic', market: 'EG', readiness: { documents: { doctorCredentials: true }, termsAcceptedAt: '2026-11-25T00:00:00Z' } });

describe('partner intake replay ledger (provider-owned): replay, expiry, concurrency, cleanup, fail closed', () => {
  let c: TestCtx; let ops: { Authorization: string };
  const post = (body: string, headers: Record<string, string>) => c.http().post(PATH).set({ ...headers, 'content-type': 'application/json' }).send(body);
  const enrol = async () => (await c.http().post('/api/v1/admin/onboarding/enrolments').set(ops).send({ kind: 'CLINIC', label: 'replay int' }).expect(201)).body as { id: string; code: string };
  const ledger = () => new StoreBackedIntakeReplayLedger(new PrismaIntakeReplayStore(c.prisma));

  beforeAll(async () => { c = await createCtx(); ops = await c.as('ops_replay', { roles: ['ops_admin'] }); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => { await resetIntakeLimits(); await c.prisma.providerIntakeNonce.deleteMany({}); });

  it('the intake writes its replay ledger into the provider-owned table only, never the marketplace-named one', async () => {
    const before = await c.prisma.partnerIntakeNonce.count();
    const e = await enrol(); const body = clinicBody(org());
    await post(body, signIntakeRequest({ secret: e.code, body, enrolmentCode: e.code })).expect(200);
    expect(await c.prisma.providerIntakeNonce.count()).toBe(1);
    expect(await c.prisma.partnerIntakeNonce.count()).toBe(before);
  });

  it('a replayed nonce is rejected (uniform 401) and creates no second effect', async () => {
    const e = await enrol(); const orgRef = org(); const body = clinicBody(orgRef); const h = signIntakeRequest({ secret: e.code, body, enrolmentCode: e.code });
    await post(body, h).expect(200);
    const r = await post(body, h).expect(401); expect(r.body.code).toBe('INTAKE_UNAUTHORIZED');
    expect(await c.prisma.partnerConnection.count({ where: { orgRef } })).toBe(1);
    expect(await c.prisma.providerIntakeNonce.count()).toBe(1);
  });

  it('concurrent double submit of the same signed request creates exactly one effect', async () => {
    const e = await enrol(); const orgRef = org(); const body = clinicBody(orgRef); const h = signIntakeRequest({ secret: e.code, body, enrolmentCode: e.code });
    const rs = await Promise.all(Array.from({ length: 6 }, () => post(body, h)));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 401)).toHaveLength(5);
    expect(await c.prisma.partnerConnection.count({ where: { orgRef } })).toBe(1);
    expect(await c.prisma.providerIntakeNonce.count()).toBe(1);
    expect((await c.prisma.partnerEnrolment.findUnique({ where: { id: e.id } }))!.status).toBe('USED');
  });

  it('an expired signature (stale timestamp) is rejected before the ledger and leaves no nonce row', async () => {
    const e = await enrol(); const body = clinicBody(org());
    await post(body, signIntakeRequest({ secret: e.code, body, enrolmentCode: e.code, timestamp: Math.floor(Date.now() / 1000) - 3600 })).expect(401);
    expect(await c.prisma.providerIntakeNonce.count()).toBe(0);
    expect((await c.prisma.partnerEnrolment.findUnique({ where: { id: e.id } }))!.status).toBe('ACTIVE');
  });

  it('cleanup removes only nonces older than the retention; a live nonce survives and is still rejected as a replay', async () => {
    const e = await enrol(); const body = clinicBody(org()); const h = signIntakeRequest({ secret: e.code, body, enrolmentCode: e.code });
    await post(body, h).expect(200);
    await c.prisma.providerIntakeNonce.create({ data: { id: 'expired-synthetic', seenAt: new Date(Date.now() - DEFAULT_REPLAY_RETENTION_MS - 60_000) } });
    await c.prisma.providerIntakeNonce.create({ data: { id: 'inside-signature-window', seenAt: new Date(Date.now() - MIN_REPLAY_RETENTION_MS + 30_000) } });
    expect(await ledger().sweep()).toBe(1);
    const ids = (await c.prisma.providerIntakeNonce.findMany()).map((r) => r.id);
    expect(ids).toContain('inside-signature-window'); expect(ids).not.toContain('expired-synthetic'); expect(ids).toHaveLength(2);
    await post(body, h).expect(401);
  });

  it('fails closed when the ledger is unavailable: 401, no connection, enrolment not consumed, nothing recorded', async () => {
    const svc = c.app.get(PartnerOnboardingService) as unknown as { replay: unknown };
    const real = svc.replay;
    svc.replay = { claim: async () => 'UNAVAILABLE', sweep: async () => 0 };
    try {
      const e = await enrol(); const orgRef = org(); const body = clinicBody(orgRef);
      const r = await post(body, signIntakeRequest({ secret: e.code, body, enrolmentCode: e.code })).expect(401);
      expect(r.body.code).toBe('INTAKE_UNAUTHORIZED');
      expect(await c.prisma.partnerConnection.count({ where: { orgRef } })).toBe(0);
      expect((await c.prisma.partnerEnrolment.findUnique({ where: { id: e.id } }))!.status).toBe('ACTIVE');
      expect(await c.prisma.providerIntakeNonce.count()).toBe(0);
    } finally { svc.replay = real; }
  });
});
