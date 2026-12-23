import 'reflect-metadata';
import { createCtx, TestCtx } from '../harness';
import { seedEligibility } from '@kiorly/platform/test-kit/surgical-registry-fixture';
import { ProfessionalFinanceService } from '../../src/professional/finance.service';

/** Provider-owned half of qualification q-coordination (I-104 and group figures): the consolidated professional finance read. The route cases (agencies, trips, coordinations, reviews) need the marketplace and live in the two-service project. */
describe('qualification: consolidated professional finance', () => {
  let c: TestCtx; let surgeonId: string;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    await seedEligibility(c, ['sub_cl1'], ['fac_a', 'fac_b'], ['proc_knee']);
    surgeonId = (await c.prisma.registryPractitioner.findUniqueOrThrow({ where: { accountSub: 'sub_cl1' } })).id;
  });

  it('[I-104] consolidated figures add the organisation and its facility per currency and leave others out', async () => {
    const row = (orgRef: string, n: number) => ({ practitionerId: surgeonId, orgRef, source: 'CLINIC', sourceRef: `q${n}`, kind: 'CONSULTATION', amountMinor: n, currency: 'EGP', status: 'EXPECTED', occurredAt: new Date() });
    await c.prisma.professionalEarning.createMany({ data: [row('org_group', 100), row('fac_a', 200), row('org_stranger', 5000)] });
    expect((await c.get(ProfessionalFinanceService).consolidated(['org_group', 'fac_a'].map((id) => ({ id, productRefs: [] })))).totals).toEqual([{ currency: 'EGP', outstandingMinor: 300, settledMinor: 0 }]);
  });

  it('group figures count money filed under a mapped product organisation once, for its member, and only from that product', async () => {
    const row = (source: string, orgRef: string, n: number) => ({ practitionerId: surgeonId, orgRef, source, sourceRef: `g${n}`, kind: 'CONSULTATION', amountMinor: n, currency: 'AED', status: 'SETTLED', occurredAt: new Date() });
    await c.prisma.professionalEarning.createMany({ data: [row('CLINIC', 'tenant_1', 10), row('HOSPITAL', 'grp_x', 20), row('DENTAL', 'tenant_1', 4000)] });
    const group = await c.get(ProfessionalFinanceService).consolidated([{ id: 'grp_x', productRefs: [] }, { id: 'fac_x', productRefs: [{ sources: ['CLINIC'], orgRef: 'tenant_1' }, { sources: ['CLINIC'], orgRef: 'tenant_1' }] }]);
    expect(group.totals).toEqual([{ currency: 'AED', outstandingMinor: 0, settledMinor: 30 }]);
    expect(group.members.map((m) => m.totals[0]?.settledMinor)).toEqual([20, 10]);
    expect(group.sources).toEqual(['CLINIC', 'HOSPITAL']);
  });
});
