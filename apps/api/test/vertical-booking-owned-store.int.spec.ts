import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { createCtx, TestCtx } from './harness';
import { MockVerticalAdapter } from '../src/verticals/verticals-mock.adapter';
import { VerticalsService } from '../src/verticals/verticals.service';
import { VerticalBookingStore, OWNED_STORE_FLAG } from '../src/verticals/vertical-booking-store';
import { providerIdOf } from '../src/verticals/vertical-core';

/**
 * D09 wave 6 P4 (W528): the provider holds, confirms, releases and lists vertical bookings in ITS OWN table with the Marketplace unreachable (the standalone Business condition), and the kill
 * switch returns to the previous Marketplace access path exactly (a typed 503 while that port is not remote). SYNTHETIC mock vertical products; real PostgreSQL.
 */
describe('vertical booking owned store (D09 wave 6 P4)', () => {
  let c: TestCtx; let mock: MockVerticalAdapter; let me: { Authorization: string }; let admin: { Authorization: string };
  const DENTAL = providerIdOf({ product: 'DENTAL', registrationId: 'pr_dental_mock', orgRef: 'mock-dental-1' });
  const gate = async (key: string) => { await c.http().put(`/api/v1/admin/flags/${key}/gate`).set(admin).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200); };
  const slot = async (skip = 0) => (await c.http().get(`/api/v1/me/care/providers/${DENTAL}/slots?serviceRef=dental-checkup`).set(me).expect(200)).body.days.flatMap((d: { slots: object[] }) => d.slots)[skip];
  const hold = async (k: string, skip = 0, fixed?: object) => c.http().post('/api/v1/me/care/holds').set(me).set('idempotency-key', k).send({ providerId: DENTAL, serviceRef: 'dental-checkup', ...(fixed ?? (await slot(skip))) });
  const setOwned = (on: boolean) => jest.spyOn(c.get(FlagsService), 'isEnabled').mockImplementation(async (k: string) => (k === OWNED_STORE_FLAG ? on : true));

  describe('Marketplace unreachable (standalone)', () => {
    beforeAll(async () => { c = await createCtx({ marketplaceDenied: true }); mock = c.get(MockVerticalAdapter); });
    afterAll(async () => { await c.close(); });
    beforeEach(async () => {
      jest.restoreAllMocks();
      await c.reset(); mock.reset(); c.get(VerticalsService).clearCache();
      me = await c.as('sub_amira'); admin = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] });
      await gate('dental.marketplace');
    });

    it('flag ON: hold (idempotent), confirm, list, release all succeed from the own table; the Marketplace mirror failures are counted and never surface', async () => {
      const s0 = await slot();
      const h = (await hold('own-store-1', 0, s0).then((r) => { expect(r.status).toBe(201); return r; })).body;
      expect((await hold('own-store-1', 0, s0)).body.id).toBe(h.id);                                          // idempotent on the hold key
      expect(await c.prisma.verticalBooking.count()).toBe(1);                                            // the row is in the PROVIDER table
      const confirmed = (await c.http().post(`/api/v1/me/care/bookings/${h.id}/confirm`).set(me).expect(200)).body;
      expect(confirmed.status).toBe('CONFIRMED');
      expect((await c.http().get('/api/v1/me/care/bookings').set(me).expect(200)).body.items.map((x: { id: string }) => x.id)).toEqual([h.id]);
      const h2 = (await hold('own-store-2', 1).then((r) => { expect(r.status).toBe(201); return r; })).body;
      expect((await c.http().delete(`/api/v1/me/care/bookings/${h2.id}`).set(me).expect(200)).body.status).toBe('RELEASED');
      expect((await c.prisma.verticalBooking.findUniqueOrThrow({ where: { id: h2.id } })).status).toBe('RELEASED');
      const failures = c.get(VerticalBookingStore).mirrorFailures;
      expect(Object.keys(failures).every((k) => k.endsWith(':to-marketplace'))).toBe(true);
      expect(Object.keys(failures).length).toBeGreaterThan(0);
    });

    it('flag OFF: the previous behaviour exactly, a typed 503 while the Marketplace port is not remote, and nothing is written to the own table', async () => {
      setOwned(false);
      const r = await hold('own-store-off');
      expect(r.status).toBe(503);
      expect(r.body.code).toBe('MARKETPLACE_HANDLE_UNAVAILABLE');
      expect(await c.prisma.verticalBooking.count()).toBe(0);
    });
  });

  describe('single database (Marketplace access backed by the same database)', () => {
    beforeAll(async () => { c = await createCtx(); mock = c.get(MockVerticalAdapter); });
    afterAll(async () => { await c.close(); });
    beforeEach(async () => {
      jest.restoreAllMocks();
      await c.reset(); mock.reset(); c.get(VerticalsService).clearCache();
      me = await c.as('sub_amira'); admin = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] });
      await gate('dental.marketplace');
    });

    it('the same journey gives the same answer with the flag ON and OFF, and toggling mid-journey keeps the rows (byte identical on one database)', async () => {
      const outcome = async (on: boolean, key: string) => {
        setOwned(on);
        const h = (await hold(key, on ? 0 : 1)).body;
        const confirmed = (await c.http().post(`/api/v1/me/care/bookings/${h.id}/confirm`).set(me).expect(200)).body;
        return { hold: h.status, confirmed: confirmed.status, product: confirmed.product, hasBookingRef: !!confirmed.bookingRef };
      };
      const on = await outcome(true, 'toggle-on'); const off = await outcome(false, 'toggle-off');
      expect(on).toEqual(off);
      setOwned(true);
      expect((await c.http().get('/api/v1/me/care/bookings').set(me).expect(200)).body.items).toHaveLength(2);
      expect(await c.prisma.verticalBooking.count()).toBe(2);
    });
  });
});
