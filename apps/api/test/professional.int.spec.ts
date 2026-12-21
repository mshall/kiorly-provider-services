import 'reflect-metadata';
import { createCtx, futureSlot, productHeaders, seedProvider, TestCtx } from './harness';
import { STEP_UP_ACR } from '@kiorly/platform/common/auth';
import { ProfessionalCalendarService, ProfessionalFinanceService } from '../src/professional/professional-public';

/** Professional OS on the real database: atomic holds under concurrency, free/busy privacy, organisation isolation, profiles. Synthetic data only. */
describe('professional operating system', () => {
  let c: TestCtx;
  let calendar: ProfessionalCalendarService;
  type H = { Authorization: string };
  let ops: H, doctor: H, hpA: H, hpB: H, patient: H;
  let pid: string;
  const BASE = '/api/v1/professional';
  const day = (h: number, m = 0) => new Date(Date.UTC(2027, 5, 7, h, m)).toISOString();
  const mfa = async (sub: string, roles: string[]) => ({ Authorization: `Bearer ${await c.token({ sub, roles, claims: { acr: STEP_UP_ACR, amr: ['mfa'], auth_time: Math.floor(Date.now() / 1000) } })}` });
  const flag = (key: string) => c.http().put(`/api/v1/admin/flags/${key}/gate`).set(ops).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
  const facilityHold = (h: H, f: string, reference: string, from = 10, to = 11, extra: object = {}) => c.http().post(`${BASE}/organizations/${f}/holds`).set(h).send({ practitionerId: pid, reference, category: 'APPOINTMENT', startsAt: day(from), endsAt: day(to), ...extra });
  const product = (path: string, body: object, key = 'kiorly-clinic') => {
    const raw = JSON.stringify(body);
    return c.http().post(`${BASE}/product/${path}`).set(productHeaders(key, `${BASE}/product/${path}`, undefined, 'POST', raw)).set('content-type', 'application/json').send(raw);
  };

  beforeAll(async () => { c = await createCtx(); calendar = c.get(ProfessionalCalendarService); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    ops = await mfa('adm1', ['super_admin', 'ops_admin']);
    doctor = await c.as('sub_doc', { roles: ['clinician'] });
    hpA = await c.as('sub_hp_a', { roles: ['hospital_partner'] });
    hpB = await c.as('sub_hp_b', { roles: ['hospital_partner'] });
    patient = await c.as('sub_pat');
    await flag('kiorly.professional_workspace');
    pid = (await c.prisma.registryPractitioner.create({ data: { accountSub: 'sub_doc', market: 'EG', nameEn: 'Synthetic Surgeon', nameAr: 'جراح تجريبي', specialty: 'ORTHOPAEDICS', licenceAuthority: 'SYN', licenceNumber: 'L1', status: 'VERIFIED', createdBy: 'seed', verifiedBy: 'seed2' } })).id;
    for (const [id, sub] of [['fac_a', 'sub_hp_a'], ['fac_b', 'sub_hp_b']] as const) {
      await c.prisma.registryFacility.create({ data: { id, market: 'EG', kind: 'HOSPITAL', nameEn: `Synthetic ${id}`, nameAr: 'مستشفى تجريبي', licenceAuthority: 'SYN', licenceNumber: id, procedureCapabilities: ['proc_knee'], status: 'VERIFIED', createdBy: 'seed' } });
      await c.prisma.registryAffiliation.create({ data: { practitionerId: pid, facilityId: id, status: 'ACTIVE', requestedBy: 'seed', decidedBy: 'seed2' } });
      await c.prisma.surgicalActorScope.create({ data: { sub, kind: 'FACILITY', ref: id, grantedBy: 'seed' } });
    }
  });

  it('is closed until the gate is recorded', async () => {
    await c.reset();
    await c.http().get(`${BASE}/me/home`).set(doctor).expect(403);
  });

  it('twelve concurrent bookings of one slot from two hospitals and a product: exactly one wins', async () => {
    await c.prisma.professionalLink.create({ data: { practitionerId: pid, product: 'CLINIC', orgRef: 'org_c', externalRef: 'clin_1', createdBy: 'seed' } });
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => i % 3 === 0 ? facilityHold(hpA, 'fac_a', `a${i}`)
      : i % 3 === 1 ? facilityHold(hpB, 'fac_b', `b${i}`)
        : product('holds', { orgRef: 'org_c', practitionerRef: 'clin_1', reference: `c${i}`, source: 'CLINIC', category: 'APPOINTMENT', startsAt: day(10), endsAt: day(11) })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409).map((r) => r.body.code)).toEqual(Array(11).fill('PRACTITIONER_NOT_AVAILABLE'));
    expect(await c.prisma.professionalCalendarEntry.count({ where: { state: 'HELD' } })).toBe(1);
  });

  it('the database itself refuses an overlap, even from a writer that skips the lock', async () => {
    const row = (sourceRef: string) => c.prisma.professionalCalendarEntry.create({ data: { practitionerId: pid, source: 'HOSPITAL', sourceRef, category: 'APPOINTMENT', startsAt: day(10), endsAt: day(11), blockedFrom: day(10), blockedTo: day(11), createdBy: 'raw' } });
    const out = await Promise.allSettled([row('x'), row('y'), row('z')]);
    expect(out.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
  });

  it('retries are one hold; a failed reschedule keeps the old time; cancel and expiry free it', async () => {
    const first = (await facilityHold(hpA, 'fac_a', 'r1').expect(201)).body;
    await facilityHold(hpA, 'fac_a', 'r1').expect(201);
    expect(await c.prisma.professionalCalendarEntry.count()).toBe(1);
    await facilityHold(hpA, 'fac_a', 'r2', 12, 13).expect(201);
    await facilityHold(hpA, 'fac_a', 'r1', 12, 13).expect(409);
    expect((await c.prisma.professionalCalendarEntry.findFirstOrThrow({ where: { sourceRef: 'fac_a:r1' } })).startsAt.toISOString()).toBe(day(10));
    await c.http().post(`${BASE}/organizations/fac_a/holds/r1/confirm`).set(hpA).expect(201);
    await c.http().delete(`${BASE}/organizations/fac_a/holds/r1`).set(hpA).expect(200);
    await c.http().delete(`${BASE}/organizations/fac_a/holds/r1`).set(hpA).expect(200);
    await facilityHold(hpB, 'fac_b', 'r3').expect(201);
    await c.prisma.professionalCalendarEntry.updateMany({ where: { sourceRef: 'fac_b:r3' }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });
    await facilityHold(hpA, 'fac_a', 'r4').expect(201);
    await c.http().post(`${BASE}/organizations/fac_b/holds/r3/confirm`).set(hpB).expect(409);
    expect(first.warnings).toEqual([]);
  });

  it('keeps travel time between facilities and preparation buffers', async () => {
    await facilityHold(hpA, 'fac_a', 't1', 10, 11).expect(201);
    await facilityHold(hpB, 'fac_b', 't2', 11, 12).expect(409); // another site, no time to get there
    await facilityHold(hpA, 'fac_a', 't3', 11, 12).expect(201); // same site
    await facilityHold(hpA, 'fac_a', 't4', 13, 14, { prepMin: 90 }).expect(409);
  });

  it('shows another organisation busy time only, never what it is or who it is for', async () => {
    await calendar.hold({ practitionerId: pid, source: 'SURGICAL', sourceRef: 'case1', category: 'SURGERY', orgRef: 'fac_b', facilityId: 'fac_b', startsAt: new Date(day(10)), endsAt: new Date(day(13)), title: 'Patient Mona knee', confirmed: true, actor: 'seed' });
    const url = (f: string) => `${BASE}/organizations/${f}/practitioners/${pid}/availability?from=${day(9)}&to=${day(15)}`;
    const body = (await c.http().get(url('fac_a')).set(hpA).expect(200)).body;
    expect(body.segments.map((s: { status: string }) => s.status)).toEqual(['UNKNOWN', 'BUSY', 'UNKNOWN']);
    expect(JSON.stringify(body)).not.toMatch(/Mona|knee|fac_b|case1|SURGERY/);
    const home = (await c.http().get(`${BASE}/organizations/fac_a`).set(hpA).expect(200)).body;
    expect(JSON.stringify(home)).not.toMatch(/Mona|case1|fac_b/);
    // organisation and practitioner isolation
    await c.http().get(`${BASE}/organizations/fac_b`).set(hpA).expect(403);
    await c.http().get(url('fac_b')).set(hpA).expect(403);
    await c.prisma.registryAffiliation.updateMany({ where: { facilityId: 'fac_a' }, data: { status: 'REVOKED' } });
    await c.http().get(url('fac_a')).set(hpA).expect(404);
    await c.http().get(`${BASE}/me/home`).set(patient).expect(404);
  });

  it('a product writes only its own sources for linked records, and a silent source makes surgery fail closed', async () => {
    const body = { orgRef: 'org_c', practitionerRef: 'clin_1', reference: 'p1', source: 'CLINIC', category: 'APPOINTMENT', startsAt: day(10), endsAt: day(11) };
    await product('holds', body).expect(404);
    await c.prisma.professionalLink.create({ data: { practitionerId: pid, product: 'CLINIC', orgRef: 'org_c', externalRef: 'clin_1', requiresSync: true, createdBy: 'seed' } });
    await product('holds', body, 'kiorly-dental').expect(403);
    await c.http().post(`${BASE}/product/holds`).send(body).expect(401);
    const surgery = { practitionerId: pid, source: 'SURGICAL', sourceRef: 's1', category: 'SURGERY', startsAt: new Date(day(14)), endsAt: new Date(day(15)), actor: 'seed' };
    await expect(calendar.hold(surgery)).rejects.toMatchObject({ code: 'AVAILABILITY_UNKNOWN' });
    expect((await facilityHold(hpA, 'fac_a', 'u1', 16, 17).expect(201)).body.warnings).toEqual(['AVAILABILITY_UNCERTAIN']);
    await product('holds', body).expect(201); // the product reporting in is what makes it current again
    await calendar.hold(surgery);
    await product('holds/confirm', { orgRef: 'org_c', reference: 'p1', source: 'CLINIC' }).expect(201);
    // a booking made while disconnected is recorded and flagged, never silently accepted
    const late = (await product('records', { ...body, reference: 'p2', startsAt: day(10, 30), endsAt: day(11, 30) }).expect(201)).body;
    expect(late.conflict).toBe(true);
    // the product moves a booking to another of its practitioners: one row, the first one is free again
    const other = (await c.prisma.registryPractitioner.create({ data: { market: 'EG', nameEn: 'Second Synthetic', nameAr: 'طبيب تجريبي', specialty: 'ORTHOPAEDICS', licenceAuthority: 'SYN', licenceNumber: 'L2', status: 'VERIFIED', createdBy: 'seed', verifiedBy: 'seed2' } })).id;
    await c.prisma.professionalLink.create({ data: { practitionerId: other, product: 'CLINIC', orgRef: 'org_c', externalRef: 'clin_2', createdBy: 'seed' } });
    await product('records', { ...body, practitionerRef: 'clin_2', reference: 'p3', startsAt: day(12), endsAt: day(13) }).expect(201);
    await product('records', { ...body, reference: 'p3', startsAt: day(12), endsAt: day(13) }).expect(201);
    expect((await c.prisma.professionalCalendarEntry.findMany({ where: { sourceRef: 'org_c:p3' } })).map((e) => e.practitionerId)).toEqual([pid]);
    const mine = (await c.http().get(`${BASE}/me/calendar?from=${day(9)}&to=${day(18)}`).set(doctor).expect(200)).body;
    expect(mine.conflicts).toHaveLength(1);
    expect((await c.http().get(`${BASE}/me/tasks`).set(doctor).expect(200)).body.tasks.map((t: { kind: string }) => t.kind)).toContain('CALENDAR_CONFLICT');
    await product('holds/cancel', { orgRef: 'org_c', reference: 'p1', source: 'CLINIC' }).expect(201);
  });

  it('marketplace booking is refused when the practitioner is committed elsewhere, and holds the time otherwise', async () => {
    await c.http().put('/api/v1/me/profile').set(patient).send({ nameEn: 'Amira Samy', nationalId: '29004020101234' }).expect(200);
    const slot = futureSlot(); const other = futureSlot(50); const early = futureSlot(60);
    c.kiorly.slots = [slot, other, early];
    const providerId = await seedProvider(c, {});
    await c.prisma.professionalLink.create({ data: { practitionerId: pid, product: 'KIORLY_PROVIDER', externalRef: providerId, createdBy: 'seed' } });
    await calendar.hold({ practitionerId: pid, source: 'SURGICAL', sourceRef: 'op', category: 'SURGERY', startsAt: new Date(slot.startsAt), endsAt: new Date(slot.endsAt), confirmed: true, actor: 'seed' });
    const book = (s: object) => c.http().post('/api/v1/bookings').set(patient).send({ providerId, typeId: 'typ_1', ...s });
    // flag off: a clash on the calendar changes nothing, and nothing is written
    await calendar.hold({ practitionerId: pid, source: 'SURGICAL', sourceRef: 'op0', category: 'SURGERY', startsAt: new Date(early.startsAt), endsAt: new Date(early.endsAt), confirmed: true, actor: 'seed' });
    await book(early).expect(201);
    expect(await c.prisma.professionalCalendarEntry.count({ where: { source: 'KIORLY' } })).toBe(0);
    await flag('kiorly.professional_calendar');
    const refused = await book(slot).expect(409);
    expect(refused.body.code).toBe('SLOT_TAKEN');
    expect(c.kiorly.callsTo('POST', '/holds')).toHaveLength(1); // only the flag-off booking reached the Clinic
    const ok = await book(other).expect(201);
    const entry = () => c.prisma.professionalCalendarEntry.findFirstOrThrow({ where: { source: 'KIORLY', sourceRef: ok.body.id } });
    expect((await entry()).state).toBe('HELD');
    await c.http().post(`/api/v1/bookings/${ok.body.id}/confirm`).set(patient).send({ marketplaceConsent: true, remindersConsent: true }).expect(200);
    expect((await entry()).state).toBe('CONFIRMED');
    await c.http().post(`/api/v1/bookings/${ok.body.id}/cancel`).set(patient).send({}).expect(200);
    expect((await entry()).state).toBe('CANCELLED');
  });

  it('keeps personal and organisation money apart', async () => {
    const finance = c.get(ProfessionalFinanceService);
    const earn = { practitionerId: pid, source: 'SURGICAL', currency: 'EGP', status: 'EXPECTED' as const, occurredAt: new Date(), kind: 'SURGEON_FEE' as const };
    await finance.recordEarning({ ...earn, orgRef: 'fac_a', sourceRef: 'e1', amountMinor: 500000 });
    await finance.recordEarning({ ...earn, orgRef: 'fac_a', sourceRef: 'e1', amountMinor: 500000 });
    await finance.recordEarning({ ...earn, orgRef: 'fac_b', sourceRef: 'e2', amountMinor: 300000 });
    await expect(finance.recordEarning({ ...earn, orgRef: 'fac_a', sourceRef: 'e1', amountMinor: 1 })).rejects.toMatchObject({ code: 'EARNING_IMMUTABLE' });
    const mine = (await c.http().get(`${BASE}/me/finance`).set(doctor).expect(200)).body;
    expect(mine.totals).toEqual([{ currency: 'EGP', outstandingMinor: 800000, settledMinor: 0 }]);
    await c.http().get(`${BASE}/organizations/fac_a/finance`).set(hpA).expect(403); // partnership alone is not financial access
    await c.http().post(`${BASE}/ops/finance-grants`).set(ops).send({ sub: 'sub_hp_a', orgRef: 'fac_a', active: true }).expect(201);
    const org = (await c.http().get(`${BASE}/organizations/fac_a/finance`).set(hpA).expect(200)).body;
    expect(org.entries).toHaveLength(1);
    expect(JSON.stringify(org)).not.toContain('fac_b');
  });

  it('publishes one profile per practitioner with source-attributed reviews and no self-review', async () => {
    await flag('kiorly.professional_profiles');
    const providerId = await seedProvider(c, {});
    await c.prisma.professionalLink.create({ data: { practitionerId: pid, product: 'KIORLY_PROVIDER', externalRef: providerId, createdBy: 'seed' } });
    await c.http().get(`${BASE}/public/practitioners/${pid}`).expect(404);
    await c.http().put(`${BASE}/me/profile`).set(doctor).send({ published: true, bioEn: 'Synthetic bio', languages: ['ar', 'en'] }).expect(200);
    const review = (n: number, sub: string, rating: number) => c.prisma.review.create({ data: { bookingId: `bk${n}`, sub, providerId, clinicId: 'cl', clinicianId: 'cn', kiorlyAppointmentId: `ap${n}`, rating, text: `review ${n}`, editableUntil: new Date() } });
    await review(1, 'sub_pat', 4);
    await review(2, 'sub_doc', 5);
    const body = (await c.http().get(`${BASE}/public/practitioners/${pid}`).expect(200)).body;
    expect(body.reviews).toMatchObject({ count: 1, average: 4 });
    expect(body.reviews.sources).toHaveLength(1);
    expect(body.locations).toHaveLength(2);
    expect(JSON.stringify(body)).not.toMatch(/sub_pat|sub_doc|licenceNumber/);
    expect((await c.http().get(`${BASE}/public/practitioners?market=EG`).expect(200)).body.results).toHaveLength(1);
    await c.prisma.registryPractitioner.update({ where: { id: pid }, data: { status: 'SUSPENDED' } });
    await c.http().get(`${BASE}/public/practitioners/${pid}`).expect(404);
  });

  it('home and surgeon workspace show assigned cases without clinical content', async () => {
    const mine = await c.prisma.surgicalCase.create({ data: { clinicianRef: 'sub_doc', facilityRef: 'fac_a', procedureId: 'proc_knee', patientDisplayRef: 'P-1', intakeJson: { secret: 'intake-secret' } } });
    await c.prisma.surgicalCase.create({ data: { clinicianRef: 'sub_other', facilityRef: 'fac_a' } });
    const a = await c.prisma.registryAffiliation.findFirstOrThrow({ where: { facilityId: 'fac_a' } });
    await c.prisma.registryPrivilege.create({ data: { affiliationId: a.id, procedureId: 'proc_knee', grantedBy: 'seed', evidenceRef: 'syn', validTo: new Date(Date.now() + 10 * 86_400_000) } });
    const s = (await c.http().get(`${BASE}/me/surgeon`).set(doctor).expect(200)).body;
    expect(s.cases.map((x: { id: string }) => x.id)).toEqual([mine.id]);
    expect(JSON.stringify(s)).not.toContain('intake-secret');
    expect(s.cases[0].next).toBe('ASSESS');
    expect(s.expiring.map((x: { kind: string }) => x.kind)).toEqual(['PRIVILEGE_EXPIRY']);
    expect(s.profile.specialty).toBe('ORTHOPAEDICS');
    const home = (await c.http().get(`${BASE}/me/home`).set(doctor).expect(200)).body;
    expect(home.tasks.map((t: { kind: string }) => t.kind).sort()).toEqual(['CASE_AWAITING_CLINICIAN', 'PRIVILEGE_EXPIRY']);
    expect(home.affiliations).toHaveLength(2);
    // only quotations and disputes of the surgeon's own cases, and never the patient's price
    const theirs = await c.prisma.surgicalCase.findFirstOrThrow({ where: { clinicianRef: 'sub_other' } });
    for (const [caseId, id] of [[mine.id, 'q-mine'], [theirs.id, 'q-theirs']]) {
      await c.prisma.surgicalQuotation.create({ data: { quotationId: id!, caseId: caseId!, templateId: 't', templateVersion: 1, status: 'ISSUED', patientPayableMinor: 999999, medicalApprovalBy: 'sub_doc' } });
      await c.prisma.raDispute.create({ data: { kind: 'QUOTATION', caseId: caseId!, raisedByOrgRef: 'x', evidenceRef: 'syn', description: 'commercial-text', reviewDueAt: new Date(), raisedBy: 'seed' } });
    }
    await c.prisma.surgicalCase.update({ where: { id: mine.id }, data: { journeyStatus: 'COMPLETED', domainStates: { recovery: 'FOLLOW_UP_IN_PROGRESS' } } });
    const after = (await c.http().get(`${BASE}/me/surgeon`).set(doctor).expect(200)).body;
    expect(after.cases.map((x: { next: string }) => x.next)).toEqual(['FOLLOW_UP']);
    expect(after.quotations).toEqual([{ quotationId: 'q-mine', caseId: mine.id, status: 'ISSUED', validUntil: null, approvedByMe: true }]);
    expect(after.disputes.map((x: { caseId: string }) => x.caseId)).toEqual([mine.id]);
    expect(JSON.stringify(after)).not.toMatch(/999999|commercial-text/);
  });
});
