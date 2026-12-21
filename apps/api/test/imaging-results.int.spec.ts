import { createCtx, TestCtx } from './harness';
import { MockImagingAdapter } from '../src/imaging/imaging-mock.adapter';

/** Patient results proxy (R-P0-10 follow-up): released reports, viewer link and sharing read through the centre. Synthetic data, mocked radiology adapter, no network, nothing stored. */
describe('Imaging results proxy: released reports, images, sharing', () => {
  let c: TestCtx; let mock: MockImagingAdapter; let amira: { Authorization: string }; let omar: { Authorization: string }; let ops1: { Authorization: string }; let ops2: { Authorization: string };
  const FLAG = 'kiorly.radiology_bookings';
  const base = '/api/v1/me/imaging/reports';
  const gate = () => c.http().put(`/api/v1/admin/flags/${FLAG}/gate`).set(ops1).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
  const verify = async (facilityId: string) => {
    const p = (await c.http().post(`/api/v1/admin/imaging/facility-review/${facilityId}/proposals`).set(ops1).send({ action: 'APPROVE' }).expect(201)).body;
    await c.http().post(`/api/v1/admin/imaging/facility-review/proposals/${p.id}/confirm`).set(ops2).expect(200);
  };
  /** The patient books at mock-rad-1 against a referral issued by the clinic (the only way a centre becomes theirs). */
  const bookAs = async (sub: string, auth: { Authorization: string }, referralId: string) => {
    await c.prisma.kiorlyPatientLink.upsert({ where: { sub_clinicId_kiorlyPatientId: { sub, clinicId: 'cl_1', kiorlyPatientId: `pat_${sub}` } }, create: { sub, clinicId: 'cl_1', kiorlyPatientId: `pat_${sub}`, evidence: 'PHONE' }, update: {} });
    await c.webhook('RadiologyReferralIssued', { referralId, clinicId: 'cl_1', patientRef: `pat_${sub}`, version: 1, modality: 'CT', priority: 'ROUTINE', issuedAt: new Date().toISOString(), validUntil: new Date(Date.now() + 30 * 86400_000).toISOString(), digestSha256: 'b'.repeat(64), trustLevel: 'PLATFORM_ATTESTED', consentToken: 'ct_x' }, { aggregateId: referralId, aggregateType: 'RadiologyReferral' });
    const slot = (await c.http().get('/api/v1/imaging/facilities/mock-rad-1/services/mock-svc-ct/slots').set(auth).expect(200)).body.slots[0].startsAt;
    await c.http().post('/api/v1/imaging/bookings').set(auth).send({ facilityId: 'mock-rad-1', serviceId: 'mock-svc-ct', slotStartsAt: slot, referralId }).expect(201);
  };

  beforeAll(async () => { c = await createCtx(); mock = c.get(MockImagingAdapter); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset(); mock.reset();
    amira = await c.as('sub_amira'); omar = await c.as('sub_omar'); ops1 = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] }); ops2 = await c.as('adm2', { roles: ['super_admin', 'ops_admin'] });
    await gate(); await c.http().post('/api/v1/admin/imaging/facilities/sync').set(ops1).expect(200); await verify('mock-rad-1');
  });

  it('a patient with no booking has no centres: empty list, and any report id answers 404', async () => {
    mock.release({ externalId: 'sub_amira', reportId: 'r1' });
    expect((await c.http().get(base).set(amira).expect(200)).body).toEqual({ items: [], unavailable: [] });
    expect((await c.http().get(`${base}/mock-rad-1/r1`).set(amira)).body.code).toBe('REPORT_NOT_FOUND');
  });

  it('lists and opens released reports for the patient only, stores nothing, and audits ids without content', async () => {
    await bookAs('sub_amira', amira, 'rr_1'); await bookAs('sub_omar', omar, 'rr_2');
    mock.release({ externalId: 'sub_amira', reportId: 'r1', impression: 'AMIRA-ONLY-TEXT' }); mock.release({ externalId: 'sub_omar', reportId: 'r2', impression: 'OMAR-ONLY-TEXT' });
    const list = (await c.http().get(base).set(amira).expect(200)).body;
    expect(list.items).toEqual([expect.objectContaining({ facilityId: 'mock-rad-1', facilityName: 'Mock Nile Imaging Centre', reportId: 'r1', state: 'RELEASED', modality: 'CT' })]);
    const one = (await c.http().get(`${base}/mock-rad-1/r1`).set(amira).expect(200)).body;
    expect(one.document).toMatchObject({ impression: 'AMIRA-ONLY-TEXT', verificationCode: 'MOCK-VERIFY-1', state: 'RELEASED' });
    expect(one.imagesAvailable).toBe(true);
    expect((await c.http().get(`${base}/mock-rad-1/r2`).set(amira)).status).toBe(404); // another patient's report
    const audit = await c.prisma.auditLog.findMany({ where: { action: 'imaging.report_read' } });
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain('AMIRA-ONLY-TEXT');
    expect((await c.prisma.imagingBooking.findMany()).every((b) => b.reportId === null)).toBe(true); // nothing about the report is kept on the booking
  });

  it('a centre that is down is reported in `unavailable`; the call itself still succeeds', async () => {
    await bookAs('sub_amira', amira, 'rr_1');
    mock.state.outage = true;
    expect((await c.http().get(base).set(amira).expect(200)).body).toEqual({ items: [], unavailable: ['mock-rad-1'] });
    expect((await c.http().get(`${base}/mock-rad-1/r1`).set(amira)).status).toBe(503);
  });

  it('image link: https only, labelled for review; refused when the centre does not offer images; unknown report is 404', async () => {
    await bookAs('sub_amira', amira, 'rr_1'); mock.release({ externalId: 'sub_amira', reportId: 'r1' });
    expect((await c.http().post(`${base}/mock-rad-1/r1/images`).set(amira).expect(200)).body).toMatchObject({ forReviewOnly: true, expiresInSeconds: 300, viewerUrl: expect.stringMatching(/^https:\/\//) });
    mock.state.imagesOffered = false;
    expect((await c.http().get(`${base}/mock-rad-1/r1`).set(amira).expect(200)).body.imagesAvailable).toBe(false);
    expect((await c.http().post(`${base}/mock-rad-1/r1/images`).set(amira)).body.code).toBe('IMAGES_NOT_OFFERED');
    expect((await c.http().post(`${base}/mock-rad-1/nope/images`).set(amira)).status).toBe(404);
  });

  it('sharing: audience and expiry validated, only the patient\'s own released report, audited', async () => {
    await bookAs('sub_amira', amira, 'rr_1'); mock.release({ externalId: 'sub_amira', reportId: 'r1' }); mock.release({ externalId: 'sub_amira', reportId: 'r0', state: 'SUPERSEDED' });
    const ok = (await c.http().post(`${base}/mock-rad-1/r1/share`).set(amira).send({ audience: 'REFERRER', expiresInHours: 24 }).expect(201)).body;
    expect(ok).toMatchObject({ audience: 'REFERRER', url: expect.stringMatching(/^https:\/\//) });
    expect((await c.http().post(`${base}/mock-rad-1/r1/share`).set(amira).send({ audience: 'PATIENT' })).body.code).toBe('INVALID_AUDIENCE');
    expect((await c.http().post(`${base}/mock-rad-1/r1/share`).set(amira).send({ audience: 'REFERRER', expiresInHours: 999 })).status).toBe(400);
    expect((await c.http().post(`${base}/mock-rad-1/r0/share`).set(amira).send({ audience: 'REFERRER' })).status).toBe(422); // superseded: not shareable
    expect((await c.http().post(`${base}/mock-rad-1/r1/share`).set(omar).send({ audience: 'REFERRER' })).status).toBe(404);
    expect(await c.prisma.auditLog.count({ where: { action: 'imaging.report_shared' } })).toBe(1);
  });

  it('requires sign-in', async () => { expect((await c.http().get(base)).status).toBe(401); });
});
