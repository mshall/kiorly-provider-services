import { createCtx, futureSlot, seedProvider, TestCtx } from './harness';
import { CatalogService } from '../src/catalog/catalog-public';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';

/** Depth Master slice C, T05: a provider is paused or suspended while patients hold future appointments (one with a paid deposit). */
describe('T05 provider suspended or delisted with future appointments', () => {
  let c: TestCtx; let a: { Authorization: string }; let b: { Authorization: string }; let pid: string;
  const slot = futureSlot(72); const slot2 = futureSlot(96);
  const flush = async () => { for (let i = 0; i < 3; i++) await c.get(OutboxService).processBatch(); };
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    c.kiorly.slots = [slot, slot2, futureSlot(120)];
    pid = await seedProvider(c, { depositAmount: 150 });
    a = await c.as('sub_a'); b = await c.as('sub_b');
    for (const [h, n] of [[a, 'Amira Samy'], [b, 'Hassan Ali']] as const) await c.http().put('/api/v1/me/profile').set(h).send({ nameEn: n }).expect(200);
    process.env.QUIET_HOURS_START = '0'; process.env.QUIET_HOURS_END = '0';
  });
  const book = async (h: any, s: { startsAt: string; endsAt: string }, confirm = true) => {
    const r = (await c.http().post('/api/v1/bookings').set(h).send({ providerId: pid, typeId: 'typ_1', ...s }).expect(201)).body;
    if (confirm) await c.http().post(`/api/v1/bookings/${r.id}/confirm`).set(h).send({ marketplaceConsent: true }).expect(200);
    return r.id as string;
  };
  const stop = async (status: string) => { c.kiorly.providers[0].status = status; c.kiorly.providers[0].updatedAt = new Date(Date.now() + 60_000).toISOString(); await c.get(CatalogService).syncOnce(); };

  it('suspension stops new supply at once and gives every existing booking one traceable resolution notice; an unconfirmed hold is released', async () => {
    const paid = await book(a, slot);
    const co = (await c.http().post(`/api/v1/bookings/${paid}/deposit-checkout`).set(a).expect(200)).body;
    await c.http().post(`/api/v1/pay/fake-checkout/${co.paymentId}/complete`).send({ outcome: 'pay' }).expect(200);
    await flush();
    const unpaid = await book(b, slot2);
    const heldOnly = await book(b, futureSlot(120), false);

    await stop('SUSPENDED');
    await c.get(CatalogService).syncOnce(); // a second sync of the same state must not repeat anything

    // new supply stops
    expect((await c.http().post('/api/v1/bookings').set(b).send({ providerId: pid, typeId: 'typ_1', ...futureSlot(140) })).status).toBe(409);
    // existing appointments are NOT silently cancelled, but are traceable and carry options
    for (const id of [paid, unpaid]) {
      const g = (await c.http().get(`/api/v1/bookings/${id}`).set(id === paid ? a : b).expect(200)).body;
      expect(['CONFIRMED', 'PENDING_CLINIC']).toContain(g.status);
      expect(g.disruption).toMatchObject({ reason: 'PROVIDER_SUSPENDED' });
      expect(g.disruption.options).toEqual(expect.arrayContaining(['RESCHEDULE', 'CANCEL_WITH_REFUND']));
      expect(await c.prisma.bookingEvent.count({ where: { bookingId: id, kind: 'DISRUPTION' } })).toBe(1);
      expect(await c.prisma.auditLog.count({ where: { action: 'booking.provider_disruption', resourceId: id } })).toBe(1);
      expect(await c.prisma.message.count({ where: { bookingId: id, channel: 'INAPP', params: { path: ['kind'], equals: 'PROVIDER_UNAVAILABLE' } } })).toBe(1);
    }
    expect((await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: heldOnly } })).status).toBe('EXPIRED');
    expect((await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: heldOnly } })).failureCode).toBe('PROVIDER_UNAVAILABLE');

    // the patient who paid cancels because of the disruption: the deposit comes back whatever the clinic's flag said
    c.kiorly.depositRefundable = false;
    const cx = await c.http().post(`/api/v1/bookings/${paid}/cancel`).set(a).send({ reason: 'provider suspended' }).expect(200);
    expect(cx.body.status).toBe('CANCELLED');
    await flush();
    const pay = await c.prisma.paymentIntent.findFirstOrThrow({ where: { bookingId: paid } });
    expect(pay.status).toBe('REFUNDED');
    expect(await c.prisma.refund.count({ where: { paymentId: pay.id } })).toBe(1);
  });

  it('the Clinic cancelling after a suspension refunds once (provider-caused), and a delisting found by a full sync is handled the same way', async () => {
    const paid = await book(a, slot);
    const co = (await c.http().post(`/api/v1/bookings/${paid}/deposit-checkout`).set(a).expect(200)).body;
    await c.http().post(`/api/v1/pay/fake-checkout/${co.paymentId}/complete`).send({ outcome: 'pay' }).expect(200);
    await flush();
    c.kiorly.providers = []; // the listing is gone from the clinic's feed
    await c.get(CatalogService).syncOnce({ full: true });
    expect((await c.prisma.provider.findUniqueOrThrow({ where: { id: pid } })).status).toBe('DELISTED');
    expect(await c.prisma.bookingEvent.count({ where: { bookingId: paid, kind: 'DISRUPTION' } })).toBe(1);
    await c.webhook('CANCELLED_BY_CLINIC', { externalReference: paid, cancelledBy: 'CLINIC', cancellationReason: 'doctor unavailable' }, { aggregateId: 'apt_1' });
    await c.webhook('CANCELLED_BY_CLINIC', { externalReference: paid, cancelledBy: 'CLINIC', cancellationReason: 'doctor unavailable' }, { aggregateId: 'apt_1' }); // redelivered with a new event id
    await flush();
    expect((await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: paid } })).status).toBe('CANCELLED');
    expect(await c.prisma.refund.count({ where: { payment: { bookingId: paid } } })).toBe(1);
    // T12: the repeated delivery produced ONE patient notice per kind (the in-app copy is deduplicated by its key)
    expect(await c.prisma.message.count({ where: { bookingId: paid, channel: 'INAPP', params: { path: ['kind'], equals: 'BOOKING_CANCELLED_BY_CLINIC' } } })).toBe(1);
    expect(await c.prisma.message.count({ where: { bookingId: paid, channel: 'INAPP', params: { path: ['kind'], equals: 'PROVIDER_UNAVAILABLE' } } })).toBe(1);
  });
});
