// G01 S12-R003 and S12-R005 (lane W421): "separate provider-originated records, marketplace bookings, referrals, analytics and
// campaigns". Proven on a real database by fingerprinting EVERY table before and after one operation of a class and asserting
// the operation changed its own class tables and none of the other classes' tables:
//  - a Clinic referral event (R005) writes the referral store only, never a booking, attribution, analytics event, campaign or lead;
//  - booking against that referral writes the booking and spends the referral, never an attribution, analytics event or campaign;
//  - a provider-originated listing sync (R003) writes the provider projection only, never a referral, booking, analytics event or campaign;
//  - recording an analytics event writes the analytics store only.
// Synthetic data only; the radiology centre is the mock adapter; no network.
import { createCtx, seedProvider, TestCtx } from './harness';
import { MockImagingAdapter } from '../src/imaging/imaging-mock.adapter';
import { CatalogService } from '../src/catalog/catalog-public';

const DIGEST = 'b'.repeat(64);
/** The tables of the classes that must stay separate from the operation under test. */
const CLASS = {
  referrals: ['ImagingReferral'],
  bookings: ['ImagingBooking', 'BookingIntent', 'BookingEvent', 'ClinicSiteBooking', 'LabBooking', 'VerticalBooking', 'CarePlanBooking'],
  providerRecords: ['Provider'],
  analytics: ['AnalyticsEvent'],
  campaigns: ['GrowthCampaign', 'GrowthCampaignApproval'],
  attributionAndLeads: ['ProviderBookingAttribution', 'Lead', 'PartnerLead', 'CorporateLead'],
} as const;
const except = (...own: (keyof typeof CLASS)[]) => Object.entries(CLASS).filter(([k]) => !own.includes(k as keyof typeof CLASS)).flatMap(([, v]) => [...v]);

describe('G01 S12-R003/R005 classes of records stay separate (real database)', () => {
  let c: TestCtx; let mock: MockImagingAdapter; let auth: { Authorization: string }; let ops1: { Authorization: string }; let ops2: { Authorization: string };
  const FLAG = 'kiorly.radiology_bookings';

  async function fingerprint(): Promise<Map<string, string>> {
    const tables = await c.prisma.$queryRawUnsafe<{ tablename: string }[]>(`SELECT tablename FROM pg_tables WHERE schemaname = current_schema() AND tablename NOT LIKE '\\_%'`);
    const out = new Map<string, string>();
    for (const { tablename } of tables) {
      const r = await c.prisma.$queryRawUnsafe<{ c: number; h: string | null }[]>(`SELECT count(*)::int AS c, md5(string_agg(x::text, '|' ORDER BY x::text)) AS h FROM "${tablename}" x`);
      out.set(tablename, `${r[0]!.c}:${r[0]!.h ?? ''}`);
    }
    return out;
  }
  async function changed(fn: () => Promise<unknown>): Promise<string[]> {
    const before = await fingerprint();
    await fn();
    const after = await fingerprint();
    return [...after.keys()].filter((t) => before.get(t) !== after.get(t)).sort();
  }
  const referral = () => ({ referralId: 'rr_1', clinicId: 'cl_1', patientRef: 'pat_sub_amira', version: 1, modality: 'CT', priority: 'ROUTINE', issuedAt: new Date().toISOString(), validUntil: new Date(Date.now() + 30 * 86400_000).toISOString(), digestSha256: DIGEST, trustLevel: 'PLATFORM_ATTESTED' });
  const send = (type: string, data: Record<string, unknown>) => c.webhook(type, data, { aggregateId: String(data.referralId), aggregateType: 'RadiologyReferral' });
  const gate = (key: string) => c.http().put(`/api/v1/admin/flags/${key}/gate`).set(ops1).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
  const verify = async (facilityId: string) => {
    const p = (await c.http().post(`/api/v1/admin/imaging/facility-review/${facilityId}/proposals`).set(ops1).send({ action: 'APPROVE' }).expect(201)).body;
    await c.http().post(`/api/v1/admin/imaging/facility-review/proposals/${p.id}/confirm`).set(ops2).expect(200);
  };

  beforeAll(async () => { c = await createCtx(); mock = c.get(MockImagingAdapter); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset(); mock.reset();
    auth = await c.as('sub_amira'); ops1 = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] }); ops2 = await c.as('adm2', { roles: ['super_admin', 'ops_admin'] });
    await c.prisma.kiorlyPatientLink.upsert({ where: { sub_clinicId_kiorlyPatientId: { sub: 'sub_amira', clinicId: 'cl_1', kiorlyPatientId: 'pat_sub_amira' } }, create: { sub: 'sub_amira', clinicId: 'cl_1', kiorlyPatientId: 'pat_sub_amira', evidence: 'PHONE' }, update: {} });
    await gate(FLAG); await c.http().post('/api/v1/admin/imaging/facilities/sync').set(ops1).expect(200); await verify('mock-rad-1');
  });

  it('the fingerprint sees a change in any table and no change when nothing is written (the method can fail)', async () => {
    expect(await changed(async () => undefined)).toEqual([]);
    const t = await changed(async () => { await c.prisma.analyticsEvent.create({ data: { name: 'fingerprint_canary' } }); });
    expect(t).toContain('AnalyticsEvent');
  });

  it('R005 a Clinic referral event writes the referral store only: no booking, attribution, analytics, campaign or lead row changes', async () => {
    const tables = await changed(async () => { expect((await send('RadiologyReferralIssued', referral())).body.status).toBe('APPLIED'); });
    expect(tables).toContain('ImagingReferral');
    for (const t of except('referrals')) expect(tables).not.toContain(t);
  });

  it('R005 an unlinked patient referral is not stored anywhere (nothing changes except webhook idempotency bookkeeping)', async () => {
    const tables = await changed(async () => { await send('RadiologyReferralIssued', { ...referral(), patientRef: 'pat_unknown' }); });
    for (const t of [...except(), 'ImagingReferral']) expect(tables).not.toContain(t);
  });

  it('R005 booking against the referral writes the booking and spends the referral: no attribution, analytics event, campaign or lead is written', async () => {
    await send('RadiologyReferralIssued', referral());
    const slot = (await c.http().get('/api/v1/imaging/facilities/mock-rad-1/services/mock-svc-ct/slots').set(auth).expect(200)).body.slots[0].startsAt as string;
    const tables = await changed(async () => { expect((await c.http().post('/api/v1/imaging/bookings').set(auth).send({ facilityId: 'mock-rad-1', serviceId: 'mock-svc-ct', slotStartsAt: slot, referralId: 'rr_1' })).status).toBe(201); });
    expect(tables).toEqual(expect.arrayContaining(['ImagingBooking', 'ImagingReferral']));
    for (const t of except('referrals', 'bookings')) expect(tables).not.toContain(t);
    for (const t of ['BookingIntent', 'ClinicSiteBooking', 'LabBooking', 'VerticalBooking', 'CarePlanBooking']) expect(tables).not.toContain(t);
  });

  it('R003 a provider-originated listing sync writes the provider projection only: no referral, booking, analytics, campaign or attribution row changes', async () => {
    const tables = await changed(async () => { await seedProvider(c, { id: 'lst_sep', clinicianId: 'dr_sep', nameEn: 'Dr Separate Synthetic' }); });
    expect(tables).toContain('Provider');
    for (const t of except('providerRecords')) expect(tables).not.toContain(t);
  });

  it('R003 a profile view of a provider writes neither a booking, a referral, an attribution nor a campaign row', async () => {
    const id = await seedProvider(c, { id: 'lst_view', clinicianId: 'dr_view', nameEn: 'Dr View Synthetic' });
    const tables = await changed(async () => { await c.http().post(`/api/v1/providers/${id}/view`).expect(200); await c.get(CatalogService).search({ q: 'View' } as never); });
    for (const t of [...CLASS.referrals, ...CLASS.bookings, ...CLASS.campaigns, ...CLASS.attributionAndLeads]) expect(tables).not.toContain(t);
  });
});
