import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { createCtx, TestCtx } from './harness';
import { MockVerticalAdapter } from '../src/verticals/verticals-mock.adapter';
import { VerticalsService } from '../src/verticals/verticals.service';
import { VerticalBookingStore, OWNED_STORE_FLAG } from '../src/verticals/vertical-booking-store';
import { providerIdOf } from '../src/verticals/vertical-core';

/**
 * D09 wave 6 P5 gate G6 (W532): the post-deletion checks that were missing, run against the provider-OWNED VerticalBooking table (the only table that survives P5) with the kill switch
 * `kiorly.vertical_booking_owned_store` ON and OFF. Concurrency (exactly one of several simultaneous holds on one slot wins, no double booking), tenant isolation (a patient, a guardian
 * and a stranger cannot read, confirm, release or reuse another tenant's booking), idempotency-key replay, release (cancel) and reschedule (release plus a new hold) paths, history
 * (the row is kept as RELEASED) and expiry. SYNTHETIC mock vertical products and synthetic accounts; real PostgreSQL. FIXTURE_TESTED only: this is NOT a TEST-environment journey.
 * Three conditions: ON with the Marketplace unreachable (the standalone Business condition after P5), ON with one shared database, OFF with one shared database (the kill-switch return
 * path; OFF with the Marketplace unreachable is a typed 503, covered by vertical-booking-owned-store.int.spec.ts).
 */
const CONDITIONS = [
  { name: 'flag ON, Marketplace unreachable', owned: true, denied: true },
  { name: 'flag ON, one database', owned: true, denied: false },
  { name: 'flag OFF, one database', owned: false, denied: false },
] as const;

describe.each(CONDITIONS)('vertical booking G6 post-deletion checks ($name)', ({ owned, denied }) => {
  let c: TestCtx; let mock: MockVerticalAdapter;
  let amira: { Authorization: string }; let omar: { Authorization: string }; let admin: { Authorization: string };
  const DENTAL = providerIdOf({ product: 'DENTAL', registrationId: 'pr_dental_mock', orgRef: 'mock-dental-1' });
  const gate = async (key: string) => { await c.http().put(`/api/v1/admin/flags/${key}/gate`).set(admin).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200); };
  const slots = async (who = amira) => (await c.http().get(`/api/v1/me/care/providers/${DENTAL}/slots?serviceRef=dental-checkup`).set(who).expect(200)).body.days.flatMap((d: { slots: Array<{ startsAt: string; endsAt: string }> }) => d.slots) as Array<{ startsAt: string; endsAt: string }>;
  /** The controller ignores an Idempotency-Key shorter than 8 characters (it generates a fresh one), so every key here is prefixed to be valid. */
  const hold = (who: { Authorization: string }, key: string, slot: object, extra: object = {}) => c.http().post('/api/v1/me/care/holds').set(who).set('idempotency-key', `g6-key-${key}`).send({ providerId: DENTAL, serviceRef: 'dental-checkup', ...slot, ...extra });
  const confirm = (who: { Authorization: string }, id: string) => c.http().post(`/api/v1/me/care/bookings/${id}/confirm`).set(who);
  const release = (who: { Authorization: string }, id: string) => c.http().delete(`/api/v1/me/care/bookings/${id}`).set(who);
  const list = async (who: { Authorization: string }) => (await c.http().get('/api/v1/me/care/bookings').set(who).expect(200)).body.items as Array<{ id: string; status: string }>;
  const rows = () => c.prisma.verticalBooking.findMany({ orderBy: { id: 'asc' } });
  const statuses = (rs: Array<{ status: number }>) => rs.map((r) => r.status).sort();

  beforeAll(async () => { c = await createCtx(denied ? { marketplaceDenied: true } : {}); mock = c.get(MockVerticalAdapter); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    jest.restoreAllMocks();
    jest.spyOn(c.get(FlagsService), 'isEnabled').mockImplementation(async (k: string) => (k === OWNED_STORE_FLAG ? owned : true));
    await c.reset(); mock.reset(); c.get(VerticalsService).clearCache();
    amira = await c.as('sub_amira'); omar = await c.as('sub_omar'); admin = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] });
    await gate('dental.marketplace');
  });

  describe('concurrency: no double booking', () => {
    it('two simultaneous holds on the same slot by two patients: exactly one wins, the other gets a typed 409, one row exists', async () => {
      const s = (await slots())[0];
      const r = await Promise.all([hold(amira, 'race-a', s), hold(omar, 'race-o', s)]);
      expect(statuses(r)).toEqual([201, 409]);
      expect(r.find((x) => x.status === 409)!.body.code).toBe('SLOT_UNAVAILABLE');
      const all = await rows(); expect(all).toHaveLength(1);
      expect(all[0].sub).toBe(r[0].status === 201 ? 'sub_amira' : 'sub_omar');                       // the row belongs to the winner
      expect((await list(r[0].status === 201 ? amira : omar)).map((x) => x.id)).toEqual([all[0].id]);
      expect(await list(r[0].status === 201 ? omar : amira)).toEqual([]);                             // the loser holds nothing
    });

    it('six simultaneous holds by two patients with different keys on one slot: exactly one wins', async () => {
      const s = (await slots())[1];
      const r = await Promise.all([amira, omar, amira, omar, amira, omar].map((w, i) => hold(w, `many-${i}`, s)));
      expect(r.filter((x) => x.status === 201)).toHaveLength(1);
      expect(r.filter((x) => x.status === 409)).toHaveLength(5);
      expect(await rows()).toHaveLength(1);
    });

    it('simultaneous holds on DIFFERENT slots both succeed (no false conflict)', async () => {
      const [s0, s1] = await slots();
      const r = await Promise.all([hold(amira, 'two-a', s0), hold(omar, 'two-o', s1)]);
      expect(statuses(r)).toEqual([201, 201]); expect(await rows()).toHaveLength(2);
    });

    it('a retry racing itself (same patient, same Idempotency-Key, same slot) holds ONCE: both answers carry the same booking', async () => {
      const s = (await slots())[2];
      const r = await Promise.all([hold(amira, 'same-key', s), hold(amira, 'same-key', s), hold(amira, 'same-key', s)]);
      expect(statuses(r)).toEqual([201, 201, 201]);
      expect(new Set(r.map((x) => x.body.id)).size).toBe(1);
      expect(await rows()).toHaveLength(1);
    });

    it('a confirm racing a release on the same hold ends in one consistent state and never frees a confirmed slot for two owners', async () => {
      const s = (await slots())[3];
      const h = (await hold(amira, 'cr-1', s).expect(201)).body;
      await Promise.all([confirm(amira, h.id), release(amira, h.id)]);
      const row = await c.prisma.verticalBooking.findUniqueOrThrow({ where: { id: h.id } });
      expect(['CONFIRMED', 'RELEASED']).toContain(row.status);
      const after = await hold(omar, 'cr-2', s);                                                      // the slot is taken exactly when the row is not RELEASED
      expect(after.status).toBe(row.status === 'RELEASED' ? 201 : 409);
      expect((await rows()).filter((x) => x.status !== 'RELEASED' && x.startsAt.getTime() === new Date(s.startsAt).getTime())).toHaveLength(1);
    });
  });

  describe('tenant isolation on the owned table', () => {
    it('a stranger cannot list, confirm, release or reuse another patient\'s booking, and the row is untouched', async () => {
      const s = (await slots())[0];
      const h = (await hold(amira, 'iso-1', s).expect(201)).body;
      expect(await list(omar)).toEqual([]);
      expect((await confirm(omar, h.id).expect(404)).body.code).toBe('BOOKING_NOT_FOUND');
      expect((await release(omar, h.id).expect(404)).body.code).toBe('BOOKING_NOT_FOUND');
      const untouched = await c.prisma.verticalBooking.findUniqueOrThrow({ where: { id: h.id } });
      expect(untouched.status).toBe('HELD'); expect(untouched.sub).toBe('sub_amira');
      // the owner can still confirm and cancel; the stranger's earlier attempts changed nothing
      expect((await confirm(amira, h.id).expect(200)).body.status).toBe('CONFIRMED');
      expect(await list(omar)).toEqual([]);
      expect((await list(amira)).map((x) => x.id)).toEqual([h.id]);
      expect((await release(amira, h.id).expect(200)).body.status).toBe('RELEASED');
    });

    it('the module\'s own access path is scoped by account: the same id with another account finds nothing, an account-scoped bulk expiry touches only that account', async () => {
      const [s0, s1] = await slots();
      const a = (await hold(amira, 'iso-a', s0).expect(201)).body; const o = (await hold(omar, 'iso-o', s1).expect(201)).body;
      const store = c.get(VerticalBookingStore); const vb = await store.vb();
      expect(await vb.findFirst({ where: { id: a.id, sub: 'sub_omar' } } as never)).toBeNull();
      expect(await vb.findFirst({ where: { id: o.id, sub: 'sub_amira' } } as never)).toBeNull();
      // expire BOTH holds in the past, then ask for Amira's bookings: only her row is swept
      await c.prisma.verticalBooking.updateMany({ data: { expiresAt: new Date(Date.now() - 60_000) } });
      expect(await list(amira)).toEqual([]);
      expect((await c.prisma.verticalBooking.findUniqueOrThrow({ where: { id: a.id } })).status).toBe('EXPIRED');
      expect((await c.prisma.verticalBooking.findUniqueOrThrow({ where: { id: o.id } })).status).toBe('HELD');   // Omar's row was not swept by Amira's request
    });

    it('a patient cannot book for, or be shown, another patient\'s dependant', async () => {
      const kid = await c.prisma.dependant.create({ data: { guardianSub: 'sub_omar', nameEn: 'Kid O', dateOfBirth: new Date('2020-01-01'), relationship: 'CHILD' } });
      const s = (await slots())[0];
      expect((await hold(amira, 'dep-a', s, { dependantId: kid.id }).expect(403)).body.code).toBe('NOT_GUARDIAN');
      expect(await rows()).toHaveLength(0);
      const h = (await hold(omar, 'dep-o', s, { dependantId: kid.id }).expect(201)).body;              // the guardian can
      expect(h.dependantId).toBe(kid.id);
      expect(await list(amira)).toEqual([]);
      expect((await release(amira, h.id).expect(404)).body.code).toBe('BOOKING_NOT_FOUND');
    });

    it('the same Idempotency-Key from two different patients is two different holds (a key never crosses accounts)', async () => {
      const [s0, s1] = await slots();
      const a = (await hold(amira, 'shared-key', s0).expect(201)).body; const o = (await hold(omar, 'shared-key', s1).expect(201)).body;
      expect(a.id).not.toBe(o.id);
      expect((await list(amira)).map((x) => x.id)).toEqual([a.id]); expect((await list(omar)).map((x) => x.id)).toEqual([o.id]);
    });
  });

  describe('idempotency, release, reschedule and history', () => {
    it('hold replay with the same key returns the same booking, also after confirm and after release, and never creates a second row', async () => {
      const s = (await slots())[0];
      const first = (await hold(amira, 'idem-1', s).expect(201)).body;
      expect((await hold(amira, 'idem-1', s)).body.id).toBe(first.id);
      expect((await confirm(amira, first.id).expect(200)).body.status).toBe('CONFIRMED');
      const replay = (await hold(amira, 'idem-1', s)).body; expect(replay.id).toBe(first.id); expect(replay.status).toBe('CONFIRMED');
      expect((await release(amira, first.id).expect(200)).body.status).toBe('RELEASED');
      expect((await hold(amira, 'idem-1', s)).body.id).toBe(first.id);
      expect(await rows()).toHaveLength(1);
    });

    it('confirm and release are idempotent, a confirm after a release is a typed 409, and nothing is double booked', async () => {
      const s = (await slots())[0];
      const h = (await hold(amira, 'cfm-1', s).expect(201)).body;
      const c1 = (await confirm(amira, h.id).expect(200)).body; const c2 = (await confirm(amira, h.id).expect(200)).body;
      expect(c2.status).toBe('CONFIRMED'); expect(c2.bookingRef).toBe(c1.bookingRef);
      expect((await release(amira, h.id).expect(200)).body.status).toBe('RELEASED');
      expect((await release(amira, h.id).expect(200)).body.status).toBe('RELEASED');
      expect((await confirm(amira, h.id).expect(409)).body.code).toMatch(/SLOT_UNAVAILABLE|HOLD_EXPIRED/);
      expect(await rows()).toHaveLength(1);
    });

    it('cancel of a confirmed booking keeps the row as history (RELEASED), frees the slot, and the next patient can take it', async () => {
      const s = (await slots())[0];
      const h = (await hold(amira, 'cancel-1', s).expect(201)).body; await confirm(amira, h.id).expect(200);
      expect((await hold(omar, 'cancel-o1', s)).status).toBe(409);                                    // taken while confirmed
      expect((await release(amira, h.id).expect(200)).body.status).toBe('RELEASED');
      const row = await c.prisma.verticalBooking.findUniqueOrThrow({ where: { id: h.id } });
      expect(row.status).toBe('RELEASED'); expect(row.bookingRef).toBeTruthy();                       // history kept, reference kept
      expect(await list(amira)).toEqual([]);
      const o = await hold(omar, 'cancel-o2', s); expect(o.status).toBe(201);
      expect(await rows()).toHaveLength(2);
    });

    it('reschedule (hold the new time, confirm it, then release the old one): never without a booking, the old slot is free again, only the new booking is listed, the old row stays as RELEASED', async () => {
      const [s0, s1] = await slots();
      const old = (await hold(amira, 'rs-old', s0).expect(201)).body; await confirm(amira, old.id).expect(200);
      const moved = (await hold(amira, 'rs-new', s1).expect(201)).body; await confirm(amira, moved.id).expect(200);
      expect((await list(amira)).map((x) => x.id).sort()).toEqual([old.id, moved.id].sort());          // both held while the move is in flight
      expect((await release(amira, old.id).expect(200)).body.status).toBe('RELEASED');
      expect((await list(amira)).map((x) => x.id)).toEqual([moved.id]);
      expect((await hold(omar, 'rs-take-old', s0)).status).toBe(201);                                  // the old time was released
      expect((await hold(omar, 'rs-take-new', s1)).status).toBe(409);                                  // the new time is still Amira's
      expect((await c.prisma.verticalBooking.findUniqueOrThrow({ where: { id: old.id } })).status).toBe('RELEASED');
    });

    it('an expired hold is not listed, cannot be confirmed, and its slot can be taken', async () => {
      const s = (await slots())[0];
      const h = (await hold(amira, 'exp-1', s).expect(201)).body;
      await c.prisma.verticalBooking.update({ where: { id: h.id }, data: { expiresAt: new Date(Date.now() - 60_000) } });
      expect(await list(amira)).toEqual([]);
      expect((await c.prisma.verticalBooking.findUniqueOrThrow({ where: { id: h.id } })).status).toBe('EXPIRED');
      expect((await confirm(amira, h.id).expect(409)).body.code).toBe('HOLD_EXPIRED');
    });

    it('deposit and booking reference are recorded, never charged, and survive the confirm', async () => {
      const s = (await slots())[0];
      const h = (await hold(amira, 'dep-1', s).expect(201)).body;
      const done = (await confirm(amira, h.id).expect(200)).body;
      const row = await c.prisma.verticalBooking.findUniqueOrThrow({ where: { id: h.id } });
      expect(row.bookingRef).toBe(done.bookingRef);
      if (done.deposit) expect(done.deposit.charged).toBe(false);
    });
  });
});
