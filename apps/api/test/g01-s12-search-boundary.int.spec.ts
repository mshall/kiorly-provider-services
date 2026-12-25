// G01 S12-R024 (lane W421): the catalogue search enforces the listing boundary on a real database. Only a LIVE listing of the
// requested market whose organisation keeps its marketplace listing switched on may appear in a patient-facing surface;
// paused, delisted, restricted, other-market and direct-only (clinic.kiorly_listing OFF for the organisation) providers must
// not appear in the search results, the private POST search or the pagination total. Synthetic data only; the Kiorly side is the in-process fake.
import { createCtx, seedProvider, TestCtx } from './harness';
import { FakeKiorly } from './fake-kiorly';
import { CatalogService } from '../src/catalog/catalog-public';
import { restrictListings } from '../src/catalog/listing-restrictions';

describe('G01 S12-R024 search enforces the listing boundary (real database)', () => {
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

  it('the database holds the hidden providers in the states the scenario needs (so the absence below is meaningful)', async () => {
    const rows = await c.prisma.provider.findMany({ where: { id: { in: [...HIDDEN, 'lst_live'] } }, select: { id: true, status: true, market: true } });
    const by = Object.fromEntries(rows.map((r: any) => [r.id, r]));
    expect(by.lst_live).toMatchObject({ status: 'LIVE', market: 'EG' });
    expect(by.lst_paused.status).toBe('PAUSED');
    expect(by.lst_delisted.status).toBe('DELISTED');
    expect(by.lst_restricted.status).toBe('RESTRICTED');
    expect(by.lst_other_market.market).toBe('AE');
    expect(by.lst_direct_only.status).toBe('LIVE'); // listed LIVE in the projection: only the organisation flag hides it
  });

  it('search returns only the visible provider, with an exact total, for every filter, sort and the private POST form', async () => {
    const queries = ['', 'specialty=dermatology', 'sort=rating', 'sort=fee', 'sort=earliest', 'area=Maadi', 'q=Hidden', 'q=Dr', 'pageSize=30', 'serviceLocation=IN_CLINIC'];
    for (const q of queries) {
      const r = await c.http().get(`/api/v1/search/providers?${q}`).expect(200);
      for (const h of HIDDEN) expect(JSON.stringify(r.body)).not.toContain(h);
      expect(r.body.items.every((i: any) => i.id === 'lst_live')).toBe(true);
      if (!q.startsWith('q=Hidden')) { expect(ids(r)).toEqual(['lst_live']); expect(r.body.total).toBe(1); } else { expect(r.body.total).toBe(0); }
    }
    const post = await c.http().post('/api/v1/search/providers/query').send({ q: 'Hidden' }).expect(200);
    expect(post.body.items).toHaveLength(0);
    expect(post.body.total).toBe(0);
    const post2 = await c.http().post('/api/v1/search/providers/query').send({ specialty: 'dermatology' }).expect(200);
    expect(ids(post2)).toEqual(['lst_live']);
    // a market the visible provider is not in shows nothing, and never another country's providers
    const ae = await c.http().get('/api/v1/search/providers?market=AE').expect(200);
    for (const h of HIDDEN) expect(JSON.stringify(ae.body)).not.toContain(h);
  });

  it('the restriction survives a sync that still lists the provider LIVE, and lifting it is the only way back', async () => {
    expect((await c.prisma.provider.findUniqueOrThrow({ where: { id: 'lst_restricted' } })).status).toBe('RESTRICTED');
    await c.get(CatalogService).syncOnce({ full: true });
    expect((await c.prisma.provider.findUniqueOrThrow({ where: { id: 'lst_restricted' } })).status).toBe('RESTRICTED');
    expect(ids(await c.http().get('/api/v1/search/providers?q=Restricted').expect(200))).toEqual([]);
  });

  it('turning the organisation flag back ON makes the direct-only provider searchable again (the boundary is the flag, not a deletion)', async () => {
    await c.http().put('/api/v1/admin/flags/clinic.kiorly_listing/values').set(admin).send({ scope: 'ORG', scopeId: 'tn_direct', value: 'ON', reason: 'g01 s12 r024 synthetic', ticket: 'T-1' }).expect(200);
    expect(ids(await c.http().get('/api/v1/search/providers?q=Direct').expect(200))).toEqual(['lst_direct_only']);
  });
});
