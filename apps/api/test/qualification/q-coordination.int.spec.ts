import 'reflect-metadata';
import { createCtx, TestCtx } from '../harness';
import { seedEligibility } from '@kiorly/platform/test-kit/surgical-registry-fixture';
import { ProfessionalFinanceService } from '../../src/professional/professional-public';

/**
 * Scenario evidence for features built after the first qualification: agency coordination of each product, consolidation, review duplicates. Synthetic only.
 * Provider half: the consolidated professional finance cases (professionalEarning is provider-owned). The agency coordination cases and the two review-duplicate cases drive marketplace-owned
 * routes (medical-travel agencies and trips, feedback reviews) and stay in the marketplace two-service suite; they are listed below as named TODOs (owner: marketplace two-service suite, aa724).
 */
describe('qualification: coordination, consolidation, reviews (provider half)', () => {
  let c: TestCtx;
  let surgeonId: string;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    await seedEligibility(c, ['sub_cl1'], ['fac_a', 'fac_b'], ['proc_knee']);
    surgeonId = (await c.prisma.registryPractitioner.findUniqueOrThrow({ where: { accountSub: 'sub_cl1' } })).id;
  });

  // TODO(owner: marketplace two-service suite, aa724): [I-049]..[I-054] an agency coordinates CLINIC/LAB/RADIOLOGY/PHARMACY/NURSE/DENTAL: only the named organisation sees the request, only after the patient agrees (medical-travel agencies, trips and coordinations are marketplace-served)
  it.todo('[I-049] an agency coordinates CLINIC: only the named organisation sees the request, only after the patient agrees');
  it.todo('[I-050] an agency coordinates LAB: only the named organisation sees the request, only after the patient agrees');
  it.todo('[I-051] an agency coordinates RADIOLOGY: only the named organisation sees the request, only after the patient agrees');
  it.todo('[I-052] an agency coordinates PHARMACY: only the named organisation sees the request, only after the patient agrees');
  it.todo('[I-053] an agency coordinates NURSE: only the named organisation sees the request, only after the patient agrees');
  it.todo('[I-054] an agency coordinates DENTAL: only the named organisation sees the request, only after the patient agrees');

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

  // TODO(owner: marketplace two-service suite, aa724): [I-121] a second review of the same completed service does not add a second review; [I-120] a patient reviews the travel agency of their completed trip once, and nobody else can (feedback reviews are marketplace-served)
  it.todo('[I-121] a second review of the same completed service does not add a second review');
  it.todo('[I-120] a patient reviews the travel agency of their completed trip once, and nobody else can');
});
