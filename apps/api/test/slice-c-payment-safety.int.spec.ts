import { createCtx, futureSlot, seedProvider, TestCtx } from './harness';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { PayService } from '@kiorly/platform/pay/pay-public';
import { BookingService } from '../src/booking/booking-public';
import { FakePspAdapter } from '@kiorly/platform/pay/psp';

/**
 * Depth Master slice C, T04 (booking hold or booking dies during payment; duplicated, late or out-of-order provider callbacks; partial refund;
 * one logical charge never collected twice). Real Postgres, sandbox-fake PSP only (Kiorly Pay stays sandbox).
 */
describe('T04 payment safety around a booking that dies while the patient pays', () => {
  let c: TestCtx;
  let auth: { Authorization: string };
  let pid: string;
  const slot = futureSlot(72);
  const flush = async () => { for (let i = 0; i < 3; i++) await c.get(OutboxService).processBatch(); };
  const balance = async (account: string) => { const r = (await c.prisma.ledgerEntry.aggregate({ where: { account }, _sum: { debitMinor: true, creditMinor: true } }))._sum; return (r.debitMinor ?? 0) - (r.creditMinor ?? 0); };
  const send = (ev: Record<string, unknown>) => { const raw = JSON.stringify(ev); return c.http().post('/api/v1/pay/webhooks/paymob').set('content-type', 'application/json').set('x-psp-signature', FakePspAdapter.sign(raw)).send(raw); };
  const cap = (p: { id: string; pspRef: string | null; amountMinor: number }, eventId: string) => ({ eventId, type: 'payment.captured', pspRef: p.pspRef, paymentId: p.id, amountMinor: p.amountMinor, occurredAt: new Date().toISOString() });

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    c.kiorly.slots = [slot];
    pid = await seedProvider(c, { depositAmount: 150 });
    auth = await c.as('sub_amira');
    await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy' }).expect(200);
  });
  const hold = async () => (await c.http().post('/api/v1/bookings').set(auth).send({ providerId: pid, typeId: 'typ_1', ...slot }).expect(201)).body;
  const book = async () => {
    const h = await hold();
    await c.http().post(`/api/v1/bookings/${h.id}/confirm`).set(auth).send({ marketplaceConsent: true }).expect(200);
    return h.id as string;
  };
  const checkout = async (id: string) => (await c.http().post(`/api/v1/bookings/${id}/deposit-checkout`).set(auth)).body;

  it('a hold that lapses before confirm never reaches payment: 422 HOLD_EXPIRED, deposit checkout refused, no payment row, no ledger entry', async () => {
    const h = await hold();
    await c.prisma.bookingIntent.update({ where: { id: h.id }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });
    const r = await c.http().post(`/api/v1/bookings/${h.id}/confirm`).set(auth).send({ marketplaceConsent: true });
    expect(r.status).toBe(422);
    expect(r.body.code ?? r.body.error?.code).toBe('HOLD_EXPIRED');
    const co = await c.http().post(`/api/v1/bookings/${h.id}/deposit-checkout`).set(auth);
    expect(co.status).toBe(409);
    expect(await c.prisma.paymentIntent.count()).toBe(0);
    expect(await c.prisma.ledgerEntry.count()).toBe(0);
    // the sweeper agrees with the request path: the booking is EXPIRED once and the clinic hold is gone
    expect(await c.get(BookingService).expireHolds()).toBe(0);
    expect((await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: h.id } })).status).toBe('EXPIRED');
  });

  it('six parallel deposit checkouts of one booking are ONE logical charge (one payment, one checkout url)', async () => {
    const id = await book();
    const rs = await Promise.all(Array.from({ length: 6 }, () => c.http().post(`/api/v1/bookings/${id}/deposit-checkout`).set(auth)));
    expect(rs.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(new Set(rs.map((r) => r.body.paymentId)).size).toBe(1);
    expect(await c.prisma.paymentIntent.count({ where: { bookingId: id } })).toBe(1);
  });

  it('delayed success after the booking was cancelled: duplicated and parallel callbacks capture once, refund once, ledger nets to zero', async () => {
    const id = await book();
    const co = await checkout(id);
    const p = await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: co.paymentId } });
    await c.prisma.bookingIntent.update({ where: { id }, data: { status: 'CANCELLED' } }); // patient cancelled while the hosted page was open
    const rs = await Promise.all([...Array.from({ length: 4 }, () => send(cap(p, 'late-1'))), send(cap(p, 'late-2')), send(cap(p, 'late-3'))]); // same event 4x, plus two different event ids for the same charge
    expect(rs.every((r) => r.status === 200)).toBe(true);
    await flush();
    expect(await c.prisma.ledgerTx.count({ where: { idempotencyKey: `capture:${p.id}` } })).toBe(1);
    expect(await c.prisma.refund.count({ where: { paymentId: p.id } })).toBe(1);
    const after = await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: p.id } });
    expect(after.status).toBe('REFUNDED');
    expect(after.refundedMinor).toBe(p.amountMinor);
    expect(await balance(`HELD:${p.clinicId}`)).toBe(0);
    expect(await balance('REFUND_PAYABLE')).toBe(0);
    expect((await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id } })).depositStatus).toBe('REFUNDED');
    // a further replay changes nothing
    await send(cap(p, 'late-4')).expect(200);
    await flush();
    expect(await c.prisma.refund.count({ where: { paymentId: p.id } })).toBe(1);
  });

  it('delayed success after the clinic confirmation window closed (PENDING_CLINIC -> EXPIRED): same one-capture one-refund outcome', async () => {
    const id = await book();
    const co = await checkout(id);
    const p = await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: co.paymentId } });
    await c.prisma.bookingIntent.update({ where: { id }, data: { status: 'EXPIRED', failureCode: 'CONFIRM_TIMEOUT' } });
    await send(cap(p, 'exp-1')).expect(200);
    await flush();
    expect(await c.prisma.refund.count({ where: { paymentId: p.id } })).toBe(1);
    expect((await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('REFUNDED');
    expect(await c.prisma.auditLog.count({ where: { action: 'booking.payment_without_booking', resourceId: id } })).toBe(1);
  });

  it('success that arrives after the payment was locally failed (give-up poll) is still recorded: the money is real', async () => {
    const id = await book();
    const co = await checkout(id);
    await c.prisma.paymentIntent.update({ where: { id: co.paymentId }, data: { status: 'FAILED' } });
    const p = await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: co.paymentId } });
    await send(cap(p, 'after-fail')).expect(200);
    expect((await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('CAPTURED');
    expect(await c.prisma.ledgerTx.count({ where: { idempotencyKey: `capture:${p.id}` } })).toBe(1);
  });

  it('success that arrives after the authorisation was VOIDED is never dropped silently: it is ledgered once and surfaced to ops (defect fixed in this slice)', async () => {
    const id = await book();
    const co = await checkout(id);
    const p = await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: co.paymentId } });
    await c.prisma.paymentIntent.update({ where: { id: p.id }, data: { status: 'VOIDED', voidedAt: new Date() } });
    const r = await send(cap(p, 'after-void'));
    expect(r.status).toBe(200);
    const after = await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: p.id } });
    expect(await c.prisma.ledgerTx.count({ where: { idempotencyKey: `capture:${p.id}` } })).toBe(1);
    expect(after.status === 'CAPTURED' || after.status === 'REFUNDED').toBe(true);
    expect(await c.prisma.auditLog.count({ where: { resourceId: p.id, action: 'pay.capture_after_void' } })).toBe(1);
    await send(cap(p, 'after-void-2')).expect(200); // replay: still one ledger transaction
    expect(await c.prisma.ledgerTx.count({ where: { idempotencyKey: `capture:${p.id}` } })).toBe(1);
  });

  it('partial refund first, then the booking dies: only the remainder is refunded, never above the capture, in integer minor units', async () => {
    const id = await book();
    const co = await checkout(id);
    await c.http().post(`/api/v1/pay/fake-checkout/${co.paymentId}/complete`).send({ outcome: 'pay' }).expect(200);
    await flush();
    const pay = c.get(PayService);
    await pay.refund(co.paymentId, { reason: 'goodwill', amountMinor: 4000, idempotencyKey: 'part-1' });
    await c.prisma.bookingIntent.update({ where: { id }, data: { status: 'CANCELLED' } });
    const rf = await pay.refundForBooking(id, 'PATIENT_CANCELLED_REFUNDABLE');
    expect(rf?.amountMinor).toBe(11000);
    expect(await pay.refundForBooking(id, 'PATIENT_CANCELLED_REFUNDABLE')).toBeNull(); // retry of the same cancel: nothing left to refund, no second refund
    expect(await c.prisma.refund.count({ where: { paymentId: co.paymentId } })).toBe(2);
    await flush();
    const after = await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: co.paymentId } });
    expect(after.refundedMinor).toBe(15000);
    expect(after.status).toBe('REFUNDED');
    expect(Number.isInteger(after.refundedMinor)).toBe(true);
    expect(await balance(`HELD:${after.clinicId}`)).toBe(0);
  });

  it('concurrent refund requests for one payment cannot over-refund', async () => {
    const id = await book();
    const co = await checkout(id);
    await c.http().post(`/api/v1/pay/fake-checkout/${co.paymentId}/complete`).send({ outcome: 'pay' }).expect(200);
    const pay = c.get(PayService);
    const rs = await Promise.allSettled(Array.from({ length: 5 }, (_, i) => pay.refund(co.paymentId, { reason: 'race', amountMinor: 6000, idempotencyKey: `race-${i}` })));
    expect(rs.filter((r) => r.status === 'fulfilled')).toHaveLength(2); // 2 x 6000 fits in 15000; the third would be 18000
    await flush();
    expect((await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: co.paymentId } })).refundedMinor).toBe(12000);
  });
});
