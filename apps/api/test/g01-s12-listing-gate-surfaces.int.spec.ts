// G01 S12-R024 (lane W421), red-first for the three patient-facing surfaces next to search that ignored the organisation listing
// gate (clinic.kiorly_listing) and the market: the home-district directory, the care-type counts and the out-of-coverage
// suggestions. A provider whose organisation switched its marketplace listing off, or that lists in another market, must not be
// counted or suggested. Synthetic data only; the Kiorly side is the in-process fake.
import { createCtx, seedProvider, TestCtx } from './harness';
import { FakeKiorly } from './fake-kiorly';
import { CatalogService } from '../src/catalog/catalog-public';
import { restrictListings } from '../src/catalog/listing-restrictions';

describe('G01 S12-R024 counts and suggestions enforce the same listing boundary as search (real database)', () => {
  let c: TestCtx;
  let admin: Record<string, string>;
  const HIDDEN = ['lst_paused', 'lst_delisted', 'lst_restricted', 'lst_other_market', 'lst_direct_only'];
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    admin = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] });
    const common = { specialty: 'dermatology', area: 'Maadi', serviceLocations: ['IN_CLINIC', 'HOME'], coverageDistricts: ['maadi'] };
    await seedProvider(c, { id: 'lst_live', clinicianId: 'dr_live', clinicId: 'cl_live', tenantId: 'tn_live', nameEn: 'Dr Visible Synthetic', ...common });
    await seedProvider(c, { id: 'lst_paused', clinicianId: 'dr_p', clinicId: 'cl_p', tenantId: 'tn_paused', nameEn: 'Dr Hidden Paused', status: 'PAUSED', ...common });
    await seedProvider(c, { id: 'lst_delisted', clinicianId: 'dr_d', clinicId: 'cl_d', tenantId: 'tn_delisted', nameEn: 'Dr Hidden Delisted', ...common });
    await seedProvider(c, { id: 'lst_restricted', clinicianId: 'dr_r', clinicId: 'cl_r', tenantId: 'tn_restricted', nameEn: 'Dr Hidden Restricted', ...common });
    await seedProvider(c, { id: 'lst_other_market', clinicianId: 'dr_m', clinicId: 'cl_m', tenantId: 'tn_market', nameEn: 'Dr Hidden Market', market: 'AE', ...common });
    await seedProvider(c, { id: 'lst_direct_only', clinicianId: 'dr_o', clinicId: 'cl_o', tenantId: 'tn_direct', nameEn: 'Dr Hidden Direct', ...common });
    // delisted: Kiorly stops listing it on a full resync
    c.kiorly.providers = c.kiorly.providers.filter((p: any) => p.listingId !== 'lst_delisted');
    await c.get(CatalogService).syncOnce({ full: true });
    // restricted: a credential-led restriction, which the next sync must not lift even though Kiorly still says LIVE
    await restrictListings(c.prisma, { orgRef: 'tn_restricted', reasonCode: 'CREDENTIAL_EXPIRED' });
    c.kiorly.providers.push(FakeKiorly.provider({ id: 'lst_restricted', clinicianId: 'dr_r', clinicId: 'cl_r', tenantId: 'tn_restricted', nameEn: 'Dr Hidden Restricted', updatedAt: new Date(Date.now() + 60_000).toISOString(), ...common }));
    await c.get(CatalogService).syncOnce();
    // direct-only: the organisation switched its marketplace listing off (the provider keeps operating directly)
    await c.http().put('/api/v1/admin/flags/clinic.kiorly_listing/values').set(admin).send({ scope: 'ORG', scopeId: 'tn_direct', value: 'OFF', reason: 'g01 s12 r024 synthetic', ticket: 'T-1' }).expect(200);
  });

  const ids = (r: { body: { items: { id: string }[] } }) => r.body.items.map((i) => i.id);

  it('the home-visit directory counts only listings the search would show', async () => {
    const r = await c.http().get('/api/v1/home/districts').expect(200);
    const maadi = r.body.find((d: any) => d.district === 'maadi');
    expect(maadi?.homeEnabledProviders).toBe(1);
  });

  it('care-type counts match what the general search shows', async () => {
    const r = await c.http().get('/api/v1/care-types').expect(200);
    const doctors = r.body.find((x: any) => x.code === 'DOCTORS');
    const search = await c.http().get('/api/v1/search/providers?careType=DOCTORS').expect(200);
    expect(doctors.providerCount).toBe(search.body.total);
  });

  it('out-of-coverage suggestions never name a hidden provider', async () => {
    const svc = c.get(CatalogService);
    const live = await c.prisma.provider.findUniqueOrThrow({ where: { id: 'lst_live' } });
    // ask from a district the live provider covers, as another provider that does not: every suggestion must be searchable
    const err: any = await svc.outOfCoverage({ ...live, id: 'lst_ask', coverageDistricts: ['zamalek'] } as any, 'maadi');
    const suggested: string[] = (err.getResponse().suggestedProviders ?? []).map((s: any) => s.id);
    expect(suggested).toContain('lst_live'); // not vacuous: the visible provider covers the district and is suggested
    for (const h of HIDDEN) expect(suggested).not.toContain(h);
  });
});
