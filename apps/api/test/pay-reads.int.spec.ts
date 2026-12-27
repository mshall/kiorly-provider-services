import { createCtx, TestCtx } from './harness';
import { PayReadsHandle } from '@kiorly/platform/pay/pay-public';
import { SVC } from '@kiorly/platform/common/ports/service-handles';

/**
 * AH-C1 P1: the marketplace payment readers (care-hub, continuity, referral, payment-signals, passport-finance) read payments through SVC.payReads, served here by the Pay owner.
 * Real Postgres, real tables: subject scoping, paging, the refund and dispute count, and claimSub under concurrent duplicate calls.
 */
describe('AH-C1 P1: payReads is the single implementation of payment reads and claimSub', () => {
  let c: TestCtx; let h: PayReadsHandle;
  beforeAll(async () => { c = await createCtx(); h = c.get(PayReadsHandle); });
  afterAll(async () => { await c.reset(); await c.close(); });
  beforeEach(async () => { await c.reset(); });

  const mk = (id: string, o: Record<string, unknown> = {}) => c.prisma.paymentIntent.create({ data: { id, sub: 'sub_a', clinicId: 'cl_1', amountMinor: 5000, currency: 'EGP', psp: 'paymob', pspRef: `fake_${id}`, status: 'CAPTURED', capturedAt: new Date(), ...o } as never });

  it('is bound as SVC.payReads to the one handle, so the signed port serves exactly this implementation', () => {
    expect(c.get(SVC.payReads as never)).toBe(h);
  });

  it('lists only the asked subject with refunds, in pages, and hands out facts without PSP data', async () => {
    for (let n = 0; n < 5; n++) await mk(`pay_p${n}`, { createdAt: new Date(Date.UTC(2026, 11, 1, 10, n)) });
    await mk('pay_other', { sub: 'sub_b' });
    await mk('pay_ref', { status: 'PARTIALLY_REFUNDED', refundedMinor: 2000, createdAt: new Date(Date.UTC(2026, 11, 2)) });
    await c.prisma.refund.create({ data: { id: 'rf_1', paymentId: 'pay_ref', amountMinor: 2000, reason: 'patient request', status: 'SETTLED', idempotencyKey: 'rf-key-1', settledAt: new Date() } as never });
    const p1 = await h.listBySubject({ sub: 'sub_a', limit: 3 });
    expect(p1.items.map((x) => x.id)).toEqual(['pay_ref', 'pay_p4', 'pay_p3']); expect(p1.nextBefore).toBeTruthy();
    expect(p1.items[0]).toMatchObject({ refundedMinor: 2000, refunds: [{ id: 'rf_1', paymentId: 'pay_ref', amountMinor: 2000, status: 'SETTLED' }] });
    const p2 = await h.listBySubject({ sub: 'sub_a', limit: 3, before: p1.nextBefore! });
    expect(p2.items.map((x) => x.id)).toEqual(['pay_p2', 'pay_p1', 'pay_p0']); expect(p2.nextBefore).toBeNull();
    const all = JSON.stringify([p1, p2]); expect(all).not.toContain('sub_b'); expect(all).not.toContain('fake_'); expect(all).not.toContain('patient request');
    expect((await h.getByIds({ ids: ['pay_p0', 'pay_other'], sub: 'sub_a' })).items.map((x) => x.id)).toEqual(['pay_p0']);
  });

  it('counts refunded, partly refunded and open or lost disputed payments of one booking', async () => {
    await mk('pay_b1', { bookingId: 'bk_1', status: 'REFUNDED', refundedMinor: 5000 });
    await mk('pay_b2', { bookingId: 'bk_1', disputeState: 'LOST' });
    await mk('pay_b3', { bookingId: 'bk_1', disputeState: 'WON' });
    await mk('pay_b4', { bookingId: 'bk_2', status: 'REFUNDED', refundedMinor: 5000 });
    expect(await h.countRefundedByBooking({ bookingId: 'bk_1' })).toEqual({ count: 2 });
  });

  it('claimSub: concurrent duplicates claim once; the payment, its amount and status are untouched; another subject is never overwritten', async () => {
    await mk('pay_c1', { sub: null, bookingId: 'bk_c' });
    const r = await Promise.all(Array.from({ length: 6 }, () => h.claimSub({ intentId: 'pay_c1', sub: 'sub_a', bookingId: 'bk_c' })));
    expect(r.filter((x) => x.claimed)).toHaveLength(1); expect(r.filter((x) => x.already)).toHaveLength(5);
    expect(await c.prisma.paymentIntent.findUnique({ where: { id: 'pay_c1' } })).toMatchObject({ sub: 'sub_a', amountMinor: 5000, status: 'CAPTURED', refundedMinor: 0 });
    expect(await c.prisma.paymentIntent.count()).toBe(1); expect(await c.prisma.refund.count()).toBe(0);
    await expect(h.claimSub({ intentId: 'pay_c1', sub: 'sub_b', bookingId: 'bk_c' })).rejects.toMatchObject({ response: { code: 'PAY_CLAIM_CONFLICT' } });
    expect((await c.prisma.paymentIntent.findUnique({ where: { id: 'pay_c1' } }))!.sub).toBe('sub_a');
    await expect(h.claimSub({ intentId: 'pay_missing', sub: 'sub_a' })).rejects.toMatchObject({ response: { code: 'PAY_CLAIM_NOT_FOUND' } });
  });
});
