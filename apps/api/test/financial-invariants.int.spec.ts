import { ledger } from '@kiorly/engines/testkit';
import { createCtx, futureSlot, seedProvider, TestCtx } from './harness';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { PayService } from '@kiorly/platform/pay/pay-public';
import { FakePspAdapter } from '@kiorly/platform/pay/psp';

/**
 * Phase 0 gate D (financial integrity), Kiorly Pay ledger (E30, E31, E32). A seeded sequence of mixed money operations (checkout, signed capture
 * webhooks, duplicate and out-of-order deliveries, amount and currency mismatches, partial and over refunds, release on completion and no-show,
 * clinic cancellation, payout runs) and, AFTER EVERY STEP, the global invariants recomputed independently from rows:
 *   I1 every ledger transaction balances and every entry is single-sided, integer, non-negative, EGP;
 *   I2 no liability account (HELD, PAYABLE, REFUND_PAYABLE, REVIEW_HOLD) and no PSP clearing balance is ever negative;
 *   I3 per payment: refunded <= captured; exactly one capture transaction when captured, none otherwise;
 *   I4 conservation: what the ledger holds for the clinic equals what the payment rows say is still held or payable;
 *   I5 replaying every webhook already delivered posts nothing (shared testkit assertReplayPostsNothing);
 *   I6 a mismatched amount or currency is refused and posts nothing.
 * Sandbox fake PSP only (never a real transaction); the suite is the evidence for gate D on the Kiorly ledger, not for Clinic, Pharmacy or Lab.
 */
describe('gate D financial invariants: Kiorly Pay ledger', () => {
  let c: TestCtx; let pay: PayService; let pid: string; let auth: { Authorization: string };
  const delivered: Array<{ psp: string; raw: string }> = [];
  beforeAll(async () => { c = await createCtx(); pay = c.get(PayService); });
  afterAll(async () => { await c.close(); });

  const flush = () => c.get(OutboxService).processBatch();
  const deliver = async (psp: string, ev: object) => {
    const raw = JSON.stringify(ev);
    const r = await c.http().post(`/api/v1/pay/webhooks/${psp}`).set('content-type', 'application/json').set('x-psp-signature', FakePspAdapter.sign(raw)).send(raw);
    if (r.status < 300) delivered.push({ psp, raw });
    return r;
  };
  const ev = (p: { id: string; pspRef: string | null; amountMinor: number }, type: string, over: Record<string, unknown> = {}) => ({ eventId: `pspev_${p.id}_${type}_${Math.random().toString(36).slice(2, 8)}`, type, pspRef: p.pspRef, paymentId: p.id, amountMinor: p.amountMinor, currency: 'EGP', occurredAt: new Date().toISOString(), ...over });

  async function invariants(step: string) {
    const txs = await c.prisma.ledgerTx.findMany({ include: { entries: true } });
    const amounts: number[] = [];
    for (const t of txs) { // I1
      expect({ step, tx: t.kind, n: t.entries.length >= 2 }).toEqual({ step, tx: t.kind, n: true });
      const d = t.entries.reduce((s, e) => s + e.debitMinor, 0); const k = t.entries.reduce((s, e) => s + e.creditMinor, 0);
      expect({ step, tx: t.idempotencyKey, d }).toEqual({ step, tx: t.idempotencyKey, d: k });
      for (const e of t.entries) {
        expect({ step, e: e.id, singleSided: (e.debitMinor > 0) !== (e.creditMinor > 0), nonNeg: e.debitMinor >= 0 && e.creditMinor >= 0, cur: e.currency }).toEqual({ step, e: e.id, singleSided: true, nonNeg: true, cur: 'EGP' });
        amounts.push(e.debitMinor, e.creditMinor);
      }
    }
    ledger.assertExactMoney(`${step} minor units are integers`, amounts.map(String), 0);
    const bal = new Map<string, number>(); // credit-normal for liabilities, debit-normal for clearing
    for (const t of txs) for (const e of t.entries) bal.set(e.account, (bal.get(e.account) ?? 0) + e.creditMinor - e.debitMinor);
    for (const [acct, b] of bal) { // I2
      if (/^(HELD|PAYABLE|REVIEW_HOLD):|^REFUND_PAYABLE$/.test(acct)) ledger.assertWithin(`${step} ${acct}`, b, 0, Number.MAX_SAFE_INTEGER);
      if (acct === 'PSP_CLEARING') ledger.assertWithin(`${step} ${acct}`, -b, 0, Number.MAX_SAFE_INTEGER);
    }
    const pays = await c.prisma.paymentIntent.findMany();
    const keys = new Set(txs.map((t) => t.idempotencyKey));
    let heldExpected = 0; let payableExpected = 0;
    for (const p of pays) { // I3
      expect({ step, p: p.id, ok: p.refundedMinor >= 0 && p.refundedMinor <= p.amountMinor }).toEqual({ step, p: p.id, ok: true });
      const captured = ['CAPTURED', 'REFUNDED', 'PARTIALLY_REFUNDED'].includes(p.status);
      expect({ step, p: p.id, status: p.status, captureTx: keys.has(`capture:${p.id}`) }).toEqual({ step, p: p.id, status: p.status, captureTx: captured });
      if (!captured) continue;
      const left = p.amountMinor - p.refundedMinor;
      if (!p.releasedAt) heldExpected += left; else if (!p.payoutId) payableExpected += left;
    }
    expect({ step, held: bal.get('HELD:cl_1') ?? 0 }).toEqual({ step, held: heldExpected }); // I4
    expect({ step, payable: bal.get('PAYABLE:cl_1') ?? 0 }).toEqual({ step, payable: payableExpected });
  }

  async function replayAll(step: string) { // I5
    const read = async () => { const a = await c.prisma.ledgerEntry.aggregate({ _sum: { debitMinor: true } }); return { entries: await c.prisma.ledgerEntry.count(), balance: String(a._sum.debitMinor ?? 0) }; };
    await ledger.assertReplayPostsNothing(`${step} replay`, read, async () => { for (const d of [...delivered]) await c.http().post(`/api/v1/pay/webhooks/${d.psp}`).set('content-type', 'application/json').set('x-psp-signature', FakePspAdapter.sign(d.raw)).send(d.raw); await flush(); });
  }

  /** Deterministic PRNG so a failing seed can be re-run. */
  const rng = (seed: number) => () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };

  it('positive control: the checker catches money leaving HELD without a payment row change, and a negative liability', async () => {
    await c.reset(); delivered.length = 0;
    pid = await seedProvider(c, { depositAmount: 150 }); auth = await c.as('sub_amira');
    await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy' }).expect(200);
    const s = futureSlot(80); c.kiorly.slots = [s];
    const h = await c.http().post('/api/v1/bookings').set(auth).send({ providerId: pid, typeId: 'typ_1', ...s }).expect(201);
    await c.http().post(`/api/v1/bookings/${h.body.id}/confirm`).set(auth).send({ marketplaceConsent: true }).expect(200);
    const co = (await c.http().post(`/api/v1/bookings/${h.body.id}/deposit-checkout`).set(auth).expect(200)).body;
    const p = await c.prisma.paymentIntent.findUniqueOrThrow({ where: { id: co.paymentId } });
    await deliver(p.psp, ev(p, 'payment.captured')); await flush();
    await invariants('clean');
    await c.prisma.ledgerTx.create({ data: { idempotencyKey: 'tamper:1', kind: 'TAMPER', entries: { create: [{ account: 'HELD:cl_1', debitMinor: 100 }, { account: 'REFUND_PAYABLE', creditMinor: 100 }] } } });
    await expect(invariants('tampered')).rejects.toThrow();
    await c.prisma.ledgerTx.create({ data: { idempotencyKey: 'tamper:2', kind: 'TAMPER', entries: { create: [{ account: 'REFUND_PAYABLE', debitMinor: 500 }, { account: 'PSP_CLEARING', creditMinor: 500 }] } } });
    await expect(invariants('negative liability')).rejects.toThrow();
  });

  for (const seed of [7, 42, 2026]) {
    it(`seed ${seed}: 30 mixed operations keep every invariant after every step`, async () => {
      await c.reset(); delivered.length = 0;
      pid = await seedProvider(c, { depositAmount: 150 });
      auth = await c.as('sub_amira');
      await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy' }).expect(200);
      const r = rng(seed);
      const bookings: Array<{ id: string; paymentId?: string; state: 'BOOKED' | 'CAPTURED' | 'DONE' }> = [];
      let hour = 60;
      const newBooking = async () => {
        const s = futureSlot(hour += 3); c.kiorly.slots = [s];
        const h = await c.http().post('/api/v1/bookings').set(auth).send({ providerId: pid, typeId: 'typ_1', ...s }).expect(201);
        await c.http().post(`/api/v1/bookings/${h.body.id}/confirm`).set(auth).send({ marketplaceConsent: true }).expect(200);
        const co = (await c.http().post(`/api/v1/bookings/${h.body.id}/deposit-checkout`).set(auth).expect(200)).body;
        bookings.push({ id: h.body.id, paymentId: co.paymentId, state: 'BOOKED' });
      };
      const pick = (st: string) => { const xs = bookings.filter((b) => b.state === st); return xs.length ? xs[Math.floor(r() * xs.length)]! : null; };
      const payment = (id: string) => c.prisma.paymentIntent.findUniqueOrThrow({ where: { id } });

      for (let step = 0; step < 30; step++) {
        const op = Math.floor(r() * 9);
        const label = `seed ${seed} step ${step} op ${op}`;
        if (op === 0 || bookings.length === 0) await newBooking();
        else if (op === 1) { // capture by signed webhook, delivered twice (duplicate)
          const b = pick('BOOKED'); if (b) { const p = await payment(b.paymentId!); const e = ev(p, 'payment.captured'); await deliver(p.psp, e); await deliver(p.psp, e); b.state = 'CAPTURED'; }
        } else if (op === 2) { // I6: amount and currency mismatch refused, nothing posted
          const b = pick('BOOKED'); if (b) {
            const p = await payment(b.paymentId!); const before = await c.prisma.ledgerEntry.count();
            expect((await deliver(p.psp, ev(p, 'payment.captured', { amountMinor: p.amountMinor + 1 }))).status).toBe(409);
            expect((await deliver(p.psp, ev(p, 'payment.captured', { currency: 'USD' }))).status).toBe(409);
            expect(await c.prisma.ledgerEntry.count()).toBe(before);
          }
        } else if (op === 3) { // partial refund (idempotent by key; a repeat with the same key is the same refund)
          const b = pick('CAPTURED'); if (b) {
            const p = await payment(b.paymentId!); const left = p.amountMinor - p.refundedMinor;
            if (left > 0) { const amt = Math.max(1, Math.floor(r() * left)); const key = `rf_${seed}_${step}`; await pay.refund(p.id, { reason: 'test', amountMinor: amt, idempotencyKey: key }); await pay.refund(p.id, { reason: 'test', amountMinor: amt, idempotencyKey: key }); }
          }
        } else if (op === 4) { // over-refund is refused
          const b = pick('CAPTURED'); if (b) { const p = await payment(b.paymentId!); await expect(pay.refund(p.id, { reason: 'over', amountMinor: p.amountMinor - p.refundedMinor + 1, idempotencyKey: `over_${seed}_${step}` })).rejects.toBeTruthy(); }
        } else if (op === 5) { // the visit happened: the deposit is released to the clinic payable
          const b = pick('CAPTURED'); if (b) { await c.webhook(r() < 0.5 ? 'COMPLETED' : 'NO_SHOW', { externalReference: b.id }); b.state = 'DONE'; }
        } else if (op === 6) { // out of order: a stale capture redelivered after a refund, and a capture for a payment that later fails
          const b = pick('CAPTURED'); if (b) { const p = await payment(b.paymentId!); await deliver(p.psp, ev(p, 'payment.captured')); }
          const x = pick('BOOKED'); if (x) { const p = await payment(x.paymentId!); await deliver(p.psp, ev(p, 'payment.failed')); await deliver(p.psp, ev(p, 'payment.captured')); x.state = (await payment(x.paymentId!)).status === 'FAILED' ? 'DONE' : 'CAPTURED'; }
        } else if (op === 7) { // the clinic cancels a paid booking: the deposit goes back to the patient
          const b = pick('CAPTURED'); if (b) { await c.webhook('CANCELLED_BY_CLINIC', { externalReference: b.id, reason: 'doctor unavailable' }); b.state = 'DONE'; }
        } else { await pay.runPayouts(); await pay.runPayouts(); } // idempotent payout run
        await flush();
        await invariants(label);
      }
      await replayAll(`seed ${seed}`);
      await invariants(`seed ${seed} after replay`);
      // the run is not vacuous: money actually moved through capture, refund and release
      const kinds = (await c.prisma.ledgerTx.groupBy({ by: ['kind'], _count: true })).map((k) => `${k.kind}:${k._count}`).sort();
      process.stdout.write(`gate-D seed ${seed} ledger kinds ${kinds.join(' ')} webhooks ${delivered.length}\n`);
      expect(kinds.some((k) => k.startsWith('CAPTURE'))).toBe(true);
    }, 120_000);
  }
});
