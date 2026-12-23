import { createCtx, futureSlot, seedProvider, TestCtx } from './harness';

/** Depth Master slice C (06.2): the patient's own wait estimate, passed through from the Clinic that owns the queue. */
describe('patient queue estimate pass-through', () => {
  let c: TestCtx; let a: { Authorization: string }; let b: { Authorization: string }; let pid: string; let id: string;
  const slot = futureSlot(72);
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset(); c.kiorly.slots = [slot]; pid = await seedProvider(c, {});
    a = await c.as('sub_a'); b = await c.as('sub_b');
    await c.http().put('/api/v1/me/profile').set(a).send({ nameEn: 'Amira Samy' }).expect(200);
    const r = await c.http().post('/api/v1/bookings').set(a).send({ providerId: pid, typeId: 'typ_1', ...slot }).expect(201);
    id = r.body.id;
    await c.http().post(`/api/v1/bookings/${id}/confirm`).set(a).send({ marketplaceConsent: true }).expect(200);
  });
  const near = () => c.prisma.bookingIntent.update({ where: { id }, data: { startsAt: new Date(Date.now() + 30 * 60_000), endsAt: new Date(Date.now() + 60 * 60_000) } });

  it('a visit days away is not asked about at all', async () => {
    const r = await c.http().get(`/api/v1/bookings/${id}/queue-estimate`).set(a).expect(200);
    expect(r.body).toEqual({ available: false, reason: 'NOT_TODAY' });
    expect(c.kiorly.callsTo('GET', `/bookings/${id}/queue-estimate`)).toHaveLength(0);
  });

  it('on the day: the Clinic answer passes through unchanged (range, count, Cairo time), flag-off answer too', async () => {
    await near();
    expect((await c.http().get(`/api/v1/bookings/${id}/queue-estimate`).set(a).expect(200)).body).toEqual({ available: false, reason: 'FEATURE_DISABLED' });
    c.kiorly.queueEstimate = { available: true, aheadCount: 2, rangeMinutes: { low: 15, high: 30 }, confidence: 'ENOUGH', uncertain: false, reason: null, contactClinic: false, computedAt: '2026-12-12T10:00:00.000Z', computedAtCairo: '12:00', timezone: 'Africa/Cairo' };
    const r = await c.http().get(`/api/v1/bookings/${id}/queue-estimate`).set(a).expect(200);
    expect(r.body).toMatchObject({ available: true, aheadCount: 2, rangeMinutes: { low: 15, high: 30 }, computedAtCairo: '12:00' });
  });

  it('a Clinic outage is an honest answer, not an error page', async () => {
    await near(); c.kiorly.queueEstimateMode = '5xx';
    expect((await c.http().get(`/api/v1/bookings/${id}/queue-estimate`).set(a).expect(200)).body).toEqual({ available: false, reason: 'CLINIC_UNAVAILABLE' });
  });

  it("another patient cannot read someone else's estimate", async () => {
    await near();
    await c.http().get(`/api/v1/bookings/${id}/queue-estimate`).set(b).expect(404);
  });
});
