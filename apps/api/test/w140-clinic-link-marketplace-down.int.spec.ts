import { PortError } from '@kiorly/platform/service-ports/service-ports-public';
import { createCtx, futureSlot, seedProvider, TestCtx } from './harness';
import { BookingService } from '../src/booking/booking-public';

/**
 * AH-C2.b G3 (W140): a direct-site (CLINIC_LINK) booking must work with the Marketplace down. The code fix (D01, commit 77dfd34) skips the Marketplace
 * `availability` handle and the passport launch gate for CLINIC_LINK; this suite is the proof the audit asked for: every Marketplace handle refuses with 503, the
 * strictest settings (launch gate switch on, handles remote) are on, and a CLINIC_LINK hold and confirm still succeed, while the MARKETPLACE channel stays 503 (fail closed).
 */
describe('CLINIC_LINK booking with the Marketplace down (AH-C2.b G3)', () => {
  let c: TestCtx; let auth: { Authorization: string }; let pid: string; let svc: any;
  const slot = futureSlot();
  const KEYS = ['PROVIDER_SITES_ENABLED', 'PASSPORT_LAUNCH_READINESS_ENABLED', 'SEPARATION_PORT_SERVICE_HANDLE_MARKETPLACE_REMOTE'];
  const saved: Record<string, string | undefined> = {};
  let origAvail: unknown; let origGate: unknown; let calls: string[];
  beforeAll(async () => { for (const k of KEYS) saved[k] = process.env[k]; c = await createCtx(); svc = c.get(BookingService); origAvail = svc.availability; origGate = svc.launchGate; });
  afterAll(async () => { svc.availability = origAvail; svc.launchGate = origGate; for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } await c.close(); });
  beforeEach(async () => {
    await c.reset();
    process.env.PROVIDER_SITES_ENABLED = 'true'; process.env.PASSPORT_LAUNCH_READINESS_ENABLED = 'true'; process.env.SEPARATION_PORT_SERVICE_HANDLE_MARKETPLACE_REMOTE = 'true';
    calls = []; const down = (name: string) => async () => { calls.push(name); throw new PortError(503, 'PORT_NETWORK'); };
    svc.availability = { assertBookingOpen: down('availability.assertBookingOpen'), publicDecision: down('availability.publicDecision') };
    svc.launchGate = { assertAllowed: down('passportLaunch.assertAllowed') };
    c.kiorly.slots = [slot, futureSlot(49)]; pid = await seedProvider(c, {});
    auth = await c.as('sub_amira');
    await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy', nationalId: '29004020101234' }).expect(200);
  });
  const hold = (channel?: string) => c.http().post('/api/v1/bookings').set(auth).send({ providerId: pid, typeId: 'typ_1', ...slot, ...(channel ? { channel } : {}) });

  it('CLINIC_LINK: hold 201 and confirm 200 with every Marketplace handle refusing; no handle was asked', async () => {
    const held = await hold('CLINIC_LINK').expect(201);
    expect(held.body).toMatchObject({ status: 'HELD', channel: 'CLINIC_LINK' });
    const done = await c.http().post(`/api/v1/bookings/${held.body.id}/confirm`).set(auth).send({ marketplaceConsent: true, remindersConsent: true }).expect(200);
    expect(done.body.status).toBe('CONFIRMED');
    expect(calls).toEqual([]);
  });
  it('negative control: the MARKETPLACE channel stays fail closed (503, no booking row) under the same outage', async () => {
    const r = await hold(); expect(r.status).toBe(503);
    expect(await c.prisma.bookingIntent.count()).toBe(0);
    expect(calls.length).toBeGreaterThan(0);
  });
  it('negative control: CLINIC_LINK still answers to the provider-sites switch (off: 403 FEATURE_DISABLED, no row)', async () => {
    process.env.PROVIDER_SITES_ENABLED = 'false';
    const r = await hold('CLINIC_LINK'); expect(r.status).toBe(403); expect(r.body.code).toBe('FEATURE_DISABLED');
    expect(await c.prisma.bookingIntent.count()).toBe(0);
  });
});
