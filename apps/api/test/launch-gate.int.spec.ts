import { forbidden } from '@kiorly/platform/common/errors';
import { PortError } from '@kiorly/platform/service-ports/service-ports-public';
import { createCtx, futureSlot, seedProvider, TestCtx } from './harness';
import { BookingService } from '../src/booking/booking-public';

/**
 * SAFETY (passport-scale launch gate): the gate state belongs to the marketplace and reaches this service through the passportLaunch handle. PAUSED must refuse a marketplace booking (403 LAUNCH_GATE_CLOSED),
 * an unreachable marketplace must refuse too (503, never open), and a provider process that missed its own PASSPORT_LAUNCH_READINESS_ENABLED switch must still ask the marketplace when the handles are remote.
 */
describe('launch gate on POST /bookings (fail closed)', () => {
  let c: TestCtx; let auth: { Authorization: string }; let pid: string; let svc: any;
  const slot = futureSlot(); const saved: Record<string, string | undefined> = {};
  const KEYS = ['PASSPORT_LAUNCH_READINESS_ENABLED', 'SEPARATION_PORT_SERVICE_HANDLE_MARKETPLACE_REMOTE'];
  let original: unknown;
  beforeAll(async () => { c = await createCtx(); svc = c.get(BookingService); original = svc.launchGate; for (const k of KEYS) saved[k] = process.env[k]; });
  afterAll(async () => { svc.launchGate = original; for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } await c.close(); });
  beforeEach(async () => {
    await c.reset(); for (const k of KEYS) delete process.env[k]; svc.launchGate = original;
    c.kiorly.slots = [slot, futureSlot(49)]; pid = await seedProvider(c, {});
    auth = await c.as('sub_amira');
    await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy', nationalId: '29004020101234' }).expect(200);
  });
  const hold = () => c.http().post('/api/v1/bookings').set(auth).send({ providerId: pid, typeId: 'typ_1', ...slot });
  const rows = () => c.prisma.bookingIntent.count();
  const gate = (impl: () => Promise<unknown>) => { const calls: unknown[] = []; svc.launchGate = { assertAllowed: async (...a: unknown[]) => { calls.push(a); return impl(); } }; return calls; };
  const closed = () => { throw forbidden('LAUNCH_GATE_CLOSED', 'This market is not open for this yet', { state: 'PAUSED', action: 'NEW_MARKETPLACE_BOOKING' }); };

  it('PAUSED (switch on): 403 LAUNCH_GATE_CLOSED and no booking row', async () => {
    process.env.PASSPORT_LAUNCH_READINESS_ENABLED = 'true'; const calls = gate(async () => closed());
    const r = await hold().expect(403); expect(r.body.code).toBe('LAUNCH_GATE_CLOSED');
    expect(calls).toHaveLength(1); expect(await rows()).toBe(0);
  });
  it('switch on and the marketplace unreachable (the degraded stand-in): 503, never open, no booking row', async () => {
    process.env.PASSPORT_LAUNCH_READINESS_ENABLED = 'true'; // the real stand-in of the bridge answers
    const r = await hold(); expect(r.status).toBe(503); expect(r.body.code).toBe('MARKETPLACE_HANDLE_UNAVAILABLE'); expect(await rows()).toBe(0);
  });
  it('switch off and handles local: the gate is not asked (unchanged behaviour)', async () => {
    const calls = gate(async () => closed()); await hold().expect(201); expect(calls).toHaveLength(0);
  });
  it('switch OFF in this process but the marketplace handles are remote: the marketplace is still asked, PAUSED refuses, unreachable refuses, open books', async () => {
    process.env.SEPARATION_PORT_SERVICE_HANDLE_MARKETPLACE_REMOTE = 'true';
    let calls = gate(async () => closed()); expect((await hold().expect(403)).body.code).toBe('LAUNCH_GATE_CLOSED'); expect(calls).toHaveLength(1);
    calls = gate(async () => { throw new PortError(503, 'PORT_NETWORK'); }); const down = await hold(); expect(down.status).toBe(503); expect(await rows()).toBe(0);
    calls = gate(async () => ({ allowed: true })); await hold().expect(201); expect(calls).toHaveLength(1);
  });
  it('a Clinic-link booking is not a marketplace booking and skips the gate (unchanged)', async () => {
    process.env.PASSPORT_LAUNCH_READINESS_ENABLED = 'true'; const calls = gate(async () => closed());
    const r = await c.http().post('/api/v1/bookings').set(auth).send({ providerId: pid, typeId: 'typ_1', channel: 'CLINIC_LINK', ...slot });
    expect(calls).toHaveLength(0); expect([201, 403, 400]).toContain(r.status);
  });
});
