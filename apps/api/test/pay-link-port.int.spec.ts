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
  // W342: the link row remembers its payer (PayLinkIssue.payerSub); the same guards hold when the payment row is missing (a crash between the two inserts). Real Postgres, synthetic ids.
  describe('PayLinkIssue.payerSub (W342)', () => {
    const rowOf = (id: string) => c.prisma.payLinkIssue.findUniqueOrThrow({ where: { id } });
    const auditOf = (action: string) => c.prisma.auditLog.findMany({ where: { action } });

    it('writes the payer on the link row with the key, null for a link without a payer, and the audit trail holds a one-way reference only', async () => {
      const a = await order.createPaymentLink(req());
      expect((await rowOf(a.id)).payerSub).toBe('sub_a');
      const b = await order.createPaymentLink(req({ payer: undefined, exclusive: false, idempotencyKey: 'pf:pl_2:1:none:0', subject: { type: 'PASSPORT_INSTALLMENT', id: 'pl_2:1' } }));
      expect((await rowOf(b.id)).payerSub).toBeNull();
      const bound = await auditOf('pay.link_payer_bound');
      expect(bound).toHaveLength(1); expect(bound[0]).toMatchObject({ resource: 'PayLinkIssue', resourceId: a.id });
      expect(JSON.stringify(bound)).not.toContain('sub_a');
    });

    it('twenty concurrent identical requests: one link, one stored payer, one payer-bound audit row', async () => {
      const all = await Promise.all(Array.from({ length: 20 }, () => order.createPaymentLink(req())));
      expect(new Set(all.map((x) => x.id)).size).toBe(1);
      const rows = await c.prisma.payLinkIssue.findMany();
      expect(rows).toHaveLength(1); expect(rows[0].payerSub).toBe('sub_a');
      expect(await auditOf('pay.link_payer_bound')).toHaveLength(1);
    });

    it('LINK_PAYER_CONFLICT comes from the link alone: the first payer\'s payment row is gone, another payer is still refused, audited, and nothing is created', async () => {
      const a = await order.createPaymentLink(req());
      await c.prisma.paymentIntent.delete({ where: { id: a.intentId! } });
      await expect(order.createPaymentLink(req({ payer: { sub: 'sub_b' }, idempotencyKey: 'pf:pl_1:1:hb:0' }))).rejects.toMatchObject({ response: { code: 'LINK_PAYER_CONFLICT' } });
      expect(await c.prisma.payLinkIssue.count()).toBe(1); expect(await c.prisma.paymentIntent.count()).toBe(0);
      const refused = await auditOf('pay.link_payer_conflict');
      expect(refused).toHaveLength(1); expect(refused[0].resourceId).toBe(a.id); expect(JSON.stringify(refused)).not.toContain('sub_b');
    });

    it('replay of the key by another payer is refused at the link (no payment is created for them); the first payer\'s retry completes the missing payment under the same link', async () => {
      const a = await order.createPaymentLink(req());
      await c.prisma.paymentIntent.delete({ where: { id: a.intentId! } });
      await expect(order.createPaymentLink(req({ payer: { sub: 'sub_b' } }))).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } });
      expect(await c.prisma.paymentIntent.count()).toBe(0);
      const again = await order.createPaymentLink(req());
      expect(again).toMatchObject({ id: a.id, replayed: true });
      expect((await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: again.intentId! } })).sub).toBe('sub_a');
    });

    it('tenant scoped: another organisation\'s open link for the same subject id is not a conflict', async () => {
      await c.prisma.payLinkIssue.create({ data: { id: 'lnk_other_org', context: 'OTHER', subjectId: 'pl_1:1', organisationId: 'org_2', amountMinor: 100, currency: 'EGP', expiresAt: new Date(Date.now() + 86_400_000), createdBy: 'test', product: 'kiorly-clinic', subjectType: 'PASSPORT_INSTALLMENT', payerSub: 'sub_x' } });
      const r = await order.createPaymentLink(req());
      expect(r.replayed).toBe(false); expect((await rowOf(r.id)).payerSub).toBe('sub_a');
    });
  });
});
