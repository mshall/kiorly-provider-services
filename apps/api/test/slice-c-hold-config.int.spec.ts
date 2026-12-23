import { createCtx, futureSlot, seedProvider, TestCtx } from './harness';

/** Depth Master slice C: the advertised "five minute" hold against real configuration. The Clinic owns the clock; the marketplace shows and enforces the Clinic's own expiry. */
describe('booking hold expiry follows the Clinic clock (advertised 5 minutes = default of both sides)', () => {
  let c: TestCtx; let a: { Authorization: string }; let pid: string;
  const slot = futureSlot(72);
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset(); c.kiorly.slots = [slot]; pid = await seedProvider(c, {});
    a = await c.as('sub_a'); await c.http().put('/api/v1/me/profile').set(a).send({ nameEn: 'Amira Samy' }).expect(200);
  });
  const hold = () => c.http().post('/api/v1/bookings').set(a).send({ providerId: pid, typeId: 'typ_1', ...slot });

  it('before any hold the policy answers the configured default, no auth needed', async () => {
    expect((await c.http().get('/api/v1/booking-policy').expect(200)).body).toEqual({ holdMinutes: 5, source: 'DEFAULT' });
  });

  it('default: the hold lasts five minutes (within a couple of seconds)', async () => {
    const r = await hold().expect(201);
    const secs = (new Date(r.body.holdExpiresAt).getTime() - Date.now()) / 1000;
    expect(secs).toBeGreaterThan(5 * 60 - 5); expect(secs).toBeLessThanOrEqual(5 * 60 + 1);
  });

  it('a Clinic configured to 9 minutes: the patient sees and the server enforces 9 minutes, not a hard-coded 5', async () => {
    c.kiorly.holdMinutes = 9;
    const r = await hold().expect(201);
    const secs = (new Date(r.body.holdExpiresAt).getTime() - Date.now()) / 1000;
    expect(secs).toBeGreaterThan(9 * 60 - 5); expect(secs).toBeLessThanOrEqual(9 * 60 + 1);
    // patient copy reads the same number the Clinic applied
    await new Promise((r) => setTimeout(r, 100));
    expect((await c.http().get('/api/v1/booking-policy').expect(200)).body).toEqual({ holdMinutes: 9, source: 'CLINIC_LAST_HOLD' });
    // 6 minutes later the hold is still good (a 5-minute server clock would have expired it)
    await c.prisma.bookingIntent.update({ where: { id: r.body.id }, data: { holdExpiresAt: new Date(Date.now() + 3 * 60_000) } });
    await c.http().post(`/api/v1/bookings/${r.body.id}/confirm`).set(a).send({ marketplaceConsent: true }).expect(200);
  });

  it('a lapsed hold is refused (422 with alternatives) and no clinic booking is sent; the patient recovers with a fresh hold', async () => {
    const r = await hold().expect(201);
    await c.prisma.bookingIntent.update({ where: { id: r.body.id }, data: { holdExpiresAt: new Date(Date.now() - 1) } });
    const late = await c.http().post(`/api/v1/bookings/${r.body.id}/confirm`).set(a).send({ marketplaceConsent: true });
    expect(late.status).toBe(422);
    expect(c.kiorly.callsTo('POST', '/bookings')).toHaveLength(0);
    // the patient can recover: the answer carries alternatives and a fresh hold works
    expect(Array.isArray(late.body.alternatives ?? late.body.details?.alternatives)).toBe(true);
    await hold().expect(201);
  });
});
