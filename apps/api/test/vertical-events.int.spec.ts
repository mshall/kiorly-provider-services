import { signKiorlyRequest, signWebhook } from '@kiorly/contracts';
import { createCtx, TestCtx } from './harness';
import { encryptField } from '@kiorly/platform/common/crypto';
import { kiorlyPatientRef } from '@kiorly/platform/passport/passport-public';
import { MockVerticalAdapter } from '../src/verticals/verticals-mock.adapter';
import { VerticalsService } from '../src/verticals/verticals.service';
import { providerIdOf } from '../src/verticals/vertical-core';

/**
 * Wave 2 (contracts 1.58.0, 1.59.0): Kiorly receives the six cross-product vertical events from Kiorly Clinic (Nurse, Physio), Kiorly Radiology and Kiorly Dental
 * (a signed Dental source is new) and lets a product verify a family grant. Events are idempotent on eventId, update the patient's read models where they match
 * (a hold made in the Kiorly app, a form receipt for a known patient) and are otherwise acknowledged and recorded; never dead-lettered. SYNTHETIC data.
 */
describe('vertical events and family-grant verification (wc-patient)', () => {
  let c: TestCtx; let mock: MockVerticalAdapter; let me: { Authorization: string }; let admin: { Authorization: string };
  const DENTAL = providerIdOf({ product: 'DENTAL', registrationId: 'pr_dental_mock', orgRef: 'mock-dental-1' });
  const NURSE = providerIdOf({ product: 'NURSE', registrationId: null, orgRef: 'mock-nurse-1' });
  const PHYSIO = providerIdOf({ product: 'PHYSIO', registrationId: null, orgRef: 'mock-physio-1' });
  const KEYS = { DENTAL: { id: 'pr_dental_mock', key: 'kp_dental_mock', secret: 'whs_dental_mock_0123456789' }, RADIOLOGY: { id: 'pr_radiology_mock', key: 'kp_rad_mock', secret: 'whs_rad_mock_0123456789' } };
  const gate = async (key: string, ids = ['TEST-FIXTURE-GATE']) => { for (const gateId of ids) await c.http().put(`/api/v1/admin/flags/${key}/gate`).set(admin).send({ gateId, approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200); };
  const book = async (pid: string, serviceRef: string, k: string, confirm = true) => {
    const s = (await c.http().get(`/api/v1/me/care/providers/${pid}/slots?serviceRef=${serviceRef}`).set(me).expect(200)).body.days[0].slots[0];
    const h = (await c.http().post('/api/v1/me/care/holds').set(me).set('idempotency-key', k).send({ providerId: pid, serviceRef, ...s }).expect(201)).body;
    if (!confirm) return h;
    return (await c.http().post(`/api/v1/me/care/bookings/${h.id}/confirm`).set(me).expect(200)).body;
  };
  const partnerEvent = (source: 'dental' | 'radiology', type: string, data: Record<string, unknown>, eventId = `ev_${Math.random().toString(36).slice(2)}`) => {
    const k = source === 'dental' ? KEYS.DENTAL : KEYS.RADIOLOGY;
    const body = JSON.stringify({ eventId, type, aggregateType: 'X', aggregateId: String(data.holdId ?? data.submissionId ?? 'x'), occurredAt: new Date().toISOString(), data });
    const s = signWebhook({ secret: k.secret, body, eventType: type, clientKey: k.key });
    return c.http().post(`/api/v1/webhooks/${source}`).set({ ...s.headers, 'content-type': 'application/json' }).send(body);
  };
  const verify = (b: Record<string, unknown>, who: 'DENTAL' | 'CLINIC' = 'CLINIC', orgHeader = 'mock-nurse-1') => {
    const path = '/api/v1/vertical/grants/verify'; const raw = JSON.stringify(b);
    const sig = who === 'CLINIC' ? signKiorlyRequest({ clientKey: 'kx_dev_client', clientSecret: 'kx_dev_webhook_secret', method: 'POST', path, body: raw }) : signKiorlyRequest({ clientKey: KEYS.DENTAL.key, clientSecret: KEYS.DENTAL.secret, method: 'POST', path, body: raw });
    return c.http().post(path).set({ ...sig.headers, ...(who === 'CLINIC' ? { 'X-Kiorly-Org-Ref': orgHeader } : {}), 'content-type': 'application/json' }).send(raw);
  };

  beforeAll(async () => { c = await createCtx(); mock = c.get(MockVerticalAdapter); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset(); mock.reset(); c.get(VerticalsService).clearCache();
    me = await c.as('sub_amira'); admin = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] });
    for (const [kind, k] of Object.entries(KEYS)) await c.prisma.partnerRegistration.create({ data: { id: k.id, kind, name: k.id, baseUrl: 'http://127.0.0.1:1', clientKey: k.key, clientSecretEnc: encryptField('cs_unused_0123456789'), webhookSecretEnc: encryptField(k.secret) } });
  });

  it('a signed Dental source exists; hold events update the hold the patient made in the app (idempotent on eventId); a hold made elsewhere is acknowledged and recorded', async () => {
    await gate('dental.marketplace');
    const h = await book(DENTAL, 'dental-checkup', 'ev-hold-0001', false);
    const holdId = (await c.prisma.verticalBooking.findUniqueOrThrow({ where: { id: h.id } })).holdId;
    const later = new Date(Date.now() + 15 * 60_000).toISOString();
    const held = { holdId, product: 'DENTAL', orgRef: 'mock-dental-1', serviceRef: 'dental-checkup', startsAt: h.startsAt, endsAt: h.endsAt, holdExpiresAt: later, channel: 'KIORLY_APP', depositRequiredMinor: 12000, currency: 'EGP' };
    expect((await partnerEvent('dental', 'VerticalBookingHeld', held, 'ev_dh_1').expect(200)).body.status).toBe('APPLIED');
    expect((await c.prisma.verticalBooking.findUniqueOrThrow({ where: { id: h.id } })).expiresAt.toISOString()).toBe(later);
    expect((await partnerEvent('dental', 'VerticalBookingHeld', held, 'ev_dh_1').expect(200)).body.status).toBe('DUPLICATE');
    expect((await partnerEvent('dental', 'VerticalBookingHoldResolved', { holdId, product: 'DENTAL', orgRef: 'mock-dental-1', outcome: 'CONFIRMED', bookingRef: 'bk_dental_1', resolvedAt: new Date().toISOString() }).expect(200)).body.status).toBe('APPLIED');
    expect(await c.prisma.verticalBooking.findUniqueOrThrow({ where: { id: h.id } })).toMatchObject({ status: 'CONFIRMED', bookingRef: 'bk_dental_1' });
    // the practice cancels later: the patient's booking shows it
    await partnerEvent('dental', 'VerticalBookingHoldResolved', { holdId, product: 'DENTAL', orgRef: 'mock-dental-1', outcome: 'RELEASED', resolvedAt: new Date().toISOString() }).expect(200);
    expect((await c.http().get('/api/v1/me/care/bookings').set(me).expect(200)).body.items).toEqual([]);
    // a hold the desk made (STAFF) is not the patient's Kiorly booking: acknowledged and recorded
    const staff = await partnerEvent('dental', 'VerticalBookingHeld', { ...held, holdId: 'desk_hold_1', channel: 'STAFF' }, 'ev_dh_staff').expect(200);
    expect(staff.body.status).toBe('IGNORED');
    expect(await c.prisma.webhookReceipt.findUnique({ where: { eventId: 'ev_dh_staff' } })).toMatchObject({ source: 'dental', type: 'VerticalBookingHeld', status: 'IGNORED' });
    // a Dental source never speaks for another product
    expect((await partnerEvent('dental', 'VerticalBookingHeld', { ...held, product: 'RADIOLOGY' }).expect(200)).body.status).toBe('IGNORED');
    expect((await partnerEvent('dental', 'LabResultReleased', { orderId: 'x' }).expect(403)).body.code).toBe('EVENT_NOT_PERMITTED');
  });

  it('the Radiology source may send the vertical events (no longer dead-lettered) and every one of the six is acknowledged and recorded', async () => {
    for (const [type, data] of [
      ['VerticalBookingHeld', { holdId: 'r1', product: 'RADIOLOGY', orgRef: 'mock-radiology-1', serviceRef: 's', startsAt: '2030-01-01T08:00:00Z', endsAt: '2030-01-01T08:15:00Z', holdExpiresAt: '2030-01-01T07:50:00Z', channel: 'STAFF' }],
      ['VerticalBookingHoldResolved', { holdId: 'r1', product: 'RADIOLOGY', orgRef: 'mock-radiology-1', outcome: 'EXPIRED', resolvedAt: '2030-01-01T07:50:00Z' }],
      ['FormSubmitted', { submissionId: 'rs1', product: 'RADIOLOGY', orgRef: 'mock-radiology-1', templateRef: 'imaging-safety', templateVersion: 1, kind: 'QUESTIONNAIRE', channel: 'KIOSK', patientRef: 'kxpr_unknown', answersSha256: 'a'.repeat(64), submittedAt: '2030-01-01T07:00:00Z' }],
      ['InsuranceClaimStateChanged', { claimId: 'cl1', product: 'RADIOLOGY', orgRef: 'mock-radiology-1', payerRef: 'p1', payerMode: 'MOCK', stage: 'CLAIM', status: 'SUBMITTED', currency: 'EGP', patientRef: 'kxpr_unknown', changedAt: '2030-01-01T07:00:00Z' }],
      ['AssessmentScored', { recordId: 'as1', product: 'RADIOLOGY', orgRef: 'mock-radiology-1', instrumentRef: 'i', instrumentVersion: 1, completedBy: 'PATIENT', patientRef: 'kxpr_unknown', scoredAt: '2030-01-01T07:00:00Z' }],
    ] as const) {
      const r = await partnerEvent('radiology', type, data as Record<string, unknown>, `ev_rad_${type}`).expect(200);
      expect([r.body.status, type]).toEqual(['IGNORED', type]);
      expect(await c.prisma.webhookReceipt.findUnique({ where: { eventId: `ev_rad_${type}` } })).toMatchObject({ source: 'radiology', status: 'IGNORED' });
    }
    expect(await c.prisma.inboundEventInbox.count({ where: { state: 'DEAD' } })).toBe(0);
    // SerialDispensed comes from Kiorly Pharmacy (no patient reference): acknowledged and recorded
    expect((await c.webhook('SerialDispensed', { packId: 'pk1', orgRef: 'ph1', gtin: '06223000000014', serial: 'SN1', lot: 'L1', expiry: '2028-01-31', verification: 'VERIFIED_MOCK', dispensedAt: '2030-01-01T07:00:00Z' }).then((r) => r.body.status))).toBe('IGNORED');
  });

  it('FormSubmitted from the Clinic (a kiosk) adds a receipt to the patient it matches by their organisation-local key; flag off acknowledges only', async () => {
    await book(PHYSIO, 'physio-clinic', 'ev-physio-0001');
    const patientRef = kiorlyPatientRef('sub_amira', null, 'kiorly-clinic', 'PHYSIO');
    const ev = { submissionId: 'kiosk_1', product: 'PHYSIO', orgRef: 'mock-physio-1', templateRef: 'pain-nrs', templateVersion: 1, kind: 'QUESTIONNAIRE', channel: 'KIOSK', patientRef, answersSha256: 'b'.repeat(64), submittedAt: new Date().toISOString() };
    expect((await c.webhook('FormSubmitted', ev)).body.status).toBe('APPLIED');
    expect(await c.prisma.verticalFormReceipt.findFirst({ where: { submissionId: 'kiosk_1' } })).toMatchObject({ sub: 'sub_amira', product: 'PHYSIO', answersSha256: 'b'.repeat(64), score: null });
    expect((await c.webhook('FormSubmitted', { ...ev, submissionId: 'kiosk_2', patientRef: 'kxpr_someone_else' })).body.status).toBe('IGNORED');
    await c.http().put('/api/v1/admin/flags/kiorly.vertical_events/values').set(admin).send({ scope: 'GLOBAL', value: 'OFF', reason: 'test', ticket: 'T-1', emergency: true }).expect(200);
    expect((await c.webhook('FormSubmitted', { ...ev, submissionId: 'kiosk_3' })).body.status).toBe('IGNORED');
    expect(await c.prisma.verticalFormReceipt.count({ where: { submissionId: 'kiosk_3' } })).toBe(0);
  });

  it('grant verify: signed product call; ACTIVE with VIEW only for the owner\'s key at an organisation where the owner booked; nothing for anyone else; flag off is 403', async () => {
    await gate('clinic.home_visits', ['GHV1', 'GHV2']); await gate('kiorly.home_visits', ['GHV1', 'GHV2']);
    await c.prisma.patientProfile.upsert({ where: { sub: 'sub_omar' }, update: { phone: '+201000000002' }, create: { sub: 'sub_omar', phone: '+201000000002' } });
    await book(NURSE, 'nurse-home-visit', 'ev-nurse-0001');
    await c.http().post('/api/v1/me/care/family').set(me).send({ phone: '+201000000002', days: 30 }).expect(201);
    const g = await c.prisma.careFamilyGrant.findFirstOrThrow({ where: { ownerSub: 'sub_amira' } });
    const patientRef = kiorlyPatientRef('sub_amira', null, 'kiorly-clinic', 'NURSE');
    const unsigned = await c.http().post('/api/v1/vertical/grants/verify').send({ grantRef: g.id, orgRef: 'mock-nurse-1', patientRef });
    expect(unsigned.status).toBe(401);
    expect((await verify({ grantRef: g.id, orgRef: 'mock-nurse-1', patientRef }).expect(200)).body).toMatchObject({ grantRef: g.id, status: 'PENDING', scopes: [] });
    await c.http().post(`/api/v1/me/care/family/${g.id}/accept`).set(await c.as('sub_omar')).expect(200);
    const ok = (await verify({ grantRef: g.id, orgRef: 'mock-nurse-1', patientRef }).expect(200)).body;
    expect(ok).toMatchObject({ grantRef: g.id, status: 'ACTIVE', scopes: ['VIEW'], expiresAt: g.expiresAt.toISOString(), checkedAt: expect.any(String) });
    expect(Object.keys(ok).sort()).toEqual(['checkedAt', 'expiresAt', 'grantRef', 'scopes', 'status']); // nothing about the member or the patient
    for (const [b, why] of [[{ grantRef: g.id, orgRef: 'mock-nurse-1', patientRef: 'kxpr_other' }, 'another patient'], [{ grantRef: 'kx_cf_nope1234', orgRef: 'mock-nurse-1', patientRef }, 'unknown grant'], [{ grantRef: g.id, orgRef: 'mock-nurse-2', patientRef }, 'no booking there']] as const)
      expect([why, (await verify(b as Record<string, unknown>, 'CLINIC', String((b as unknown as { orgRef: string }).orgRef)).expect(200)).body]).toEqual([why, expect.objectContaining({ status: 'UNKNOWN', scopes: [] })]);
    expect((await verify({ grantRef: g.id, orgRef: 'mock-nurse-2', patientRef }, 'CLINIC', 'mock-nurse-1').expect(403)).body.code).toBe('PARTNER_ORG_MISMATCH'); // the body cannot name another organisation
    expect((await verify({ grantRef: g.id, orgRef: 'mock-nurse-1', patientRef }, 'DENTAL').expect(200)).body.status).toBe('UNKNOWN'); // Dental is not where this care happens
    await c.http().delete(`/api/v1/me/care/family/${g.id}`).set(me).expect(200);
    expect((await verify({ grantRef: g.id, orgRef: 'mock-nurse-1', patientRef }).expect(200)).body).toMatchObject({ status: 'REVOKED', scopes: [] });
    await c.http().put('/api/v1/admin/flags/kiorly.vertical_grant_verify/values').set(admin).send({ scope: 'GLOBAL', value: 'OFF', reason: 'test', ticket: 'T-1', emergency: true }).expect(200);
    expect((await verify({ grantRef: g.id, orgRef: 'mock-nurse-1', patientRef }).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED', key: 'kiorly.vertical_grant_verify' });
  });
});
