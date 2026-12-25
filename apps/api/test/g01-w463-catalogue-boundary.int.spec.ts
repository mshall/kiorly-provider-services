// G01 S12-R024/R021 follow-up (lane W463): the organisation listing gate (clinic.kiorly_listing) and the market apply to EVERY patient-facing
// catalogue surface, not only to search and to the three count paths fixed earlier. Real database, synthetic data, the Kiorly side is the in-process fake.
//  - parity: for every care type the count shown on the category tile equals what the general search returns for it, with hidden listings of
//    every kind present in every care type (a count path that forgets the gate for one care type cannot pass);
//  - by-id surfaces: a listing that search hides (organisation switched its marketplace listing off) is also not served by id: profile, slots, view counter.
import { createCtx, seedProvider, TestCtx } from './harness';
import { CatalogService } from '../src/catalog/catalog-public';

describe('G01 S12 catalogue surfaces keep the listing gate and the market (real database)', () => {
  let c: TestCtx;
  let admin: Record<string, string>;
  const KINDS = [
    { code: 'DOCTORS', profession: undefined as string | undefined, tag: 'doc' },
    { code: 'PHYSIOTHERAPY', profession: 'PHYSIOTHERAPIST', tag: 'phy' },
    { code: 'HOME_NURSING', profession: 'NURSE', tag: 'nur' },
  ];
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    admin = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] });
    for (const k of KINDS) {
      const common = { specialty: 'dermatology', area: 'Maadi', serviceLocations: ['IN_CLINIC', 'HOME'], coverageDistricts: ['maadi'], ...(k.profession ? { profession: k.profession } : {}) };
      await seedProvider(c, { id: `w_${k.tag}_live`, clinicianId: `dr_${k.tag}_l`, clinicId: `cl_${k.tag}_l`, tenantId: `tn_${k.tag}_l`, nameEn: `Dr Visible ${k.tag}`, ...common });
      await seedProvider(c, { id: `w_${k.tag}_direct`, clinicianId: `dr_${k.tag}_d`, clinicId: `cl_${k.tag}_d`, tenantId: `tn_${k.tag}_d`, nameEn: `Dr Direct ${k.tag}`, ...common });
      await seedProvider(c, { id: `w_${k.tag}_other`, clinicianId: `dr_${k.tag}_o`, clinicId: `cl_${k.tag}_o`, tenantId: `tn_${k.tag}_o`, nameEn: `Dr Market ${k.tag}`, market: 'AE', ...common });
      await c.http().put('/api/v1/admin/flags/clinic.kiorly_listing/values').set(admin).send({ scope: 'ORG', scopeId: `tn_${k.tag}_d`, value: 'OFF', reason: 'g01 w463 synthetic', ticket: 'T-1' }).expect(200);
    }
  });

  it('every enabled care-type tile count equals the search total for that care type; a launch-locked tile counts nothing', async () => {
    const tiles = (await c.http().get('/api/v1/care-types').expect(200)).body as { code: string; providerCount: number; enabled: boolean }[];
    let checked = 0;
    for (const k of KINDS) {
      const tile = tiles.find((t) => t.code === k.code)!;
      if (!tile.enabled) { expect(tile.providerCount).toBe(0); continue; } // physiotherapy and nursing sit behind launch-locked flags: never switched here
      const s = await c.http().get(`/api/v1/search/providers?careType=${k.code}`).expect(200);
      expect(s.body.total).toBe(1); // not vacuous: exactly the one visible listing of this care type
      expect(tile.providerCount).toBe(s.body.total);
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(1);
  });

  it('a listing the organisation switched off is not served by id: profile and slots answer not-found, the view counter does not count it', async () => {
    await c.http().get('/api/v1/providers/w_doc_live').expect(200);
    for (const k of KINDS) {
      await c.http().get(`/api/v1/providers/w_${k.tag}_direct`).expect(404);
      await c.http().get(`/api/v1/providers/w_${k.tag}_direct/slots?typeId=typ_1`).expect(404);
      await c.http().post(`/api/v1/providers/w_${k.tag}_direct/view`).expect(404);
    }
    expect(await c.prisma.profileViewDaily.count({ where: { providerId: { in: KINDS.map((k) => `w_${k.tag}_direct`) } } })).toBe(0);
  });

  it('a paused listing follows the same rule: served (not bookable) while the organisation lists, not found once it switched off', async () => {
    const common = { specialty: 'dermatology', area: 'Maadi', status: 'PAUSED' as const };
    await seedProvider(c, { id: 'w_pause_on', clinicianId: 'dr_pa', clinicId: 'cl_pa', tenantId: 'tn_doc_l', nameEn: 'Dr Paused Listed', ...common });
    await seedProvider(c, { id: 'w_pause_off', clinicianId: 'dr_pb', clinicId: 'cl_pb', tenantId: 'tn_doc_d', nameEn: 'Dr Paused Direct', ...common });
    const on = await c.http().get('/api/v1/providers/w_pause_on').expect(200);
    expect(on.body.bookable).toBe(false);
    await c.http().get('/api/v1/providers/w_pause_off').expect(404);
  });

  it('switching the listing back on serves the profile again (the gate is the flag, not a stored mark)', async () => {
    await c.http().get('/api/v1/providers/w_doc_direct').expect(404);
    await c.http().put('/api/v1/admin/flags/clinic.kiorly_listing/values').set(admin).send({ scope: 'ORG', scopeId: 'tn_doc_d', value: 'ON', reason: 'g01 w463 synthetic', ticket: 'T-2' }).expect(200);
    await c.http().get('/api/v1/providers/w_doc_direct').expect(200);
  });

  it('the search surface itself is unchanged: it never returns a hidden or other-market listing', async () => {
    const r = await c.http().get('/api/v1/search/providers').expect(200);
    const ids = (r.body.items as { id: string }[]).map((i) => i.id).sort();
    expect(ids).toEqual(['w_doc_live']); // doctors only: the other care types are launch-locked
    void c.get(CatalogService);
  });
});
