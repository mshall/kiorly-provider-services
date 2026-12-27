import { createCtx, futureSlot, seedProvider, TestCtx } from './harness';
import { FakePartner } from './fake-partner';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { EngagementService } from '@kiorly/platform/engagement/engagement-public';
import { DeadLetterService } from '@kiorly/platform/channel-config/dead-letter.service';
import { MockAdapter } from '@kiorly/platform/messaging/adapters';
import { LabService } from '../src/lab/lab-public';

/**
 * V6 B17 (acceptance A05): a failed notification never loses or duplicates the patient request, the failure is recorded, and it can be recovered.
 * Drives the product services the provider-site adapters call (booking, lab, pharmacy). Mock providers, synthetic data only.
 */
const LAB_TESTS = [{ labId: 'lab_1', labName: 'Nile Lab', code: 'CBC', name: 'Complete blood count', priceMinor: 15000, sampleType: 'blood', homeCollection: true }];
const NOW = () => new Date().toISOString();

describe('notification failure and recovery (V6 B17)', () => {
  let c: TestCtx; let lab: FakePartner; let ph: FakePartner; let auth: { Authorization: string }; let admin: { Authorization: string };
  beforeAll(async () => { c = await createCtx(); lab = await new FakePartner('lab').start(); ph = await new FakePartner('pharmacy').start(); });
  afterAll(async () => { await c.close(); await lab.stop(); await ph.stop(); });
  beforeEach(async () => {
    await c.reset(); lab.reset(); ph.reset();
    lab.labTests = LAB_TESTS.map((t) => ({ ...t })) as typeof lab.labTests;
    auth = await c.as('sub_amira'); admin = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] });
    await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy', nationalId: '29004020101234' }).expect(200);
    await c.http().put('/api/v1/me/consents/MARKETPLACE_PROCESSING').set(auth).send({ granted: true });
    process.env.QUIET_HOURS_START = '0'; process.env.QUIET_HOURS_END = '0';
  });
  afterEach(() => jest.restoreAllMocks());

  const gate = (key: string) => c.http().put(`/api/v1/admin/flags/${key}/gate`).set(admin).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
  const flush = () => c.get(OutboxService).processBatch();
  /** The outbox retries with backoff; the test makes every waiting row due now. */
  const retryOutbox = async () => { await c.prisma.outboxEvent.updateMany({ where: { status: { in: ['PENDING', 'FAILED'] } }, data: { nextAttemptAt: new Date(0) } }); await flush(); };
  const whatsappDown = (error = 'PROVIDER_TIMEOUT') => {
    const real = MockAdapter.prototype.send;
    return jest.spyOn(MockAdapter.prototype, 'send').mockImplementation(async function (this: MockAdapter, m) {
      return m.channel === 'WHATSAPP' ? { ok: false, providerRef: '', error } : real.call(this, m);
    });
  };
  /** The notify step itself fails (database or profile read fault), once, after the request has already moved on. */
  const notifyFailsOnce = (kind: string) => {
    const engagement = c.get(EngagementService); const real = engagement.notify.bind(engagement); let failed = false;
    return jest.spyOn(engagement, 'notify').mockImplementation(async (sub, o) => {
      if (o.kind === kind && !failed) { failed = true; throw new Error('synthetic notify fault'); }
      return real(sub, o);
    });
  };
  const messages = async (kind: string) => (await c.prisma.message.findMany({ orderBy: { channel: 'asc' } })).filter((m) => (m.params as { kind?: string }).kind === kind);
  const statusByChannel = async (kind: string) => Object.fromEntries((await messages(kind)).map((m) => [m.channel, m.status]));
  const recover = async () => { await c.prisma.channelDeadLetter.updateMany({ where: { status: 'RETRY_SCHEDULED' }, data: { nextAttemptAt: new Date(0) } }); await c.get(DeadLetterService).requeueDue(); await c.get(EngagementService).processDue(); };

  // ───────── LAB ─────────
  const bookAndPayLab = async () => {
    await gate('kiorly.lab_bookings');
    const s = futureSlot(30); lab.slots = [s];
    const b = await c.get(LabService).book('sub_amira', { labId: 'lab_1', testCodes: ['CBC'], collectionType: 'HOME', slot: s, address: { line1: '1 Nile St' } });
    await c.http().post(`/api/v1/pay/fake-checkout/${b.payment!.paymentId}/complete`).send({ outcome: 'pay' }).expect(200);
    await flush();
    return b.id;
  };
  const labState = async (id: string) => ({ status: (await c.prisma.labBooking.findUniqueOrThrow({ where: { id } })).status, bookings: await c.prisma.labBooking.count(), orders: lab.callsTo('POST', '/orders').length });
  const ONE_LAB = { status: 'SUBMITTED', bookings: 1, orders: 1 };

  it('LAB: a send that times out is recorded, visible to ops, retried and delivered; the booking is kept once', async () => {
    const down = whatsappDown();
    const id = await bookAndPayLab();
    expect(await labState(id)).toEqual(ONE_LAB);
    expect(await statusByChannel('LAB_BOOKING_CONFIRMED')).toMatchObject({ INAPP: 'SENT', WHATSAPP: 'FAILED' });
    const seen = (await c.http().get('/api/v1/admin/channels/dead-letters/list').set(admin).expect(200)).body;
    expect(seen).toEqual([expect.objectContaining({ channel: 'WHATSAPP', status: 'RETRY_SCHEDULED', attempts: 1 })]);
    const count = await c.prisma.message.count();
    down.mockRestore();
    await recover();
    expect(await statusByChannel('LAB_BOOKING_CONFIRMED')).toMatchObject({ WHATSAPP: 'SENT' });
    expect(await c.prisma.message.count()).toBe(count); // the same message was resent, not a second one
    expect((await c.prisma.channelDeadLetter.findFirstOrThrow()).status).toBe('RESOLVED');
    expect(await labState(id)).toEqual(ONE_LAB);
  });

  it('LAB: a permanent failure stops as DEAD and an ops requeue delivers it', async () => {
    const down = whatsappDown('MOCK_BOUNCE');
    const id = await bookAndPayLab();
    const row = await c.prisma.channelDeadLetter.findFirstOrThrow();
    expect(row).toMatchObject({ status: 'DEAD', deadReason: 'NOT_RETRYABLE' });
    await recover(); // nothing retries a DEAD row by itself
    expect(await statusByChannel('LAB_BOOKING_CONFIRMED')).toMatchObject({ WHATSAPP: 'FAILED' });
    down.mockRestore();
    await c.http().post(`/api/v1/admin/channels/dead-letters/${row.id}`).set(admin).send({ action: 'requeue' }).expect(200);
    await c.get(EngagementService).processDue();
    expect(await statusByChannel('LAB_BOOKING_CONFIRMED')).toMatchObject({ WHATSAPP: 'SENT' });
    expect(await labState(id)).toEqual(ONE_LAB);
  });

  it('LAB: if the notify step itself fails, the outbox retry sends it once without a second lab order', async () => {
    notifyFailsOnce('LAB_BOOKING_CONFIRMED');
    const id = await bookAndPayLab();
    expect(await labState(id)).toEqual(ONE_LAB);
    await retryOutbox(); await retryOutbox();
    expect(await statusByChannel('LAB_BOOKING_CONFIRMED')).toEqual({ INAPP: 'SENT', PUSH: expect.any(String), WHATSAPP: 'SENT' });
    expect(await labState(id)).toEqual(ONE_LAB);
  });

  // ───────── PHARMACY ─────────
  const paidPharmacyOrder = async () => {
    await gate('kiorly.pharmacy_orders');
    await c.http().put('/api/v1/pharmacy/cart').set(auth).send({ pharmacyId: 'ph_1', items: [{ sku: 'PARA500', qty: 1 }] }).expect(200);
    await c.http().put('/api/v1/pharmacy/cart/delivery').set(auth).send({ method: 'PICKUP' }).expect(200);
    const o = (await c.http().post('/api/v1/pharmacy/orders').set(auth).send({}).expect(201)).body;
    await c.http().post(`/api/v1/pay/fake-checkout/${o.payment.paymentId}/complete`).send({ outcome: 'pay' }).expect(200);
    await flush();
    const partnerId = (await c.prisma.pharmacyOrder.findUniqueOrThrow({ where: { id: o.id } })).partnerOrderId!;
    return { id: o.id as string, partnerId };
  };
  /** The same partner event, so a second call is a redelivery (same eventId). */
  const partnerEvent = (type: string, data: Record<string, unknown>) => { const e = ph.event(type, data); return () => c.http().post(e.path).set(e.headers).send(e.body); };
  const signoff = { userId: 'u1', signedAt: NOW() };
  const pharmacyState = async (id: string) => ({ status: (await c.prisma.pharmacyOrder.findUniqueOrThrow({ where: { id } })).status, orders: await c.prisma.pharmacyOrder.count(), sent: ph.callsTo('POST', '/orders').length, refunds: await c.prisma.refund.count() });

  it('PHARMACY: a send that times out on "ready" keeps one READY order and is delivered on retry', async () => {
    const { id, partnerId } = await paidPharmacyOrder();
    const down = whatsappDown();
    const ready = partnerEvent('OrderReady', { orderId: partnerId, pharmacyId: 'ph_1', readyAt: NOW(), pharmacistSignoff: signoff });
    expect((await ready()).status).toBe(200);
    expect(await statusByChannel('PHARMACY_ORDER_READY')).toMatchObject({ WHATSAPP: 'FAILED' });
    down.mockRestore();
    await recover();
    expect(await statusByChannel('PHARMACY_ORDER_READY')).toMatchObject({ WHATSAPP: 'SENT' });
    expect(await pharmacyState(id)).toEqual({ status: 'READY', orders: 1, sent: 1, refunds: 0 });
  });

  it.each([
    ['OrderReady', 'PHARMACY_ORDER_READY', 'READY', 0],
    ['DispenseCompleted', 'PHARMACY_ORDER_DISPENSED', 'DISPENSED', 0],
    ['OrderRejected', 'PHARMACY_ORDER_REJECTED', 'REJECTED', 1],
  ] as const)('PHARMACY: if the notify step fails on %s, the redelivered event sends it once', async (type, kind, status, refunds) => {
    const { id, partnerId } = await paidPharmacyOrder();
    notifyFailsOnce(kind);
    const deliver = partnerEvent(type, { orderId: partnerId, pharmacyId: 'ph_1', readyAt: NOW(), dispensedAt: NOW(), rejectedAt: NOW(), reasonCode: 'CLOSED', pharmacistSignoff: signoff });
    expect((await deliver()).status).toBeGreaterThanOrEqual(500); // the pharmacy is told to send it again
    expect((await deliver()).status).toBe(200);
    expect((await deliver()).status).toBe(200);
    expect((await messages(kind)).filter((m) => m.channel === 'WHATSAPP')).toEqual([expect.objectContaining({ status: 'SENT' })]);
    expect(await pharmacyState(id)).toEqual({ status, orders: 1, sent: 1, refunds });
  });

  it('PHARMACY: if the notify step fails on a partial dispense, the redelivery sends the refund notice once and refunds once', async () => {
    await gate('kiorly.pharmacy_orders');
    const { id, partnerId } = await (async () => {
      await c.http().put('/api/v1/pharmacy/cart').set(auth).send({ pharmacyId: 'ph_1', items: [{ sku: 'PARA500', qty: 2 }] }).expect(200);
      await c.http().put('/api/v1/pharmacy/cart/delivery').set(auth).send({ method: 'PICKUP' }).expect(200);
      const o = (await c.http().post('/api/v1/pharmacy/orders').set(auth).send({}).expect(201)).body;
      await c.http().post(`/api/v1/pay/fake-checkout/${o.payment.paymentId}/complete`).send({ outcome: 'pay' }).expect(200);
      await flush();
      return { id: o.id as string, partnerId: (await c.prisma.pharmacyOrder.findUniqueOrThrow({ where: { id: o.id } })).partnerOrderId! };
    })();
    notifyFailsOnce('PHARMACY_ORDER_PARTIAL_REFUND');
    const deliver = partnerEvent('DispenseCompleted', { orderId: partnerId, pharmacyId: 'ph_1', dispensedAt: NOW(), partial: true, lines: [{ sku: 'PARA500', quantityDispensed: 1 }], pharmacistSignoff: signoff });
    expect((await deliver()).status).toBeGreaterThanOrEqual(500);
    expect((await deliver()).status).toBe(200);
    expect((await messages('PHARMACY_ORDER_PARTIAL_REFUND')).filter((m) => m.channel === 'WHATSAPP')).toEqual([expect.objectContaining({ status: 'SENT' })]);
    expect(await pharmacyState(id)).toEqual({ status: 'PARTIALLY_FULFILLED', orders: 1, sent: 1, refunds: 1 });
  });

  // ───────── CLINIC ─────────
  const clinicBooking = async () => {
    const slot = futureSlot();
    c.kiorly.slots = [slot];
    const providerId = await seedProvider(c, {});
    const h = await c.http().post('/api/v1/bookings').set(auth).send({ providerId, typeId: 'typ_1', ...slot }).expect(201);
    const r = await c.http().post(`/api/v1/bookings/${h.body.id}/confirm`).set(auth).send({ marketplaceConsent: true, remindersConsent: true }).expect(200);
    expect(r.body.status).toBe('CONFIRMED');
    return h.body.id as string;
  };
  const clinicState = async (id: string) => ({ status: (await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id } })).status, bookings: await c.prisma.bookingIntent.count(), sent: c.kiorly.callsTo('POST', '/bookings').length });
  const ONE_CLINIC = { status: 'CONFIRMED', bookings: 1, sent: 1 };

  it('CLINIC: a send that times out keeps one confirmed booking and is delivered on retry', async () => {
    const down = whatsappDown();
    const id = await clinicBooking();
    expect(await statusByChannel('BOOKING_CONFIRMED')).toMatchObject({ INAPP: 'SENT', WHATSAPP: 'FAILED' });
    down.mockRestore();
    await recover();
    expect(await statusByChannel('BOOKING_CONFIRMED')).toMatchObject({ WHATSAPP: 'SENT' });
    expect(await clinicState(id)).toEqual(ONE_CLINIC);
  });

  it('CLINIC: if the confirmation notify step fails, the failure is on the booking timeline and reminders are still scheduled', async () => {
    notifyFailsOnce('BOOKING_CONFIRMED');
    const id = await clinicBooking();
    expect(await c.prisma.bookingEvent.findMany({ where: { bookingId: id, kind: 'WEBHOOK' } })).toEqual([expect.objectContaining({ detail: expect.objectContaining({ sideEffectError: 'synthetic notify fault' }) })]);
    expect((await messages('REMINDER_24H')).length).toBeGreaterThan(0);
    expect((await messages('REMINDER_2H')).length).toBeGreaterThan(0);
    expect(await clinicState(id)).toEqual(ONE_CLINIC);
  });
});
