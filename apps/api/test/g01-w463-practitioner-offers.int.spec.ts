// G01 S12-R024/R021 follow-up (lane W463): the public practitioner profile is a surface next to search. The marketplace listing of an organisation that
// switched `clinic.kiorly_listing` off must not appear in it (offers with the clinic name, area and fee; review sources). Real database, synthetic data.
import 'reflect-metadata';
import { createCtx, seedProvider, TestCtx } from './harness';
import { STEP_UP_ACR } from '@kiorly/platform/common/auth';

describe('G01 S12 public practitioner profile keeps the organisation listing gate (real database)', () => {
  let c: TestCtx;
  let ops: { Authorization: string };
  let pid: string;
  const BASE = '/api/v1/professional';
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    ops = { Authorization: `Bearer ${await c.token({ sub: 'adm1', roles: ['super_admin', 'ops_admin'], claims: { acr: STEP_UP_ACR, amr: ['mfa'], auth_time: Math.floor(Date.now() / 1000) } })}` };
    const doctor = await c.as('sub_doc', { roles: ['clinician'] });
    for (const key of ['kiorly.professional_workspace', 'kiorly.professional_profiles']) await c.http().put(`/api/v1/admin/flags/${key}/gate`).set(ops).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
    pid = (await c.prisma.registryPractitioner.create({ data: { accountSub: 'sub_doc', market: 'EG', nameEn: 'Synthetic Surgeon', nameAr: 'جراح تجريبي', specialty: 'ORTHOPAEDICS', licenceAuthority: 'SYN', licenceNumber: 'L1', status: 'VERIFIED', createdBy: 'seed', verifiedBy: 'seed2' } })).id;
    for (const [id, tenant] of [['w_off_listed', 'tn_off_listed'], ['w_off_direct', 'tn_off_direct']] as const) {
      await seedProvider(c, { id, clinicianId: `dr_${id}`, clinicId: `cl_${id}`, tenantId: tenant, nameEn: `Dr ${id}` });
      await c.prisma.professionalLink.create({ data: { practitionerId: pid, product: 'KIORLY_PROVIDER', externalRef: id, createdBy: 'seed' } });
    }
    await c.http().put(`${BASE}/me/profile`).set(doctor).send({ published: true, bioEn: 'Synthetic bio', languages: ['en'] }).expect(200);
    await c.http().put('/api/v1/admin/flags/clinic.kiorly_listing/values').set(ops).send({ scope: 'ORG', scopeId: 'tn_off_direct', value: 'OFF', reason: 'g01 w463 synthetic', ticket: 'T-1' }).expect(200);
  });

  it('offers and review sources name only listings the search would show', async () => {
    const body = (await c.http().get(`${BASE}/public/practitioners/${pid}`).expect(200)).body;
    const offers = (body.offers as { providerId: string }[]).map((o) => o.providerId);
    expect(offers).toEqual(['w_off_listed']); // not vacuous: the listed one is there
    expect(JSON.stringify(body)).not.toContain('w_off_direct');
  });

  it('a listing without an organisation reference (legacy projection) stays offered', async () => {
    await seedProvider(c, { id: 'w_no_tenant', clinicianId: 'dr_nt', clinicId: 'cl_nt', nameEn: 'Dr Legacy' });
    await c.prisma.provider.update({ where: { id: 'w_no_tenant' }, data: { tenantId: null } });
    await c.prisma.professionalLink.create({ data: { practitionerId: pid, product: 'KIORLY_PROVIDER', externalRef: 'w_no_tenant', createdBy: 'seed' } });
    const body = (await c.http().get(`${BASE}/public/practitioners/${pid}`).expect(200)).body;
    expect((body.offers as { providerId: string }[]).map((o) => o.providerId).sort()).toEqual(['w_no_tenant', 'w_off_listed']);
  });

  it('switching the listing back on shows the offer again', async () => {
    await c.http().put('/api/v1/admin/flags/clinic.kiorly_listing/values').set(ops).send({ scope: 'ORG', scopeId: 'tn_off_direct', value: 'ON', reason: 'g01 w463 synthetic', ticket: 'T-2' }).expect(200);
    const body = (await c.http().get(`${BASE}/public/practitioners/${pid}`).expect(200)).body;
    expect((body.offers as { providerId: string }[]).map((o) => o.providerId).sort()).toEqual(['w_off_direct', 'w_off_listed']);
  });
});
