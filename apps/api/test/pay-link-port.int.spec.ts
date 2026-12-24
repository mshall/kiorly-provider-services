import { createCtx, TestCtx } from './harness';
import { baseDoc } from './pay-orchestration-fixtures';
import { PayControlPlaneService } from '@kiorly/platform/pay/orchestration/pay-control-plane.service';
import { PayOrderHandle, PayReadsHandle } from '@kiorly/platform/pay/pay-public';
import { SVC } from '@kiorly/platform/common/ports/service-handles';

/**
 * AH-C1 PR-3: the provider (Pay owner) serves the instalment payment link over SVC.payOrder and lists a business reference over SVC.payReads. Real Postgres, real tables, sandbox adapters, synthetic data.
 * The payment and its payer are created in the owner in one insert; a retry never makes a second link; another payer never gets the first payer's link.
 */
describe('AH-C1 PR-3: payment links of an instalment are created by the Pay owner', () => {
  let c: TestCtx; let order: PayOrderHandle; let reads: PayReadsHandle;
  beforeAll(async () => { process.env.KX_PAY_ORCHESTRATION = 'true'; c = await createCtx(); order = c.get(SVC.payOrder as never); reads = c.get(PayReadsHandle); });
  afterAll(async () => { delete process.env.KX_PAY_ORCHESTRATION; await c.reset(); await c.close(); });
  beforeEach(async () => {
    process.env.KX_PAY_ORCHESTRATION = 'true'; await c.reset();
    // the Pay control plane document is the marketplace's versioned config (not reachable in this service alone): the owner reads it through its port, here a fixed synthetic document
    jest.spyOn(c.get(PayControlPlaneService), 'inForce').mockResolvedValue({ doc: baseDoc(), version: 1, versionId: 'v1', source: 'ACTIVE' } as never);
  });

  const req = (o: Record<string, unknown> = {}) => ({ product: 'kiorly-clinic', tenantRef: 'org_1', subject: { type: 'PASSPORT_INSTALLMENT', id: 'pl_1:1' }, amountMinor: 33_334, currency: 'EGP', idempotencyKey: 'pf:pl_1:1:ha:0', payer: { sub: 'sub_a' }, exclusive: true, ...o });

  it('is bound as SVC.payOrder to the one handle that serves the port', () => { expect(c.get(SVC.payOrder as never)).toBe(order); });

  it('creates the link and its payment with the payer in one insert; a retry is the same link; the payer is on the payment in the database', async () => {
    const a = await order.createPaymentLink(req());
    expect(a).toMatchObject({ status: 'ACTIVE', replayed: false, payer: { sub: 'sub_a', state: 'BOUND' } });
    const row = await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: a.intentId! } });
    expect(row).toMatchObject({ sub: 'sub_a', amountMinor: 33_334, status: 'CREATED' });
    const again = await order.createPaymentLink(req());
    expect(again).toMatchObject({ id: a.id, intentId: a.intentId, replayed: true });
    expect(await c.prisma.payLinkIssue.count()).toBe(1); expect(await c.prisma.paymentIntent.count()).toBe(1);
  });

  it('twenty concurrent identical requests open one link and one payment', async () => {
    const all = await Promise.all(Array.from({ length: 20 }, () => order.createPaymentLink(req())));
    expect(new Set(all.map((x) => x.id)).size).toBe(1);
    expect(await c.prisma.payLinkIssue.count()).toBe(1); expect(await c.prisma.paymentIntent.count()).toBe(1);
  });

  it('another payer is refused while the first payer\'s payment is open, never gets that link, and never overwrites the payer', async () => {
    const a = await order.createPaymentLink(req());
    await expect(order.createPaymentLink(req({ payer: { sub: 'sub_b' }, idempotencyKey: 'pf:pl_1:1:hb:0' }))).rejects.toMatchObject({ response: { code: 'LINK_PAYER_CONFLICT' } });
    expect((await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: a.intentId! } })).sub).toBe('sub_a');
    expect(await c.prisma.paymentIntent.count()).toBe(1);
    await expect(order.createPaymentLink(req({ payer: { sub: 'sub_b' } }))).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } }); // the first payer's key is not another payer's
    await order.cancelPaymentLink({ id: a.id, product: 'kiorly-clinic', tenantRef: 'org_1' });
    const b = await order.createPaymentLink(req({ payer: { sub: 'sub_b' }, idempotencyKey: 'pf:pl_1:1:hb:1' }));
    expect(b.id).not.toBe(a.id); expect((await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: b.intentId! } })).sub).toBe('sub_b');
  });

  it('only an instalment can be issued through the port, and a link is never another tenant\'s', async () => {
    await expect(order.createPaymentLink(req({ subject: { type: 'BOOKING', id: 'b1' } }))).rejects.toMatchObject({ response: { code: 'PAY_ORDER_SUBJECT_NOT_ALLOWED' } });
    const a = await order.createPaymentLink(req());
    await expect(order.getPaymentLink({ id: a.id, product: 'kiorly-clinic', tenantRef: 'org_2' })).rejects.toMatchObject({ response: { code: 'LINK_NOT_FOUND' } });
  });

  it('listBySubjectRef shows what the owner holds for the instalment: the link, its payment, and an unknown id is not in `known`', async () => {
    const a = await order.createPaymentLink(req());
    const r = await reads.listBySubjectRef({ type: 'PASSPORT_INSTALLMENT', id: 'pl_1:1', product: 'kiorly-clinic', tenantRef: 'org_1' });
    expect(r.links).toEqual([expect.objectContaining({ id: a.id, status: 'ACTIVE' })]);
    expect(r.payments.map((p) => p.id)).toEqual([a.intentId]);
    expect((await reads.listBySubjectRef({ type: 'PASSPORT_INSTALLMENT', id: 'pl_1:1', product: 'kiorly-clinic', tenantRef: 'org_2' })).payments).toEqual([]);
    const got = await reads.getByIds({ ids: [a.intentId!, 'pay_missing'] });
    expect(got.known).toEqual([a.intentId]);
  });
});
