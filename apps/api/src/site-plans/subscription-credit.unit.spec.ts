import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BILLING_INTERVALS, CREDIT_CASH_WITHDRAWAL_ALLOWED, CREDIT_KIND, CREDIT_LEDGER_ONLY, CREDIT_POLICY_VERSION, CREDIT_ROUNDING,
  MAX_CREDIT_MINOR, SubscriptionCreditError, calculateDowngradeCredit, roundHalfUpRatio,
  type DowngradeCreditInput,
} from './subscription-credit-policy';
import {
  SubscriptionCreditLedger, refuseSubscriptionCreditCashWithdrawal,
  type PostDowngradeCreditRequest, type SubscriptionCreditLedgerRecord, type SubscriptionCreditStore,
} from './subscription-credit-ledger';
import { PrismaSubscriptionCreditStore, SubscriptionCreditService } from './subscription-credit.service';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';

const JAN_START = '2027-01-01T00:00:00.000Z';
const JAN_END = '2027-01-31T00:00:00.000Z'; // 30 days = 2,592,000,000 ms
const JAN_HALF = '2027-01-16T00:00:00.000Z'; // 15 days remain = 1,296,000,000 ms
const JAN_TEN_LEFT = '2027-01-21T00:00:00.000Z'; // 10 days remain
const NOW = new Date('2026-12-19T10:00:00.000Z');

const monthly = (overrides: Partial<DowngradeCreditInput> = {}): DowngradeCreditInput => ({
  subscriptionId: 'sub_0001',
  fromPlanId: 'clinic_pro',
  toPlanId: 'clinic_lite',
  periodInterval: 'MONTHLY',
  targetPlanInterval: 'MONTHLY',
  currency: 'EGP',
  periodStart: JAN_START,
  periodEnd: JAN_END,
  effectiveAt: JAN_HALF,
  paidMinor: 100_000,
  fromPlanPriceMinor: 100_000,
  toPlanPriceMinor: 50_000,
  ...overrides,
});

const codeOf = (fn: () => unknown): string | undefined => {
  try { fn(); return undefined; } catch (error) { return error instanceof SubscriptionCreditError ? error.code : `unexpected:${String(error)}`; }
};
const asyncCodeOf = async (fn: () => Promise<unknown>): Promise<string | undefined> => {
  try { await fn(); return undefined; } catch (error) { return error instanceof SubscriptionCreditError ? error.code : `unexpected:${String(error)}`; }
};

const request = (overrides: Partial<PostDowngradeCreditRequest> = {}): PostDowngradeCreditRequest => ({
  ...monthly(),
  idempotencyKey: 'downgrade:sub_0001:2027-01',
  actorId: 'staff_123',
  sourceInvoiceRef: 'inv_2027_0001',
  reason: 'Move to Lite',
  ...overrides,
});

/** In-memory mirror of the two database unique indexes: never overwrites, reports which constraint lost. */
class MemoryCreditStore implements SubscriptionCreditStore {
  rows: SubscriptionCreditLedgerRecord[] = [];
  appends = 0;

  async findByIdempotencyKey(idempotencyKey: string) {
    return this.rows.find((r) => r.idempotencyKey === idempotencyKey) ?? null;
  }
  async findByPeriod(subscriptionId: string, periodStart: Date, periodEnd: Date) {
    return this.rows.find((r) => r.subscriptionId === subscriptionId && r.periodStart.getTime() === periodStart.getTime() && r.periodEnd.getTime() === periodEnd.getTime()) ?? null;
  }
  async append(record: SubscriptionCreditLedgerRecord) {
    if (this.rows.some((r) => r.idempotencyKey === record.idempotencyKey)) return { created: false as const, conflict: 'IDEMPOTENCY_KEY' as const };
    if (this.rows.some((r) => r.subscriptionId === record.subscriptionId && r.periodStart.getTime() === record.periodStart.getTime() && r.periodEnd.getTime() === record.periodEnd.getTime())) return { created: false as const, conflict: 'PERIOD' as const };
    this.appends += 1;
    this.rows.push(record);
    return { created: true as const, record };
  }
}

/** Makes the first lookup miss (another writer has not committed yet) and delegates afterwards: simulates a lost race. */
function staleFirst<T extends (...args: never[]) => Promise<unknown>>(real: T): T {
  let calls = 0;
  return (async (...args: Parameters<T>) => { calls += 1; return calls === 1 ? null : real(...args); }) as T;
}

describe('D-61 prorated unused-value credit — calculation examples', () => {
  it('quotes half of a 30-day prepaid month exactly, in minor units, with the full basis and the ledger-only flags', () => {
    const quote = calculateDowngradeCredit(monthly());
    expect(quote).toMatchObject({
      policyVersion: CREDIT_POLICY_VERSION, kind: CREDIT_KIND, rounding: CREDIT_ROUNDING,
      subscriptionId: 'sub_0001', fromPlanId: 'clinic_pro', toPlanId: 'clinic_lite',
      periodInterval: 'MONTHLY', targetPlanInterval: 'MONTHLY', currency: 'EGP',
      paidMinor: 100_000, fromPlanPriceMinor: 100_000, toPlanPriceMinor: 50_000,
      oldPlanUnusedMinor: 50_000, newPlanUnusedMinor: 25_000, creditMinor: 25_000,
      remainingMs: 1_296_000_000, periodMs: 2_592_000_000,
      ledgerOnly: true, cashWithdrawalAllowed: false,
    });
    expect(quote.periodStart.toISOString()).toBe(JAN_START);
    expect(quote.periodEnd.toISOString()).toBe(JAN_END);
    expect(quote.effectiveAt.toISOString()).toBe(JAN_HALF);
    expect(CREDIT_LEDGER_ONLY).toBe(true);
    expect(CREDIT_CASH_WITHDRAWAL_ALLOWED).toBe(false);
  });

  it('rounds EACH side independently to the nearest minor unit, half up: 10 of 30 days', () => {
    const quote = calculateDowngradeCredit(monthly({ effectiveAt: JAN_TEN_LEFT }));
    expect(quote.remainingMs).toBe(864_000_000);
    expect(quote.oldPlanUnusedMinor).toBe(33_333); // 33333.33…
    expect(quote.newPlanUnusedMinor).toBe(16_667); // 16666.66…
    expect(quote.creditMinor).toBe(16_666); // not round((100000-50000)*10/30)=16667
  });

  it('uses exact integer half-up rounding on ties, never floor or banker\'s rounding', () => {
    // 100001 × 15/30 = 50000.5 → 50001; 50000 × 15/30 = 25000 exactly.
    const quote = calculateDowngradeCredit(monthly({ paidMinor: 100_001, fromPlanPriceMinor: 100_001 }));
    expect(quote.oldPlanUnusedMinor).toBe(50_001);
    expect(quote.newPlanUnusedMinor).toBe(25_000);
    expect(quote.creditMinor).toBe(25_001);
    expect(roundHalfUpRatio(1n, 2n)).toBe(1n); // 0.5 → 1 (banker's rounding would give 0)
    expect(roundHalfUpRatio(5n, 2n)).toBe(3n); // 2.5 → 3 (banker's rounding would give 2)
    expect(roundHalfUpRatio(2n, 3n)).toBe(1n);
    expect(roundHalfUpRatio(1n, 3n)).toBe(0n);
  });

  it('bases the old side on what was actually PAID (discount honoured), not on list price', () => {
    const quote = calculateDowngradeCredit(monthly({ paidMinor: 80_000 }));
    expect(quote.oldPlanUnusedMinor).toBe(40_000); // half of 80,000 paid, not half of 100,000 list
    expect(quote.newPlanUnusedMinor).toBe(25_000);
    expect(quote.creditMinor).toBe(15_000);
  });

  it('allows a full-period credit at the exact period start and a free target plan (price 0)', () => {
    const atStart = calculateDowngradeCredit(monthly({ effectiveAt: JAN_START }));
    expect(atStart).toMatchObject({ remainingMs: 2_592_000_000, oldPlanUnusedMinor: 100_000, newPlanUnusedMinor: 50_000, creditMinor: 50_000 });
    const toFree = calculateDowngradeCredit(monthly({ toPlanId: 'clinic_free', toPlanPriceMinor: 0 }));
    expect(toFree).toMatchObject({ newPlanUnusedMinor: 0, creditMinor: 50_000 });
  });

  it('never credits more than was paid: a deeply discounted old plan can owe nothing (NO_CREDIT_DUE)', () => {
    // Paid 10,000 for a 100,000 list plan: unused paid value 5,000 < unused value of the 50,000 target (25,000).
    expect(codeOf(() => calculateDowngradeCredit(monthly({ paidMinor: 10_000 })))).toBe('NO_CREDIT_DUE');
    expect(codeOf(() => calculateDowngradeCredit(monthly({ paidMinor: 0 })))).toBe('NO_CREDIT_DUE');
    for (const paid of [50_002, 60_000, 80_000, 100_000]) {
      const q = calculateDowngradeCredit(monthly({ paidMinor: paid }));
      expect(q.creditMinor).toBeGreaterThan(0);
      expect(q.creditMinor).toBeLessThanOrEqual(q.oldPlanUnusedMinor);
      expect(q.oldPlanUnusedMinor).toBeLessThanOrEqual(paid);
    }
  });

  it('is exact for annual amounts whose intermediate product exceeds Number.MAX_SAFE_INTEGER (BigInt basis)', () => {
    const annual = monthly({
      subscriptionId: 'sub_annual_1', fromPlanId: 'clinic_pro_annual', toPlanId: 'clinic_lite_annual',
      periodInterval: 'ANNUAL', targetPlanInterval: 'ANNUAL',
      periodStart: '2027-01-01T00:00:00.000Z', periodEnd: '2028-01-01T00:00:00.000Z', effectiveAt: '2027-07-01T00:00:00.000Z',
      paidMinor: 2_000_000_000, fromPlanPriceMinor: 2_000_000_000, toPlanPriceMinor: 1_000_000_000,
    });
    expect(annual.fromPlanPriceMinor).toBeLessThanOrEqual(MAX_CREDIT_MINOR);
    const periodMs = 31_536_000_000n;
    const remainingMs = 15_897_600_000n;
    expect(BigInt(annual.paidMinor) * remainingMs).toBeGreaterThan(BigInt(Number.MAX_SAFE_INTEGER)); // floats would lose precision here
    const quote = calculateDowngradeCredit(annual);
    expect(quote.periodMs).toBe(Number(periodMs));
    expect(quote.remainingMs).toBe(Number(remainingMs));
    expect(quote.oldPlanUnusedMinor).toBe(1_008_219_178);
    expect(quote.newPlanUnusedMinor).toBe(504_109_589);
    expect(quote.creditMinor).toBe(504_109_589);
    expect(roundHalfUpRatio(BigInt(annual.paidMinor) * remainingMs, periodMs)).toBe(1_008_219_178n);
  });

  it('is deterministic: ISO instants with an explicit timezone equal Date objects, and nothing reads the wall clock', () => {
    const withStrings = calculateDowngradeCredit(monthly());
    const withDates = calculateDowngradeCredit(monthly({ periodStart: new Date(JAN_START), periodEnd: new Date(JAN_END), effectiveAt: new Date(JAN_HALF) }));
    expect(withStrings).toEqual(withDates);
    expect(calculateDowngradeCredit(monthly({ effectiveAt: '2027-01-16T04:00:00+04:00' }))).toEqual(withStrings);
  });
});

describe('D-61 eligibility — fails closed, no invented facts', () => {
  it('refuses anything that is not a price downgrade on the same billing interval', () => {
    expect(codeOf(() => calculateDowngradeCredit(monthly({ toPlanPriceMinor: 100_001 })))).toBe('NOT_A_DOWNGRADE');
    expect(codeOf(() => calculateDowngradeCredit(monthly({ toPlanPriceMinor: 100_000 })))).toBe('NOT_A_DOWNGRADE');
    expect(codeOf(() => calculateDowngradeCredit(monthly({ toPlanId: 'clinic_pro' })))).toBe('NOT_A_DOWNGRADE');
    expect(codeOf(() => calculateDowngradeCredit(monthly({ targetPlanInterval: 'ANNUAL' })))).toBe('INTERVAL_CHANGE_NOT_SUPPORTED');
    expect(codeOf(() => calculateDowngradeCredit(monthly({ periodInterval: 'WEEKLY' })))).toBe('INVALID_INTERVAL');
    expect(codeOf(() => calculateDowngradeCredit(monthly({ currency: 'egp' })))).toBe('INVALID_CURRENCY');
  });

  it('refuses a paid amount above list, outside the prepaid period, non-integer, negative or beyond the ledger INTEGER range', () => {
    expect(codeOf(() => calculateDowngradeCredit(monthly({ paidMinor: 100_001 })))).toBe('PAID_AMOUNT_EXCEEDS_LIST_PRICE');
    for (const effectiveAt of ['2026-12-31T23:59:59.999Z', JAN_END, '2027-02-01T00:00:00.000Z']) {
      expect([effectiveAt, codeOf(() => calculateDowngradeCredit(monthly({ effectiveAt })))]).toEqual([effectiveAt, 'OUTSIDE_PAID_PERIOD']);
    }
    expect(codeOf(() => calculateDowngradeCredit(monthly({ periodEnd: JAN_START, effectiveAt: JAN_START })))).toBe('INVALID_INPUT');
    expect(codeOf(() => calculateDowngradeCredit(monthly({ paidMinor: 10.5 })))).toBe('INVALID_INPUT');
    expect(codeOf(() => calculateDowngradeCredit(monthly({ paidMinor: -1 })))).toBe('INVALID_INPUT');
    expect(codeOf(() => calculateDowngradeCredit(monthly({ toPlanPriceMinor: MAX_CREDIT_MINOR + 1 })))).toBe('INVALID_INPUT');
    expect(codeOf(() => calculateDowngradeCredit(monthly({ fromPlanPriceMinor: 0, paidMinor: 0, toPlanPriceMinor: 0 })))).toBe('INVALID_INPUT');
    expect(codeOf(() => calculateDowngradeCredit(monthly({ effectiveAt: '2027-01-16T00:00:00' })))).toBe('INVALID_INPUT'); // no timezone: ambiguous, refused
    expect(codeOf(() => calculateDowngradeCredit(monthly({ effectiveAt: 'not-a-date' })))).toBe('INVALID_INPUT');
    expect(codeOf(() => calculateDowngradeCredit(monthly({ subscriptionId: 'sub 0001' })))).toBe('INVALID_INPUT');
    expect(codeOf(() => calculateDowngradeCredit(monthly({ subscriptionId: '' })))).toBe('INVALID_INPUT');
    expect(codeOf(() => calculateDowngradeCredit(null as unknown as DowngradeCreditInput))).toBe('INVALID_INPUT');
    expect(codeOf(() => roundHalfUpRatio(-1n, 2n))).toBe('INVALID_INPUT');
    expect(codeOf(() => roundHalfUpRatio(1n, 0n))).toBe('INVALID_INPUT');
    expect(BILLING_INTERVALS).toEqual(['MONTHLY', 'ANNUAL']);
  });
});

describe('D-61 append-only credit ledger — audit entry, idempotency, double-credit refusal', () => {
  const setup = () => {
    const store = new MemoryCreditStore();
    let seq = 0;
    const ledger = new SubscriptionCreditLedger(store, { now: () => new Date(NOW.getTime()), newId: () => `sc_test_${++seq}` });
    return { store, ledger };
  };

  it('posts one immutable POSTED entry carrying the full calculation basis and audit fields', async () => {
    const { store, ledger } = setup();
    const result = await ledger.postDowngradeCredit(request({ reason: '  Move to Lite  ' }));
    expect(result.outcome).toBe('POSTED');
    expect(result.entry).toEqual({
      id: 'sc_test_1',
      idempotencyKey: 'downgrade:sub_0001:2027-01',
      kind: 'DOWNGRADE_UNUSED_VALUE',
      status: 'POSTED',
      policyVersion: 'subscription-credit-downgrade-v1',
      subscriptionId: 'sub_0001', fromPlanId: 'clinic_pro', toPlanId: 'clinic_lite', periodInterval: 'MONTHLY', currency: 'EGP',
      periodStart: new Date(JAN_START), periodEnd: new Date(JAN_END), effectiveAt: new Date(JAN_HALF),
      remainingMs: 1_296_000_000n, periodMs: 2_592_000_000n,
      fromPlanPriceMinor: 100_000, toPlanPriceMinor: 50_000, paidMinor: 100_000,
      oldPlanUnusedMinor: 50_000, newPlanUnusedMinor: 25_000, creditMinor: 25_000,
      rounding: 'HALF_UP_MINOR_UNIT', ledgerOnly: true, cashWithdrawalAllowed: false,
      sourceInvoiceRef: 'inv_2027_0001', reason: 'Move to Lite', recordedBy: 'staff_123', createdAt: new Date(NOW),
    });
    expect(store.rows).toHaveLength(1);
    expect(store.appends).toBe(1);
  });

  it('replays the same idempotency key + same facts without writing a second entry', async () => {
    const { store, ledger } = setup();
    const first = await ledger.postDowngradeCredit(request());
    const replay = await ledger.postDowngradeCredit(request({ reason: 'retry with a different note' }));
    expect(first.outcome).toBe('POSTED');
    expect(replay.outcome).toBe('REPLAYED');
    expect(replay.entry).toEqual(first.entry);
    expect(store.rows).toHaveLength(1);
    expect(store.appends).toBe(1);
  });

  it('refuses reusing an idempotency key for a different credit (same key, different facts)', async () => {
    const { store, ledger } = setup();
    await ledger.postDowngradeCredit(request());
    expect(await asyncCodeOf(() => ledger.postDowngradeCredit(request({ toPlanId: 'clinic_free', toPlanPriceMinor: 0 })))).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await asyncCodeOf(() => ledger.postDowngradeCredit(request({ paidMinor: 90_000 })))).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await asyncCodeOf(() => ledger.postDowngradeCredit(request({ subscriptionId: 'sub_0002' })))).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0].creditMinor).toBe(25_000);
  });

  it('refuses a second credit for the same subscription period even with a fresh idempotency key', async () => {
    const { store, ledger } = setup();
    await ledger.postDowngradeCredit(request());
    expect(await asyncCodeOf(() => ledger.postDowngradeCredit(request({ idempotencyKey: 'downgrade:sub_0001:2027-01:second' })))).toBe('ALREADY_CREDITED_PERIOD');
    expect(store.rows).toHaveLength(1);
    expect(store.appends).toBe(1);
  });

  it('permits a later period or another subscription, each with its own key and entry', async () => {
    const { store, ledger } = setup();
    await ledger.postDowngradeCredit(request());
    const nextMonth = await ledger.postDowngradeCredit(request({
      idempotencyKey: 'downgrade:sub_0001:2027-02',
      periodStart: '2027-02-01T00:00:00.000Z', periodEnd: '2027-02-28T00:00:00.000Z', effectiveAt: '2027-02-15T00:00:00.000Z',
    }));
    const otherSub = await ledger.postDowngradeCredit(request({ idempotencyKey: 'downgrade:sub_0002:2027-01', subscriptionId: 'sub_0002' }));
    expect(nextMonth.outcome).toBe('POSTED');
    expect(otherSub.outcome).toBe('POSTED');
    expect(new Set(store.rows.map((r) => r.id)).size).toBe(3);
    expect(store.rows.filter((r) => r.subscriptionId === 'sub_0001')).toHaveLength(2);
  });

  it('losing a concurrent race on the same key re-reads the winner: identical retry replays, different facts are refused', async () => {
    const { store, ledger } = setup();
    await ledger.postDowngradeCredit(request());
    const racingStore: SubscriptionCreditStore = {
      findByIdempotencyKey: staleFirst(store.findByIdempotencyKey.bind(store)),
      findByPeriod: staleFirst(store.findByPeriod.bind(store)),
      append: store.append.bind(store),
    };
    const racer = new SubscriptionCreditLedger(racingStore, { now: () => new Date(NOW.getTime()), newId: () => 'sc_loser' });
    const replay = await racer.postDowngradeCredit(request());
    expect(replay.outcome).toBe('REPLAYED');
    expect(replay.entry.id).toBe('sc_test_1');
    expect(await asyncCodeOf(() => racer.postDowngradeCredit(request({ paidMinor: 90_000 })))).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(store.rows).toHaveLength(1);
    expect(store.appends).toBe(1);
  });

  it('losing a concurrent race on the subscription period is refused as ALREADY_CREDITED_PERIOD and never overwrites', async () => {
    const { store, ledger } = setup();
    const first = await ledger.postDowngradeCredit(request());
    const racingStore: SubscriptionCreditStore = {
      findByIdempotencyKey: staleFirst(store.findByIdempotencyKey.bind(store)),
      findByPeriod: staleFirst(store.findByPeriod.bind(store)),
      append: store.append.bind(store),
    };
    const racer = new SubscriptionCreditLedger(racingStore, { now: () => new Date(NOW.getTime()), newId: () => 'sc_loser' });
    expect(await asyncCodeOf(() => racer.postDowngradeCredit(request({ idempotencyKey: 'downgrade:sub_0001:another-key' })))).toBe('ALREADY_CREDITED_PERIOD');
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]).toEqual(first.entry);
    expect(store.appends).toBe(1);
  });

  it('requires a valid idempotency key, a server actor and invoice evidence, and refuses ineligible downgrades before any write', async () => {
    const { store, ledger } = setup();
    expect(await asyncCodeOf(() => ledger.postDowngradeCredit(request({ idempotencyKey: 'short' })))).toBe('IDEMPOTENCY_KEY_INVALID');
    expect(await asyncCodeOf(() => ledger.postDowngradeCredit(request({ idempotencyKey: 'has spaces in it' })))).toBe('IDEMPOTENCY_KEY_INVALID');
    expect(await asyncCodeOf(() => ledger.postDowngradeCredit(request({ actorId: '   ' })))).toBe('ACTOR_REQUIRED');
    expect(await asyncCodeOf(() => ledger.postDowngradeCredit(request({ actorId: undefined as unknown as string })))).toBe('ACTOR_REQUIRED');
    expect(await asyncCodeOf(() => ledger.postDowngradeCredit(request({ sourceInvoiceRef: '' })))).toBe('SOURCE_INVOICE_REQUIRED');
    expect(await asyncCodeOf(() => ledger.postDowngradeCredit(request({ reason: 'x'.repeat(501) })))).toBe('REASON_INVALID');
    expect(await asyncCodeOf(() => ledger.postDowngradeCredit(request({ toPlanPriceMinor: 200_000 })))).toBe('NOT_A_DOWNGRADE');
    expect(await asyncCodeOf(() => ledger.postDowngradeCredit(request({ paidMinor: 10_000 })))).toBe('NO_CREDIT_DUE');
    expect(store.rows).toHaveLength(0);
    expect(store.appends).toBe(0);
  });
});

describe('D-61 no cash withdrawal', () => {
  it('the quote and every entry are marked ledger-only with cash withdrawal forbidden', async () => {
    const quote = calculateDowngradeCredit(monthly());
    expect(quote.ledgerOnly).toBe(true);
    expect(quote.cashWithdrawalAllowed).toBe(false);
    const ledger = new SubscriptionCreditLedger(new MemoryCreditStore(), { now: () => new Date(NOW), newId: () => 'sc_test_1' });
    const result = await ledger.postDowngradeCredit(request());
    expect(result.entry.ledgerOnly).toBe(true);
    expect(result.entry.cashWithdrawalAllowed).toBe(false);
  });

  it('the explicit cash-out guard always throws CASH_WITHDRAWAL_NOT_ALLOWED', () => {
    expect(codeOf(() => refuseSubscriptionCreditCashWithdrawal())).toBe('CASH_WITHDRAWAL_NOT_ALLOWED');
    const service = new SubscriptionCreditService({} as PrismaService);
    expect(codeOf(() => service.withdrawAsCash())).toBe('CASH_WITHDRAWAL_NOT_ALLOWED');
  });

  it('exposes no mutate, delete, refund, payout or withdrawal method on the ledger, the store or the service', () => {
    // `withdrawAsCash` exists only as the always-throwing refusal asserted above; every other cash-out/mutation name must be absent.
    const forbidden = ['withdraw', 'cashOut', 'cashout', 'refund', 'payout', 'pay', 'transfer', 'delete', 'deleteEntry', 'deleteMany', 'update', 'updateEntry', 'updateMany', 'reverse', 'reverseEntry', 'setStatus'];
    for (const [name, proto] of [
      ['SubscriptionCreditLedger', SubscriptionCreditLedger.prototype],
      ['PrismaSubscriptionCreditStore', PrismaSubscriptionCreditStore.prototype],
      ['SubscriptionCreditService', SubscriptionCreditService.prototype],
    ] as const) {
      for (const method of forbidden) expect([name, method, Object.getOwnPropertyNames(proto).includes(method)]).toEqual([name, method, false]);
    }
    expect(Object.getOwnPropertyNames(PrismaSubscriptionCreditStore.prototype).sort()).toEqual(['append', 'constructor', 'findByIdempotencyKey', 'findByPeriod']);
    expect(Object.getOwnPropertyNames(SubscriptionCreditService.prototype).sort()).toEqual(['constructor', 'listForSubscription', 'postDowngradeCredit', 'quoteDowngradeCredit', 'withdrawAsCash']);
  });
});

/** Minimal Prisma stand-in exercising PrismaSubscriptionCreditStore's conflict classification end to end (no database). */
function fakePrisma() {
  const rows: SubscriptionCreditLedgerRecord[] = [];
  const entry = {
    findUnique: jest.fn(async ({ where }: any) => {
      if (where.idempotencyKey !== undefined) return rows.find((r) => r.idempotencyKey === where.idempotencyKey) ?? null;
      const key = where.subscriptionId_periodStart_periodEnd!;
      return rows.find((r) => r.subscriptionId === key.subscriptionId && r.periodStart.getTime() === key.periodStart.getTime() && r.periodEnd.getTime() === key.periodEnd.getTime()) ?? null;
    }),
    create: jest.fn(async ({ data }: any) => {
      const duplicateKey = rows.some((r) => r.idempotencyKey === data.idempotencyKey);
      const duplicatePeriod = rows.some((r) => r.subscriptionId === data.subscriptionId && r.periodStart.getTime() === data.periodStart.getTime() && r.periodEnd.getTime() === data.periodEnd.getTime());
      if (duplicateKey || duplicatePeriod) throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
      rows.push(data);
      return data;
    }),
    findMany: jest.fn(async ({ where }: any) => rows
      .filter((r) => r.subscriptionId === where.subscriptionId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))),
  };
  return { prisma: { subscriptionCreditLedgerEntry: entry } as unknown as PrismaService, rows, entry };
}

describe('D-61 SubscriptionCreditService + Prisma store (fake client)', () => {
  it('quotes without writing and posts through the store; replay/reuse/period guards hold against the unique indexes', async () => {
    const { prisma, rows, entry } = fakePrisma();
    const service = new SubscriptionCreditService(prisma);
    expect(service.quoteDowngradeCredit(monthly()).creditMinor).toBe(25_000);
    expect(rows).toHaveLength(0);

    const posted = await service.postDowngradeCredit(request());
    expect(posted.outcome).toBe('POSTED');
    expect(posted.entry.recordedBy).toBe('staff_123');
    expect(posted.entry.sourceInvoiceRef).toBe('inv_2027_0001');
    expect(posted.entry.remainingMs).toBe(1_296_000_000n);
    expect(posted.entry.periodMs).toBe(2_592_000_000n);
    expect(posted.entry.createdAt).toBeInstanceOf(Date);
    expect(rows).toHaveLength(1);
    expect(entry.create).toHaveBeenCalledTimes(1);

    const replay = await service.postDowngradeCredit(request());
    expect(replay.outcome).toBe('REPLAYED');
    expect(replay.entry.id).toBe(posted.entry.id);
    expect(rows).toHaveLength(1);
    expect(entry.create).toHaveBeenCalledTimes(1);

    expect(await asyncCodeOf(() => service.postDowngradeCredit(request({ toPlanId: 'clinic_free', toPlanPriceMinor: 0 })))).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await asyncCodeOf(() => service.postDowngradeCredit(request({ idempotencyKey: 'downgrade:sub_0001:another' })))).toBe('ALREADY_CREDITED_PERIOD');
    expect(rows).toHaveLength(1);

    const second = await service.postDowngradeCredit(request({ idempotencyKey: 'downgrade:sub_0002:2027-01', subscriptionId: 'sub_0002' }));
    expect(second.outcome).toBe('POSTED');
    expect(await service.listForSubscription('sub_0001')).toHaveLength(1);
    expect((await service.listForSubscription('sub_0002')).map((r) => r.id)).toEqual([second.entry.id]);
    expect(await service.listForSubscription('sub_missing')).toEqual([]);
    expect(await asyncCodeOf(() => service.listForSubscription('bad id'))).toBe('INVALID_INPUT');
    expect(await asyncCodeOf(() => service.listForSubscription(''))).toBe('INVALID_INPUT');
  });

  it('classifies a P2002 raised by a concurrent writer: same key replays, same period with another key is refused', async () => {
    const { prisma, rows, entry } = fakePrisma();
    const service = new SubscriptionCreditService(prisma);
    const first = await service.postDowngradeCredit(request());
    const originalFindUnique = entry.findUnique.getMockImplementation()!;
    const originalCreate = entry.create.getMockImplementation()!;

    // Race 1 — another writer commits the SAME key between our lookup and insert: both pre-checks miss,
    // create hits P2002 on the idempotencyKey index, and the re-read finds the winner → REPLAYED.
    let lookups = 0;
    entry.findUnique.mockImplementation(async (args: any) => (++lookups <= 2 ? null : originalFindUnique(args)));
    const replay = await service.postDowngradeCredit(request());
    expect(replay.outcome).toBe('REPLAYED');
    expect(replay.entry.id).toBe(first.entry.id);
    expect(rows).toHaveLength(1);
    expect(entry.create).toHaveBeenCalledTimes(2); // first posting + the conflicted racing insert

    // Race 2 — another writer commits the SAME subscription period under a different key: both pre-checks miss again,
    // create hits P2002 on the period index, the re-read finds the winner → ALREADY_CREDITED_PERIOD, still one row.
    lookups = 0;
    let creates = 0;
    entry.create.mockImplementation(async (args: any) => {
      creates += 1;
      if (creates === 1) throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
      return originalCreate(args);
    });
    expect(await asyncCodeOf(() => service.postDowngradeCredit(request({ idempotencyKey: 'downgrade:sub_0001:my-retry' })))).toBe('ALREADY_CREDITED_PERIOD');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(first.entry);
    expect(entry.create).toHaveBeenCalledTimes(3);
  });

  it('rethrows a non-unique database error instead of pretending it was a duplicate', async () => {
    const { prisma, entry } = fakePrisma();
    entry.create.mockRejectedValueOnce(Object.assign(new Error('connection lost'), { code: 'P1001' }));
    const service = new SubscriptionCreditService(prisma);
    await expect(service.postDowngradeCredit(request())).rejects.toThrow('connection lost');
  });
});

describe('D-61 database invariants are present in the migration and schema', () => {
  // In this repository the database objects live in the generated baseline (schema migration + derived raw-SQL supplement), where PostgreSQL prints
  // constraints and triggers in its canonical form (extra parentheses, `public.` prefixes, `DELETE OR UPDATE`). Normalise both before comparing.
  const migrationsDir = join(__dirname, '../../prisma/migrations');
  const dirs = readdirSync(migrationsDir).filter((name) => /^\d+_baseline/.test(name)).sort();
  const dir = dirs.length ? dirs[0] : undefined;
  const sql = dirs
    .map((name) => readFileSync(join(migrationsDir, name, 'migration.sql'), 'utf8'))
    .join('\n')
    .replace(/public\./g, '')
    .replace(/[()]/g, '')
    .replace(/\s+/g, ' ');
  const schema = readFileSync(join(__dirname, '../../prisma/schema.prisma'), 'utf8');

  it('declares the unique double-credit indexes, the shape/cash CHECK and the append-only trigger', () => {
    expect(dir).toBeDefined();
    expect(sql).toContain('CREATE UNIQUE INDEX "SubscriptionCreditLedgerEntry_idempotencyKey_key"');
    expect(sql).toContain('CREATE UNIQUE INDEX "SubscriptionCreditLedgerEntry_period_key"');
    expect(sql).toContain('"SubscriptionCreditLedgerEntry_credit_shape_check" CHECK');
    expect(sql).toContain('"creditMinor" = "oldPlanUnusedMinor" - "newPlanUnusedMinor"');
    expect(sql).toContain('"paidMinor" <= "fromPlanPriceMinor"');
    expect(sql).toContain('"ledgerOnly" = true');
    expect(sql).toContain('"cashWithdrawalAllowed" = false');
    expect(sql).toContain('BEFORE DELETE OR UPDATE ON "SubscriptionCreditLedgerEntry"');
    expect(sql).toContain('SUBSCRIPTION_CREDIT_LEDGER_APPEND_ONLY');
  });

  it('models the same table and constraints in Prisma', () => {
    expect(schema).toMatch(/model SubscriptionCreditLedgerEntry \{/);
    expect(schema).toContain('idempotencyKey        String   @unique');
    expect(schema).toContain('@@unique([subscriptionId, periodStart, periodEnd], map: "SubscriptionCreditLedgerEntry_period_key")');
    expect(schema).toContain('cashWithdrawalAllowed Boolean  @default(false)');
  });
});
