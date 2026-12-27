import { createCtx, futureSlot, seedProvider, TestCtx } from './harness';
import { WaitlistService } from '../src/waitlist/waitlist-public';
import { BookingService } from '../src/booking/booking-public';

/**
 * Depth Master slice C, T03 (two patients and reception ask for one slot) and T06 (two waitlist acceptances, a failed reassignment) on the marketplace side.
 * The Clinic is the appointment authority; its real-database race is proven in the Clinic repository. Here: the marketplace never double-books, never loses
 * a winner's booking to a loser's failure, and tells the loser a usable alternative.
 */
describe('T03/T06 one slot, many askers (marketplace side)', () => {
  let c: TestCtx; let a: { Authorization: string }; let b: { Authorization: string }; let d: { Authorization: string }; let pid: string;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    pid = await seedProvider(c);
    a = await c.as('sub_a'); b = await c.as('sub_b'); d = await c.as('sub_d');
    for (const [h, n] of [[a, 'Amira Samy'], [b, 'Hassan Ali'], [d, 'Dina Fouad']] as const) await c.http().put('/api/v1/me/profile').set(h).send({ nameEn: n }).expect(200);
    process.env.QUIET_HOURS_START = '0'; process.env.QUIET_HOURS_END = '0';
    c.kiorly.exclusiveHolds = true;
  });
  const join = (h: any, body: any = {}) => c.http().post('/api/v1/waitlist').set(h).send({ providerId: pid, typeId: 'typ_1', ...body });
  const open = async (slots: any[]) => { c.kiorly.slots = slots; return c.webhook('SLOTS_CHANGED', { clinicianId: 'dr_1' }, { aggregateType: 'Clinic', aggregateId: 'dr_1' }); };
  const offersOf = async (h: any) => (await c.http().get('/api/v1/waitlist').set(h)).body.flatMap((e: any) => e.offers);

  it('T03: three patients hold the same slot at once: one HELD, the others 409 SLOT_TAKEN with usable alternatives', async () => {
    const slot = futureSlot(72); const alt = futureSlot(96);
    c.kiorly.slots = [slot, alt];
    const rs = await Promise.all([a, b, d].map((h) => c.http().post('/api/v1/bookings').set(h).send({ providerId: pid, typeId: 'typ_1', ...slot })));
    expect(rs.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    for (const r of rs.filter((x) => x.status === 409)) {
      expect(r.body.code).toBe('SLOT_TAKEN');
      expect(r.body.alternatives?.length ?? 0).toBeGreaterThan(0);
      expect(r.body.alternatives.map((x: any) => x.startsAt)).not.toContain(slot.startsAt);
    }
    // reload agrees: exactly one live booking for the slot, the losers' intents are EXPIRED (not left HELD)
    const rows = await c.prisma.bookingIntent.findMany({ where: { providerId: pid, startsAt: new Date(slot.startsAt) } });
    expect(rows.filter((x) => x.status === 'HELD')).toHaveLength(1);
    expect(rows.filter((x) => x.status === 'EXPIRED')).toHaveLength(2);
  });

  it('T06: one patient double-taps Accept on a waitlist offer: ONE booking, the offer stays ACCEPTED and the entry BOOKED (a failed duplicate must not undo the winner)', async () => {
    await join(a).expect(201);
    await open([futureSlot(72)]);
    const o = (await offersOf(a))[0];
    const rs = await Promise.all(Array.from({ length: 4 }, () => c.http().post(`/api/v1/waitlist/offers/${o.id}/accept`).set(a)));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(rs.filter((r) => r.status >= 500)).toHaveLength(0);
    expect(await c.prisma.bookingIntent.count({ where: { sub: 'sub_a', status: { in: ['HELD', 'PENDING_CLINIC', 'CONFIRMED'] } } })).toBe(1);
    expect(c.kiorly.callsTo('POST', '/holds')).toHaveLength(1);
    const offer = await c.prisma.waitlistOffer.findUniqueOrThrow({ where: { id: o.id } });
    expect(offer.status).toBe('ACCEPTED');
    expect(offer.bookingId).toBeTruthy();
    expect((await c.prisma.waitlistEntry.findUniqueOrThrow({ where: { id: offer.entryId } })).status).toBe('BOOKED');
  });

  it('T06: two scans at once offer a freed slot to ONE patient (the oldest), not to both', async () => {
    await join(a).expect(201); await new Promise((r) => setTimeout(r, 15)); await join(b).expect(201);
    c.kiorly.slots = [futureSlot(72)];
    const wl = c.get(WaitlistService);
    await Promise.all([wl.scan(), wl.scan(), wl.scan()]);
    const all = await c.prisma.waitlistOffer.findMany({ where: { status: 'OFFERED' } });
    expect(all).toHaveLength(1);
    expect(all[0].sub).toBe('sub_a');
    expect(await c.prisma.message.count({ where: { channel: 'INAPP', params: { path: ['kind'], equals: 'WAITLIST_OFFER' } } })).toBe(1); // one notice, whoever scanned
  });

  it('T06: an accepted offer whose reassignment fails at the Clinic leaves the patient waiting, the offer EXPIRED and no booking; the next patient then gets the slot', async () => {
    await join(a).expect(201); await new Promise((r) => setTimeout(r, 15)); await join(b).expect(201);
    const slot = futureSlot(72);
    await open([slot]);
    const oa = (await offersOf(a))[0];
    c.kiorly.holdMode = '409'; // reception booked it by phone a moment ago
    const r = await c.http().post(`/api/v1/waitlist/offers/${oa.id}/accept`).set(a);
    expect(r.status).toBe(409);
    expect(await c.prisma.bookingIntent.count({ where: { sub: 'sub_a', status: { in: ['HELD', 'CONFIRMED', 'PENDING_CLINIC'] } } })).toBe(0);
    expect((await c.http().get('/api/v1/waitlist').set(a)).body[0].status).toBe('WAITING');
    c.kiorly.holdMode = undefined;
    // the slot is free again (the phone booking was cancelled): the next scan offers it to b, because a already saw it
    await c.get(WaitlistService).scan();
    expect((await offersOf(b)).filter((x: any) => x.status === 'OFFERED')).toHaveLength(1);
    expect((await offersOf(a)).filter((x: any) => x.status === 'OFFERED')).toHaveLength(0);
  });

  it('T06: an offer that expires while the patient taps Accept answers 410 and the slot goes onward; no booking is created', async () => {
    await join(a).expect(201); await new Promise((r) => setTimeout(r, 15)); await join(b).expect(201);
    await open([futureSlot(72)]);
    const oa = (await offersOf(a))[0];
    await c.prisma.waitlistOffer.update({ where: { id: oa.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await c.http().post(`/api/v1/waitlist/offers/${oa.id}/accept`).set(a).expect(410);
    expect(await c.prisma.bookingIntent.count({ where: { sub: 'sub_a' } })).toBe(0);
    expect((await offersOf(b)).filter((x: any) => x.status === 'OFFERED')).toHaveLength(1);
  });

  it('T03: the sweeper and a patient confirming the same lapsed hold agree: EXPIRED once, one answer, no clinic booking', async () => {
    const slot = futureSlot(72); c.kiorly.slots = [slot];
    const h = (await c.http().post('/api/v1/bookings').set(a).send({ providerId: pid, typeId: 'typ_1', ...slot }).expect(201)).body;
    await c.prisma.bookingIntent.update({ where: { id: h.id }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });
    const [conf] = await Promise.all([c.http().post(`/api/v1/bookings/${h.id}/confirm`).set(a).send({ marketplaceConsent: true }), c.get(BookingService).expireHolds()]);
    expect([422, 409]).toContain(conf.status);
    expect(c.kiorly.callsTo('POST', '/bookings')).toHaveLength(0);
    expect((await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: h.id } })).status).toBe('EXPIRED');
    expect(await c.prisma.bookingEvent.count({ where: { bookingId: h.id, kind: 'STATE', toStatus: 'EXPIRED' } })).toBe(1);
  });
});
