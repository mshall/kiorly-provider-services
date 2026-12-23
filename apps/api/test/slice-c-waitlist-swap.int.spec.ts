import { createCtx, futureSlot, seedProvider, TestCtx } from './harness';

/** Depth Master slice C (06.3): a waitlist offer to a patient who already holds a booking. The original reservation stays until the Clinic has accepted the move. */
describe('waitlist swap: an earlier slot for a patient who already has a booking', () => {
  let c: TestCtx; let a: { Authorization: string }; let pid: string; let bookingId: string;
  const late = futureSlot(96); const early = futureSlot(48);
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset(); c.kiorly.slots = [late]; pid = await seedProvider(c);
    a = await c.as('sub_a'); await c.http().put('/api/v1/me/profile').set(a).send({ nameEn: 'Amira Samy' }).expect(200);
    process.env.QUIET_HOURS_START = '0'; process.env.QUIET_HOURS_END = '0';
    const r = await c.http().post('/api/v1/bookings').set(a).send({ providerId: pid, typeId: 'typ_1', ...late }).expect(201);
    bookingId = r.body.id;
    await c.http().post(`/api/v1/bookings/${bookingId}/confirm`).set(a).send({ marketplaceConsent: true }).expect(200);
  });
  const join = (body: any = {}) => c.http().post('/api/v1/waitlist').set(a).send({ providerId: pid, typeId: 'typ_1', replacesBookingId: bookingId, ...body });
  const open = async (slots: any[]) => { c.kiorly.slots = slots; return c.webhook('SLOTS_CHANGED', { clinicianId: 'dr_1' }, { aggregateType: 'Clinic', aggregateId: 'dr_1' }); };
  const offersOf = async () => (await c.http().get('/api/v1/waitlist').set(a)).body.flatMap((e: any) => e.offers);
  const row = () => c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: bookingId } });

  it('only the owner of a confirmed booking with the same doctor can ask for an earlier slot', async () => {
    const other = await c.as('sub_x'); await c.http().put('/api/v1/me/profile').set(other).send({ nameEn: 'Other Person' }).expect(200);
    await c.http().post('/api/v1/waitlist').set(other).send({ providerId: pid, typeId: 'typ_1', replacesBookingId: bookingId }).expect(404);
    await join({ replacesBookingId: 'nope' }).expect(404);
    const first = await join().expect(201);
    expect(first.body.replacesBookingId).toBe(bookingId);
    expect((await join().expect(201)).body.replacesBookingId).toBe(bookingId); // idempotent
    expect(await c.prisma.waitlistEntry.count({ where: { sub: 'sub_a', replacesBookingId: bookingId } })).toBe(1);
  });

  it('if an earlier slot is already open the patient is told to move directly', async () => {
    c.kiorly.slots = [early, late];
    const r = await join();
    expect(r.status).toBe(409); expect(r.body.code).toBe('SLOTS_AVAILABLE');
  });

  it('a freed EARLIER slot is offered; accepting moves the SAME booking (no second hold, no second booking) and the entry is BOOKED', async () => {
    await join().expect(201);
    await open([late]); // a later slot freeing up is not an improvement: no offer
    expect(await offersOf()).toHaveLength(0);
    await open([early, late]);
    const o = (await offersOf())[0]; expect(o).toBeTruthy();
    const holdsBefore = c.kiorly.callsTo('POST', '/holds').length;
    const r = await c.http().post(`/api/v1/waitlist/offers/${o.id}/accept`).set(a).expect(200);
    expect(r.body.id).toBe(bookingId);
    expect(new Date(r.body.startsAt).toISOString()).toBe(new Date(early.startsAt).toISOString());
    expect(c.kiorly.callsTo('POST', '/holds')).toHaveLength(holdsBefore);
    expect(await c.prisma.bookingIntent.count({ where: { sub: 'sub_a', status: { in: ['HELD', 'PENDING_CLINIC', 'CONFIRMED'] } } })).toBe(1);
    expect((await row()).status).toBe('CONFIRMED');
    expect((await c.prisma.waitlistEntry.findFirstOrThrow({ where: { replacesBookingId: bookingId } })).status).toBe('BOOKED');
  });

  it('the Clinic refuses the move (slot taken): the original booking is untouched and the patient keeps waiting', async () => {
    await join().expect(201); await open([early, late]);
    const o = (await offersOf())[0];
    const before = await row();
    c.kiorly.cancelMode = '409';
    const r = await c.http().post(`/api/v1/waitlist/offers/${o.id}/accept`).set(a);
    expect(r.status).toBe(409);
    const after = await row();
    expect(after.status).toBe('CONFIRMED'); expect(after.startsAt.getTime()).toBe(before.startsAt.getTime());
    expect((await c.prisma.waitlistEntry.findFirstOrThrow({ where: { replacesBookingId: bookingId } })).status).toBe('WAITING');
  });

  it('the original booking is cancelled meanwhile: the offer is not honoured and the entry closes', async () => {
    await join().expect(201); await open([early, late]);
    const o = (await offersOf())[0];
    await c.prisma.bookingIntent.update({ where: { id: bookingId }, data: { status: 'CANCELLED' } });
    const r = await c.http().post(`/api/v1/waitlist/offers/${o.id}/accept`).set(a);
    expect(r.status).toBe(409); expect(r.body.code).toBe('ORIGINAL_NOT_ACTIVE');
    expect(c.kiorly.callsTo('POST', `/bookings/${bookingId}/reschedule`)).toHaveLength(0);
    expect((await c.prisma.waitlistEntry.findFirstOrThrow({ where: { replacesBookingId: bookingId } })).status).toBe('CANCELLED');
  });
});
