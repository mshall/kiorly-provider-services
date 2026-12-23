import { createCtx, TestCtx } from './harness';
import { ProvidersService } from '@kiorly/platform/providers/providers-public';

/** E09 wiring: advisory licence lookup in partner onboarding (FIXTURE_TESTED). A person still verifies the licence; the lookup never changes the request. */
describe('licence advice wiring (KX_WIRE_KYC_LICENCE)', () => {
  let c: TestCtx; let svc: ProvidersService; let ops: { Authorization: string }; let pc: string;
  const URL = () => `/api/v1/admin/onboarding/partners/${pc}/licence-advice`;
  const body = { registry: 'EMS', licenceNumber: 'EMS-123456', fullName: 'Dr Example' };
  beforeAll(async () => { c = await createCtx(); svc = c.get(ProvidersService); ops = await c.as('ops_lic', { roles: ['ops_admin'] }); });
  afterAll(async () => { delete process.env.KX_WIRE_KYC_LICENCE; await c.close(); });
  beforeEach(async () => {
    delete process.env.KX_WIRE_KYC_LICENCE; svc.useDeps({ env: { ...process.env, CHANNEL_ENV: 'staging' } as never, doc: null });
    await c.prisma.providerAudit.deleteMany({});
    pc = `pc_lic_${Date.now()}`;
    await c.prisma.partnerConnection.create({ data: { id: pc, kind: 'CLINIC', orgRef: `org_${pc}`, name: 'Licence Clinic', statusTokenHash: 'x', status: 'IN_REVIEW' } });
  });

  it('flag OFF (default): the advisory route refuses, the provider layer is never called, and the human verify step works exactly as before', async () => {
    expect((await c.http().post(URL()).set(ops).send(body).expect(403)).body.code).toBe('WIRING_OFF');
    expect(await c.prisma.providerAudit.count()).toBe(0);
    const v = await c.http().post(`/api/v1/admin/onboarding/partners/${pc}/steps/verify_licence`).set(ops).send({ reference: 'EMS-123456 checked by phone' }).expect(200);
    expect(v.body.id).toBe(pc);
    expect(JSON.stringify((await c.prisma.partnerConnection.findUniqueOrThrow({ where: { id: pc } })).human)).toContain('EMS-123456 checked by phone');
  });

  it('wiring ON, family flag OFF: still nothing is called (FLAG_OFF from the provider layer)', async () => {
    process.env.KX_WIRE_KYC_LICENCE = 'true';
    const r = await c.http().post(URL()).set(ops).send(body);
    expect(r.status).toBeGreaterThanOrEqual(400); expect(await c.prisma.providerAudit.count()).toBe(0);
  });

  it('wiring ON and family ON (fixture): a recommendation comes back as SIMULATED and decisionRequired, the request is unchanged, the audit row has codes only', async () => {
    process.env.KX_WIRE_KYC_LICENCE = 'true';
    svc.useDeps({ env: { ...process.env, CHANNEL_ENV: 'staging', PROVIDERS_KYC_LICENCE_ENABLED: '1' } as never, doc: null });
    const before = await c.prisma.partnerConnection.findUniqueOrThrow({ where: { id: pc } });
    const r = (await c.http().post(URL()).set(ops).send(body).expect(200)).body;
    expect(r).toMatchObject({ advisory: true, decisionRequired: true, provenance: 'SIMULATED' }); expect(['CLEAR', 'REVIEW', 'REJECT']).toContain(r.recommendation);
    const after = await c.prisma.partnerConnection.findUniqueOrThrow({ where: { id: pc } });
    expect({ status: after.status, human: after.human }).toEqual({ status: before.status, human: before.human });
    const rows = await c.prisma.providerAudit.findMany(); expect(rows).toHaveLength(1); expect(JSON.stringify(rows)).not.toMatch(/EMS-123456|Dr Example/);
    expect(await c.prisma.auditLog.count({ where: { resourceId: pc, action: 'partner_onboarding.licence_advice' } })).toBe(1);
  });

  it('role gate: a patient cannot call it', async () => {
    process.env.KX_WIRE_KYC_LICENCE = 'true';
    await c.http().post(URL()).set(await c.as('sub_amira')).send(body).expect(403);
  });
});
