import { createCtx, TestCtx } from './harness';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { PayOrderHandle, PayService } from '@kiorly/platform/pay/pay-public';

/**
 * DEFECT-24: a revenue-assurance fee payment is created and settled by the Pay owner (this service), so fake-checkout, intents, receipts, `me/payments` and `me/refunds` of that payment all answer here.
 * The marketplace (which keeps the fee state) is the only fake: `raFeeCapture.onCaptured` answers whether it applied the money to the fee.
 */
describe('DEFECT-24: revenue-assurance fee payment lives with the Pay owner', () => {
  let c: TestCtx; let handle: PayOrderHandle; let raFee: { calls: unknown[]; applied: boolean; fail: boolean; onCaptured(p: unknown): Promise<{ applied: boolean }> };
  const OLD = process.env.KX_PAY_ORCHESTRATION;
  beforeAll(async () => {
    process.env.KX_PAY_ORCHESTRATION = 'true';
    c = await createCtx();
    handle = c.get(PayOrderHandle);
    raFee = { calls: [], applied: true, fail: false, async onCaptured(p) { this.calls.push(p); if (this.fail) throw Object.assign(new Error('marketplace down'), { status: 503 }); return { applied: this.applied }; } };
    (handle as unknown as { raFee: unknown }).raFee = raFee;
  });
  afterAll(async () => { if (OLD === undefined) delete process.env.KX_PAY_ORCHESTRATION; else process.env.KX_PAY_ORCHESTRATION = OLD; await c.reset(); await c.close(); });
  beforeEach(async () => { await c.reset(); raFee.calls = []; raFee.applied = true; raFee.fail = false; });

  const open = (feeId = 'fee_t1', amountMinor = 3000) => handle.createOrderIntent({ orderRef: feeId, sub: 'sub_hospital', partnerId: `ra:${feeId}`, amountMinor, currency: 'EGP' });
  const net = async (account: string) => { const r = (await c.prisma.ledgerEntry.aggregate({ where: { account }, _sum: { debitMinor: true, creditMinor: true } }))._sum; return (r.creditMinor ?? 0) - (r.debitMinor ?? 0); };
  const complete = (id: string) => c.http().post(`/api/v1/pay/fake-checkout/${id}/complete`).send({ outcome: 'pay' }).expect(200);
  const flush = () => c.get(OutboxService).processBatch();

  it('checkout is a SURGICAL_FEE order intent owned here, replay-safe, with a fake-checkout page and intent that answer', async () => {
    const a = await open(); const b = await open();
    expect(a).toMatchObject({ status: 'CREATED', amountMinor: 3000, currency: 'EGP', purpose: 'SURGICAL_FEE', orderRef: 'fee_t1' });
    expect(a.checkoutUrl).toContain(`/pay/fake-checkout/${a.id}`);
    expect(b.id).toBe(a.id); // one open checkout per fee
    expect(await c.prisma.paymentIntent.count({ where: { orderRef: 'fee_t1', purpose: 'SURGICAL_FEE' } })).toBe(1);
    expect(await handle.getIntent(a.id)).toMatchObject({ id: a.id, status: 'CREATED', amountMinor: 3000 });
    expect(await handle.getIntent('pay_none')).toBeNull();
    await c.http().get(`/api/v1/pay/fake-checkout/${a.id}`).expect(200);
    await expect(handle.createOrderIntent({ orderRef: 'ph_1', sub: 's', partnerId: 'ph:1', amountMinor: 100, currency: 'EGP' })).rejects.toMatchObject({ response: { code: 'PAY_ORDER_NOT_FEE' } });
  });

  it('a captured fee payment is reported to the marketplace and, once applied, moves held funds to fee revenue exactly once', async () => {
    const a = await open();
    expect([await net('SURGICAL_SERVICE_FEES'), await net('HELD:ra:fee_t1')]).toEqual([0, 0]);
    await complete(a.id); await flush();
    expect(raFee.calls).toEqual([{ paymentId: a.id, orderRef: 'fee_t1', amountMinor: 3000 }]);
    expect((await handle.getIntent(a.id))!.status).toBe('CAPTURED');
    expect([await net('SURGICAL_SERVICE_FEES'), await net('HELD:ra:fee_t1')]).toEqual([3000, 0]);
    expect(await c.prisma.ledgerTx.count({ where: { idempotencyKey: `ra-fee:fee_t1:${a.id}` } })).toBe(1);
    // a second delivery of the same capture (outbox replay) changes nothing
    expect(await handle.postFeeReceived({ feeId: 'fee_t1', paymentId: a.id, amountMinor: 3000 })).toMatchObject({ posted: false });
    expect(await net('SURGICAL_SERVICE_FEES')).toBe(3000);
  });

  it('a fee the marketplace did not apply (waived, reversed, settled) keeps the money held; nothing is forced into revenue', async () => {
    raFee.applied = false;
    const a = await open('fee_t2', 5000);
    await complete(a.id); await flush();
    expect(raFee.calls).toHaveLength(1);
    expect([await net('SURGICAL_SERVICE_FEES'), await net('HELD:ra:fee_t2')]).toEqual([0, 5000]);
  });

  it('an unreachable marketplace never drops the capture: the row stays queued and a later delivery posts the legs once', async () => {
    raFee.fail = true;
    const a = await open('fee_t3', 2000);
    await complete(a.id); await flush();
    expect(raFee.calls.length).toBeGreaterThan(0);
    expect(await net('SURGICAL_SERVICE_FEES')).toBe(0);
    const row = (await c.get(OutboxService).list({ type: 'pay.order_captured' }))[0];
    expect(row).toBeDefined(); expect(row.status).not.toBe('DONE');
    raFee.fail = false; // the marketplace is back: the same handler the outbox runs
    await c.prisma.outboxEvent.updateMany({ where: { type: 'pay.order_captured' }, data: { status: 'PENDING', nextAttemptAt: new Date(0) } });
    await flush();
    expect(await net('SURGICAL_SERVICE_FEES')).toBe(2000);
  });

  it('postFeeReceived only posts a captured payment of this fee for this amount; reversal reverses the legs once and only fee postings', async () => {
    const a = await open('fee_t4', 4000);
    await expect(handle.postFeeReceived({ feeId: 'fee_t4', paymentId: a.id, amountMinor: 4000 })).rejects.toMatchObject({ response: { code: 'RA_PAYMENT_NOT_FOR_FEE' } }); // not captured yet
    await complete(a.id); await flush();
    await expect(handle.postFeeReceived({ feeId: 'fee_other', paymentId: a.id, amountMinor: 4000 })).rejects.toMatchObject({ response: { code: 'RA_PAYMENT_NOT_FOR_FEE' } });
    await expect(handle.postFeeReceived({ feeId: 'fee_t4', paymentId: a.id, amountMinor: 3999 })).rejects.toMatchObject({ response: { code: 'RA_PAYMENT_MISMATCH' } });
    expect(await net('SURGICAL_SERVICE_FEES')).toBe(4000);
    expect(await handle.reverseFeeLedger({ ledgerKey: `ra-fee:fee_t4:${a.id}`, reason: 'synthetic reversal' })).toEqual({ reversed: true });
    expect(await handle.reverseFeeLedger({ ledgerKey: `ra-fee:fee_t4:${a.id}` })).toEqual({ reversed: false });
    expect([await net('SURGICAL_SERVICE_FEES'), await net('HELD:ra:fee_t4')]).toEqual([0, 4000]);
    await expect(handle.reverseFeeLedger({ ledgerKey: `capture:${a.id}` })).rejects.toMatchObject({ response: { code: 'PAY_ORDER_NOT_FEE' } });
  });

  it('the owner serves the patient routes for the payment: me/payments, me/refunds and the receipt, each scoped to its payer', async () => {
    const a = await open('fee_t5', 3000); await complete(a.id); await flush();
    const me = await c.as('sub_hospital'); const other = await c.as('sub_other');
    expect((await c.http().get(`/api/v1/me/payments/${a.id}`).set(me).expect(200)).body).toMatchObject({ id: a.id, amount: { amountMinor: 3000, currency: 'EGP' }, state: expect.any(String) });
    await c.http().get(`/api/v1/me/payments/${a.id}`).set(other).expect(404);
    const pdf = await c.http().get(`/api/v1/pay/intents/${a.id}/receipt.pdf`).set(me).buffer(true).parse((res, cb) => { const d: Buffer[] = []; res.on('data', (x: Buffer) => d.push(x)); res.on('end', () => cb(null, Buffer.concat(d))); }).expect(200);
    expect(pdf.headers['content-type']).toContain('application/pdf'); expect(pdf.headers['content-disposition']).toContain(`kiorly-receipt-${a.id}.pdf`); expect(Buffer.from(pdf.body).subarray(0, 4).toString()).toBe('%PDF');
    await c.http().get(`/api/v1/pay/intents/${a.id}/receipt.pdf`).set(other).expect(404);
    expect((await c.http().get('/api/v1/me/refunds').set(me).expect(200)).body.refunds).toEqual([]);
    const r = await c.get(PayService).refund(a.id, { reason: 'synthetic service reversal', idempotencyKey: `refund-order:${a.id}:synthetic` });
    const list = (await c.http().get('/api/v1/me/refunds').set(me).expect(200)).body.refunds;
    expect(list).toHaveLength(1); expect(list[0]).toMatchObject({ id: r.id, paymentId: a.id, amountMinor: 3000, currency: 'EGP' });
    expect((await c.http().get('/api/v1/me/refunds').set(other).expect(200)).body.refunds).toEqual([]);
    expect((await c.http().get('/api/v1/me/saved-methods').set(me).expect(200)).body).toEqual({ savedMethods: [] });
  });
});
