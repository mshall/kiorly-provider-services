import { PortRegistry, PortUnavailableError } from '@kiorly/platform/service-ports/service-ports-public';
import { createCtx, futureSlot, seedProvider, TestCtx } from './harness';
import { BookingService } from '../src/booking/booking-public';
import { CatalogService } from '../src/catalog/catalog-public';
import { canTransition, EDGES, nextStatus } from '../src/booking/booking-public';

const H = { marketplaceConsent: true, remindersConsent: true };

describe('booking orchestration (KXM-BK-01..08)', () => {
  let c: TestCtx;
  let auth: { Authorization: string };
  let pid: string;
  const slot = futureSlot();
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    c.kiorly.slots = [slot, futureSlot(49), futureSlot(50), futureSlot(51)];
    pid = await seedProvider(c, {});
    auth = await c.as('sub_amira');
    await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy', nationalId: '29004020101234' }).expect(200);
  });
  const hold = (extra: object = {}) => c.http().post('/api/v1/bookings').set(auth).send({ providerId: pid, typeId: 'typ_1', ...slot, ...extra });
  const confirm = (id: string, body: object = H) => c.http().post(`/api/v1/bookings/${id}/confirm`).set(auth).send(body);

  it('state machine matches KX-03 §05 (edges + event table + out-of-order tolerance)', () => {
    expect(canTransition('HELD', 'CONFIRMED')).toBe(true);
    expect(canTransition('HELD', 'PENDING_CLINIC')).toBe(true);
    expect(canTransition('PENDING_CLINIC', 'EXPIRED')).toBe(true);
    expect(canTransition('CONFIRMED', 'NO_SHOW')).toBe(true);
    expect(canTransition('CHECKED_IN', 'COMPLETED')).toBe(true);
    expect(canTransition('COMPLETED', 'CANCELLED')).toBe(false);
    expect(canTransition('HELD', 'COMPLETED')).toBe(false);
    for (const t of ['COMPLETED', 'NO_SHOW', 'CANCELLED', 'EXPIRED'] as const) expect(EDGES[t]).toEqual([]);
    expect(nextStatus('HELD', 'APPOINTMENT_CONFIRMED')).toBe('CONFIRMED');
    expect(nextStatus('CONFIRMED', 'APPOINTMENT_CONFIRMED')).toBeNull();
    expect(nextStatus('CONFIRMED', 'CHECKED_IN')).toBe('CHECKED_IN');
    expect(nextStatus('CHECKED_IN', 'CHECK_IN_REVERTED')).toBe('CONFIRMED');
    expect(nextStatus('CONFIRMED', 'COMPLETED')).toBe('COMPLETED'); // missed CHECKED_IN
    expect(nextStatus('CHECKED_IN', 'CHECKED_IN')).toBeNull();
    expect(nextStatus('COMPLETED', 'CANCELLED_BY_CLINIC')).toBeNull();
    expect(nextStatus('PENDING_CLINIC', 'MARKETPLACE_BOOKING_CONFIRM_TIMEOUT')).toBe('EXPIRED');
    expect(nextStatus('CONFIRMED', 'MARKETPLACE_BOOKING_CONFIRM_TIMEOUT')).toBeNull();
    expect(nextStatus('CONFIRMED', 'RESCHEDULED')).toBe('CONFIRMED');
    expect(nextStatus('CONFIRMED', 'SLOTS_CHANGED')).toBeNull();
  });

  it('six parallel confirms of one hold are one Kiorly booking, all answer 200, and the booking is never expired behind the Clinic (EDGE round 2)', async () => {
    const h = await hold().expect(201);
    const rs = await Promise.all(Array.from({ length: 6 }, () => confirm(h.body.id)));
    expect(rs.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(c.kiorly.callsTo('POST', '/bookings')).toHaveLength(1); // the duplicates wait for the first call and find the booking already moved on
    expect((await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: h.body.id } })).status).toBe('CONFIRMED');
  });

  it('golden flow: hold (BK-02) → idempotent confirm with Idempotency-Key = booking id (BK-03) → CONFIRMED + Kiorly id stored', async () => {
    const h = await hold().expect(201);
    expect(h.body.status).toBe('HELD');
    expect(new Date(h.body.holdExpiresAt).getTime()).toBeGreaterThan(Date.now());
    const holdCall = c.kiorly.callsTo('POST', '/holds')[0];
    expect(holdCall.body.externalRef).toBeTruthy();
    const id = h.body.id;
    const r = await confirm(id).expect(200);
    expect(r.body.status).toBe('CONFIRMED');
    const bk = c.kiorly.callsTo('POST', '/bookings')[0];
    expect(bk.headers['idempotency-key']).toBe(id);
    expect(bk.body.holdExternalRef).toBe(holdCall.body.externalRef);
    expect(bk.body.patient.nationalId).toBe('29004020101234');
    expect(c.kiorly.bad).toBe(0);
    const row = await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id } });
    expect(row.kiorlyAppointmentId).toBe('apt_1');
    // double click / app retry → same result, no second Kiorly booking
    const again = await confirm(id).expect(200);
    expect(again.body.status).toBe('CONFIRMED');
    expect(c.kiorly.callsTo('POST', '/bookings')).toHaveLength(1);
    // patient link recorded (AC-07) and notifications + reminders scheduled (NT-01)
    expect((await c.prisma.kiorlyPatientLink.findMany({ where: { sub: 'sub_amira' } }))[0].status).toBe('LINKED');
    const msgs = await c.prisma.message.findMany({ where: { bookingId: id, channel: 'INAPP' } });
    expect(msgs.map((m) => (m.params as any).kind).sort()).toEqual(['BOOKING_CONFIRMED', 'REMINDER_24H', 'REMINDER_2H']);
    // timeline shows intent → held → confirmed
    const get = await c.http().get(`/api/v1/bookings/${id}`).set(auth).expect(200);
    expect(get.body.timeline.map((t: any) => t.status)).toEqual(['HELD', 'CONFIRMED']);
    const ics = await c.http().get(`/api/v1/bookings/${id}/calendar.ics`).set(auth).expect(200);
    expect(ics.text).toContain('BEGIN:VEVENT');
  });

  it('requires marketplace consent and guards ownership', async () => {
    const { body } = await hold().expect(201);
    await confirm(body.id, { marketplaceConsent: false }).expect(400);
    await c.http().post(`/api/v1/bookings/${body.id}/confirm`).set(await c.as('sub_hassan')).send(H).expect(404);
  });

  it('KXM-BK-04 hold 409 SLOT_TAKEN returns 3 alternatives from Kiorly', async () => {
    c.kiorly.holdMode = '409';
    const r = await hold().expect(409);
    expect(r.body.code).toBe('SLOT_TAKEN');
    expect(r.body.alternatives).toHaveLength(3);
    expect((await c.prisma.bookingIntent.findFirstOrThrow()).status).toBe('EXPIRED');
  });

  it('KXM-BK-04 book 409 SLOT_TAKEN → alternatives, intent EXPIRED', async () => {
    const { body } = await hold().expect(201);
    c.kiorly.bookingMode = '409';
    const r = await confirm(body.id).expect(409);
    expect(r.body.code).toBe('SLOT_TAKEN');
    expect(r.body.alternatives).toHaveLength(3);
    expect((await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: body.id } })).failureCode).toBe('SLOT_TAKEN');
  });

  it('KXM-BK-05 timeout where Kiorly DID create: GET by ref adopts it; never a second POST / new key', async () => {
    const { body } = await hold().expect(201);
    c.kiorly.bookingMode = 'timeout-created';
    const r = await confirm(body.id).expect(200);
    expect(r.body.status).toBe('CONFIRMED');
    expect(c.kiorly.callsTo('POST', '/bookings')).toHaveLength(1);
    expect(c.kiorly.callsTo('GET', `/bookings/${body.id}`)).toHaveLength(1);
    expect(new Set(c.kiorly.callsTo('POST', '/bookings').map((x) => x.headers['idempotency-key'])).size).toBe(1);
  });

  it('KXM-BK-05 timeout where Kiorly did NOT create: 503 pending; retry reuses the SAME key and succeeds', async () => {
    const { body } = await hold().expect(201);
    c.kiorly.bookingMode = 'timeout';
    const r = await confirm(body.id).expect(503);
    expect(r.body.code).toBe('CLINIC_SYSTEM_BUSY');
    expect(r.body.bookingId).toBe(body.id);
    expect((await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: body.id } })).callState).toBe('UNCERTAIN');
    c.kiorly.bookingMode = undefined;
    const ok = await confirm(body.id).expect(200);
    expect(ok.body.status).toBe('CONFIRMED');
    const keys = c.kiorly.callsTo('POST', '/bookings').map((x) => x.headers['idempotency-key']);
    expect(keys.every((k) => k === body.id)).toBe(true);
    expect(c.kiorly.bookings.size).toBe(1);
  });

  it('5xx from Kiorly: intent stays pending (HELD/UNCERTAIN), nightly reconciliation resolves it via GET', async () => {
    const { body } = await hold().expect(201);
    c.kiorly.bookingMode = '5xx';
    c.kiorly.getBookingMode = '5xx';
    await confirm(body.id).expect(503);
    c.kiorly.bookingMode = undefined; c.kiorly.getBookingMode = undefined;
    // Kiorly in fact created it meanwhile
    c.kiorly.bookings.set(body.id, c.kiorly.makeBooking(body.id, { clinicId: 'cl_1', clinicianId: 'dr_1', typeId: 'typ_1', startsAt: slot.startsAt, endsAt: slot.endsAt, patient: { phone: '+201000000001' } }));
    await c.prisma.bookingIntent.update({ where: { id: body.id }, data: { updatedAt: new Date(Date.now() - 3600_000) } });
    const rec = await c.get(BookingService).reconcileNightly();
    expect(rec.corrected).toBe(1);
    expect((await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: body.id } })).status).toBe('CONFIRMED');
  });

  it('circuit breaker per clinic: repeated failures pause new holds for that clinic (503), other clinics unaffected', async () => {
    c.kiorly.holdMode = '5xx';
    for (let i = 0; i < 5; i++) await hold().expect(503);
    c.kiorly.holdMode = undefined;
    const r = await hold().expect(503);
    expect(r.body.code).toBe('CLINIC_SYSTEM_BUSY');
    expect(c.kiorly.callsTo('POST', '/holds')).toHaveLength(5); // sixth never left the building
    const other = await seedProvider(c, { id: 'lst_2', clinicId: 'cl_2', clinicianId: 'dr_2' });
    await c.http().post('/api/v1/bookings').set(auth).send({ providerId: other, typeId: 'typ_1', ...slot }).expect(201);
  });

  it('KXM-BK-06 pending clinic confirmation: PENDING_CLINIC with due time; webhook confirm and confirm-timeout', async () => {
    c.kiorly.autoConfirm = false;
    const { body } = await hold().expect(201);
    const r = await confirm(body.id).expect(200);
    expect(r.body.status).toBe('PENDING_CLINIC');
    expect(r.body.confirmationDueAt).toBeTruthy();
    const w = await c.webhook('APPOINTMENT_CONFIRMED', { externalReference: body.id, appointmentId: 'apt_1' });
    expect(w.body.status).toBe('APPLIED');
    expect((await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: body.id } })).status).toBe('CONFIRMED');
    // second booking times out
    const b2 = await c.http().post('/api/v1/bookings').set(auth).send({ providerId: pid, typeId: 'typ_1', ...futureSlot(60) }).expect(201);
    await confirm(b2.body.id).expect(200);
    const t = await c.webhook('MARKETPLACE_BOOKING_CONFIRM_TIMEOUT', { externalReference: b2.body.id });
    expect(t.body.status).toBe('APPLIED');
    expect((await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: b2.body.id } })).status).toBe('EXPIRED');
  });

  it('BK-02 hold lapse → EXPIRED (job) and confirm after lapse returns HOLD_EXPIRED with alternatives', async () => {
    const { body } = await hold().expect(201);
    await c.prisma.bookingIntent.update({ where: { id: body.id }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });
    const r = await confirm(body.id).expect(422);
    expect(r.body.code).toBe('HOLD_EXPIRED');
    expect(r.body.alternatives.length).toBeGreaterThan(0);
    const b2 = await hold({ startsAt: futureSlot(49).startsAt, endsAt: futureSlot(49).endsAt }).expect(201);
    await c.prisma.bookingIntent.update({ where: { id: b2.body.id }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });
    expect(await c.get(BookingService).expireHolds()).toBe(1);
    expect((await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: b2.body.id } })).status).toBe('EXPIRED');
  });

  it('release hold by patient; unverified/paused listings never bookable', async () => {
    const { body } = await hold().expect(201);
    const r = await c.http().post(`/api/v1/bookings/${body.id}/release`).set(auth).expect(200);
    expect(r.body.status).toBe('EXPIRED');
    expect(c.kiorly.callsTo('DELETE', '/holds/')).toHaveLength(1);
    await c.prisma.provider.update({ where: { id: pid }, data: { status: 'PAUSED' } });
    await hold().expect(409);
  });

  it('KXM-BK-07 cancel + reschedule via Kiorly; policy errors surfaced (CANCELLATION_WINDOW_CLOSED)', async () => {
    const { body } = await hold().expect(201);
    await confirm(body.id).expect(200);
    const ns = futureSlot(72);
    const rs = await c.http().post(`/api/v1/bookings/${body.id}/reschedule`).set(auth).send(ns).expect(200);
    expect(new Date(rs.body.startsAt).toISOString()).toBe(ns.startsAt);
    expect(await c.prisma.message.count({ where: { bookingId: body.id, status: 'CANCELLED' } })).toBeGreaterThan(0); // old reminders cancelled
    c.kiorly.cancelMode = '409';
    expect((await c.http().post(`/api/v1/bookings/${body.id}/reschedule`).set(auth).send(futureSlot(80)).expect(409)).body.code).toBe('SLOT_TAKEN');
    c.kiorly.cancelMode = '422-window';
    const w = await c.http().post(`/api/v1/bookings/${body.id}/cancel`).set(auth).send({ reason: 'x' }).expect(422);
    expect(w.body.code).toBe('CANCELLATION_WINDOW_CLOSED');
    c.kiorly.cancelMode = undefined;
    const ok = await c.http().post(`/api/v1/bookings/${body.id}/cancel`).set(auth).send({ reason: 'plans changed' }).expect(200);
    expect(ok.body.status).toBe('CANCELLED');
    expect(ok.body.cancelledBy).toBe('PATIENT');
    await c.http().post(`/api/v1/bookings/${body.id}/cancel`).set(auth).send({}).expect(422); // already cancelled
  });

  it('dependants: book on behalf of a child (guardian rights) and not for someone else\'s', async () => {
    const dob = new Date(Date.now() - 4 * 365 * 86400_000).toISOString().slice(0, 10);
    const d = await c.http().post('/api/v1/me/dependants').set(auth).send({ nameEn: 'Omar Samy', dateOfBirth: dob, relationship: 'CHILD' }).expect(201);
    const { body } = await hold({ dependantId: d.body.id }).expect(201);
    await confirm(body.id).expect(200);
    expect(c.kiorly.callsTo('POST', '/bookings')[0].body.patient.firstNameEn).toBe('Omar');
    expect(c.kiorly.callsTo('POST', '/bookings')[0].body.patient.nationalId).toBeUndefined();
    const other = await c.as('sub_hassan');
    await c.http().post('/api/v1/bookings').set(other).send({ providerId: pid, typeId: 'typ_1', ...slot, dependantId: d.body.id }).expect(403);
  });

  it('identity conflict from Kiorly is parked for review, never auto-merged', async () => {
    const { body } = await hold().expect(201);
    c.kiorly.bookingMode = '409-identity';
    const r = await confirm(body.id).expect(409);
    expect(r.body.code).toBe('PATIENT_IDENTITY_CONFLICT');
    const links = await c.prisma.kiorlyPatientLink.findMany({ where: { sub: 'sub_amira' } });
    expect(links).toHaveLength(1);
    expect(links[0].status).toBe('CONFLICT_REVIEW');
  });

  it('nightly reconciliation: GET by ref for non-terminal intents idle > 24 h; missing in Kiorly is flagged', async () => {
    const { body } = await hold().expect(201);
    await confirm(body.id).expect(200);
    c.kiorly.bookings.get(body.id).status = 'COMPLETED'; // missed webhook
    const old = new Date(Date.now() - 25 * 3600_000);
    await c.prisma.bookingIntent.update({ where: { id: body.id }, data: { updatedAt: old } });
    const r = await c.get(BookingService).reconcileNightly();
    expect(r.checked).toBe(1);
    expect(r.corrected).toBe(1);
    expect((await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: body.id } })).status).toBe('COMPLETED');
    expect((await c.prisma.reconciliationRun.findFirstOrThrow({ where: { kind: 'BOOKING_NIGHTLY' } })).stats).toMatchObject({ corrected: 1 });
  });
});

/**
 * AH-C2 F2 (W540): the founder-decision-A guard (a booking never crosses markets) used to be SKIPPED when the patient had no local profile, and the profile the auth layer then creates defaults to market EG.
 * On the Provider's own database that is the normal state, so the guard now fails closed: the market comes from the owner (signed port input) or the local profile; unknown = refused.
 */
describe('patient market guard fails closed (F2)', () => {
  let c: TestCtx; let sa: string; let eg: string;
  const slot = futureSlot();
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); delete process.env.PROVIDER_PATIENT_MARKET_STRICT; });
  beforeEach(async () => {
    delete process.env.PROVIDER_PATIENT_MARKET_STRICT;
    await c.reset();
    c.kiorly.slots = [slot];
    const def = await c.prisma.flagDefinition.findUniqueOrThrow({ where: { key: 'market.eg.live' } });
    const { key: _k, ...rest } = def as any;
    await c.prisma.flagDefinition.create({ data: { ...rest, key: 'market.sa.live' } });
    await c.prisma.flagGateEvidence.create({ data: { flagKey: 'market.sa.live', gateId: 'DEV-TEST-FIXTURE-NOT-A-REAL-GATE', approver: 'test fixture', approvedOn: new Date(), documentUrl: 'https://dev.invalid/test-fixture', recordedBy: 'TEST_FIXTURE' } });
    (c.get(CatalogService) as any).markets.flags?.invalidate?.();
    eg = await seedProvider(c, {});
    sa = await seedProvider(c, { id: 'lst_sa_f2', clinicianId: 'dr_sa_f2', market: 'SA', nameEn: 'Dr Saudi F2' });
  });
  const hold = async (sub: string, providerId: string) => c.http().post('/api/v1/bookings').set(await c.as(sub)).send({ providerId, typeId: 'typ_1', ...slot });

  it('no local profile and no owner market: refused (403 CROSS_MARKET_BOOKING, reason PATIENT_MARKET_UNKNOWN), no hold is asked from the Clinic', async () => {
    const r = await hold('sub_f2_noprofile', eg);
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('CROSS_MARKET_BOOKING');
    expect(JSON.stringify(r.body)).toContain('PATIENT_MARKET_UNKNOWN');
    expect(c.kiorly.callsTo('POST', '/holds')).toHaveLength(0);
    expect(await c.prisma.bookingIntent.count()).toBe(0);
  });

  it('a local profile still decides (same market books, another market is refused), as before', async () => {
    await c.prisma.patientProfile.create({ data: { sub: 'sub_f2_eg', phone: '+201000000011', market: 'EG' } });
    expect((await hold('sub_f2_eg', eg)).status).toBe(201);
    const x = await hold('sub_f2_eg', sa);
    expect(x.status).toBe(403);
    expect(x.body.code).toBe('CROSS_MARKET_BOOKING');
    expect(JSON.stringify(x.body)).not.toContain('PATIENT_MARKET_UNKNOWN');
  });

  it('the owner-supplied market (signed port input) books a patient who has no local profile, and wins over a lazily created default-EG profile', async () => {
    const svc = c.get(BookingService);
    const ok = await svc.createIntent('sub_f2_owner_sa', { providerId: sa, typeId: 'typ_1', ...slot }, {}, { patientMarket: 'SA' });
    expect(ok.status).toBe('HELD');
    await c.prisma.patientProfile.create({ data: { sub: 'sub_f2_lazy', phone: '+201000000012' } }); // market defaults to EG, exactly what the auth layer creates
    await expect(svc.createIntent('sub_f2_lazy', { providerId: eg, typeId: 'typ_1', ...slot }, {}, { patientMarket: 'SA' })).rejects.toMatchObject({ response: { code: 'CROSS_MARKET_BOOKING' } });
  });

  it('an unusable owner market value is unknown, not trusted (fail closed)', async () => {
    const svc = c.get(BookingService);
    for (const bad of ['', 'sa ', 'SAU', "x'; --"]) await expect(svc.createIntent('sub_f2_bad', { providerId: sa, typeId: 'typ_1', ...slot }, {}, { patientMarket: bad })).rejects.toMatchObject({ response: { code: 'CROSS_MARKET_BOOKING' } });
  });

  it('the HTTP body can never supply the market (only the signed port can)', async () => {
    const r = await c.http().post('/api/v1/bookings').set(await c.as('sub_f2_body')).send({ providerId: sa, typeId: 'typ_1', ...slot, patientMarket: 'SA' });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('CROSS_MARKET_BOOKING');
  });

  describe('W573: the identity owner states the market of a first-time patient (signed read patient-identity.resolveSubject)', () => {
    const registry = () => c.get(PortRegistry);
    let original: ReturnType<PortRegistry['get']>; let calls: string[];
    const owner = (answer: (sub: string) => unknown) => registry().register('patient-identity', 'resolveSubject', async (i: { sub: string }) => { calls.push(i.sub); return answer(i.sub) as never; });
    beforeEach(() => { original = registry().get('patient-identity', 'resolveSubject'); calls = []; });
    afterEach(() => { registry().register('patient-identity', 'resolveSubject', original); delete process.env.PROVIDER_PATIENT_MARKET_OWNER_READ; });

    it('new patient (no provider row), owner says EG: books on the HTTP route in the same market; no provider-side profile row is written', async () => {
      owner((sub) => ({ exists: true, sub, market: 'EG' }));
      const r = await hold('sub_w573_new', eg);
      expect(r.status).toBe(201);
      expect(calls).toEqual(['sub_w573_new']);
      expect(await c.prisma.patientProfile.count({ where: { sub: 'sub_w573_new' } })).toBe(0);
    });

    it('wrong-market negative: the owner says SA, the provider is EG: refused 403 CROSS_MARKET_BOOKING with both markets, no hold, and the guard is not weakened for the matching market', async () => {
      owner((sub) => ({ exists: true, sub, market: 'SA' }));
      const bad = await hold('sub_w573_sa', eg);
      expect(bad.status).toBe(403);
      expect(bad.body.code).toBe('CROSS_MARKET_BOOKING');
      expect(JSON.stringify(bad.body)).not.toContain('PATIENT_MARKET_UNKNOWN');
      expect(c.kiorly.callsTo('POST', '/holds')).toHaveLength(0);
      expect((await hold('sub_w573_sa', sa)).status).toBe(201);
    });

    it('existing patient: a local profile decides and the owner is never asked; an owner value from the signed port input wins and is not re-asked', async () => {
      owner((sub) => ({ exists: true, sub, market: 'SA' }));
      await c.prisma.patientProfile.create({ data: { sub: 'sub_w573_old', phone: '+201000000031', market: 'EG' } });
      expect((await hold('sub_w573_old', eg)).status).toBe(201);
      expect((await c.get(BookingService).createIntent('sub_w573_port', { providerId: sa, typeId: 'typ_1', ...slot }, {}, { patientMarket: 'SA' })).status).toBe('HELD');
      await expect(c.get(BookingService).createIntent('sub_w573_badport', { providerId: sa, typeId: 'typ_1', ...slot }, {}, { patientMarket: 'sa' })).rejects.toMatchObject({ response: { code: 'CROSS_MARKET_BOOKING' } });
      expect(calls).toEqual([]);
    });

    it('owner does not know the patient, or states nothing (older owner), or an unusable value: still refused PATIENT_MARKET_UNKNOWN (fail closed)', async () => {
      for (const a of [{ exists: false }, { exists: true, sub: 'sub_w573_x' }, { exists: true, sub: 'sub_w573_x', market: 'egypt' }]) {
        owner(() => a);
        const r = await hold('sub_w573_x', eg);
        expect(r.status).toBe(403);
        expect(JSON.stringify(r.body)).toContain('PATIENT_MARKET_UNKNOWN');
      }
      expect(await c.prisma.bookingIntent.count()).toBe(0);
    });

    it('owner unreachable: typed retryable 503 (not a misleading 403), nothing created; the retry after recovery books (idempotent: same answer, one booking)', async () => {
      let up = false;
      registry().register('patient-identity', 'resolveSubject', async (i: { sub: string }) => { if (!up) throw new PortUnavailableError('PORT_NETWORK'); return { exists: true, sub: i.sub, market: 'EG' } as never; });
      const down = await hold('sub_w573_retry', eg);
      expect(down.status).toBe(503);
      expect(await c.prisma.bookingIntent.count()).toBe(0);
      up = true;
      expect((await hold('sub_w573_retry', eg)).status).toBe(201);
      expect(await c.prisma.bookingIntent.count({ where: { sub: 'sub_w573_retry' } })).toBe(1);
    });

    it('rollback switches: PROVIDER_PATIENT_MARKET_OWNER_READ=false restores the F2 refusal without the lookup; the HTTP body still cannot supply the market', async () => {
      owner((sub) => ({ exists: true, sub, market: 'EG' }));
      process.env.PROVIDER_PATIENT_MARKET_OWNER_READ = 'false';
      expect((await hold('sub_w573_off', eg)).status).toBe(403);
      delete process.env.PROVIDER_PATIENT_MARKET_OWNER_READ;
      const body = await c.http().post('/api/v1/bookings').set(await c.as('sub_w573_body')).send({ providerId: sa, typeId: 'typ_1', ...slot, patientMarket: 'SA' });
      expect(body.status).toBe(403); // the owner (EG) decides, never the body
      expect(calls).toEqual(['sub_w573_body']);
    });
  });

  it('rollback switch PROVIDER_PATIENT_MARKET_STRICT=false restores the previous behaviour (guard skipped without a profile)', async () => {
    process.env.PROVIDER_PATIENT_MARKET_STRICT = 'false';
    expect((await hold('sub_f2_legacy', eg)).status).toBe(201);
  });
});
