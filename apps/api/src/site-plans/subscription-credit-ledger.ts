/**
 * D-61 — append-only subscription credit ledger engine (pure; the store and the clock are injected).
 *
 * Records only the Marketplace-approved credit grant decision and its calculation basis. It is NOT a revenue, invoice
 * or subscription-state ledger: product billing stays the source of truth (FIN-01 rule 4). The ledger is a credit
 * subledger: one immutable POSTED row per granted credit, with no cash-out columns and no withdrawal path.
 *
 * Double-credit guards (both must hold; the database repeats them as unique indexes):
 *  1. Idempotency — one `idempotencyKey` maps to exactly one credit. Replaying the same request returns the existing
 *     entry (outcome REPLAYED) and writes nothing; reusing a key for a different credit is refused (IDEMPOTENCY_KEY_REUSED).
 *  2. One credit per subscription period — at most one DOWNGRADE_UNUSED_VALUE entry for (subscriptionId, periodStart,
 *     periodEnd), whatever key is used (ALREADY_CREDITED_PERIOD). A second downgrade needs a new period or manual review.
 *
 * Cash guard: the ledger has no method that pays, refunds, transfers or withdraws a credit. `refuseSubscriptionCreditCashWithdrawal`
 * always throws CASH_WITHDRAWAL_NOT_ALLOWED; every entry is written with ledgerOnly = true, cashWithdrawalAllowed = false.
 */
import { randomUUID } from 'node:crypto';
import {
  CREDIT_KIND, CREDIT_POLICY_VERSION, CREDIT_ROUNDING, calculateDowngradeCredit,
  type DowngradeCreditInput, type DowngradeCreditQuote, type SubscriptionCreditErrorCode,
  SubscriptionCreditError,
} from './subscription-credit-policy';

/** Shape mirrors the `SubscriptionCreditLedgerEntry` Prisma model / database row one-to-one. */
export interface SubscriptionCreditLedgerRecord {
  id: string;
  idempotencyKey: string;
  kind: string;
  status: string;
  policyVersion: string;
  subscriptionId: string;
  fromPlanId: string;
  toPlanId: string;
  periodInterval: string;
  currency: string;
  periodStart: Date;
  periodEnd: Date;
  effectiveAt: Date;
  remainingMs: bigint;
  periodMs: bigint;
  fromPlanPriceMinor: number;
  toPlanPriceMinor: number;
  paidMinor: number;
  oldPlanUnusedMinor: number;
  newPlanUnusedMinor: number;
  creditMinor: number;
  rounding: string;
  ledgerOnly: boolean;
  cashWithdrawalAllowed: boolean;
  sourceInvoiceRef: string;
  reason: string | null;
  recordedBy: string;
  createdAt: Date;
}

export type CreditLedgerConflict = 'IDEMPOTENCY_KEY' | 'PERIOD';

/**
 * Persistence port. `append` MUST insert atomically under both unique constraints and MUST NOT overwrite or mutate an
 * existing row: on a unique conflict it reports which constraint lost, and the engine re-reads to decide replay vs refusal.
 */
export interface SubscriptionCreditStore {
  findByIdempotencyKey(idempotencyKey: string): Promise<SubscriptionCreditLedgerRecord | null>;
  findByPeriod(subscriptionId: string, periodStart: Date, periodEnd: Date): Promise<SubscriptionCreditLedgerRecord | null>;
  append(record: SubscriptionCreditLedgerRecord): Promise<
    | { created: true; record: SubscriptionCreditLedgerRecord }
    | { created: false; conflict: CreditLedgerConflict }
  >;
}

export interface PostDowngradeCreditRequest extends DowngradeCreditInput {
  /** Caller-chosen idempotency token for THIS credit decision (e.g. the downgrade event id); never a random value per retry. */
  idempotencyKey: string;
  /** Verified server-side actor (session subject / partner key id); never a client body field. */
  actorId: string;
  /** Invoice or payment reference from the billing source of truth that proves paidMinor. */
  sourceInvoiceRef: string;
  reason?: string | null;
}


export interface PostDowngradeCreditResult {
  outcome: 'POSTED' | 'REPLAYED';
  entry: SubscriptionCreditLedgerRecord;
}

export interface SubscriptionCreditLedgerOptions {
  /** Clock for createdAt only; the proration clock is always the caller-supplied effectiveAt/period facts. */
  now?: () => Date;
  newId?: () => string;
}

export const IDEMPOTENCY_KEY = /^[A-Za-z0-9:._-]{8,160}$/;
const MAX_ACTOR = 200;
const MAX_INVOICE_REF = 200;
const MAX_REASON = 500;

function fail(code: SubscriptionCreditErrorCode, message: string): never {
  throw new SubscriptionCreditError(code, message);
}

function cleanText(value: unknown, code: SubscriptionCreditErrorCode, field: string, max: number): string {
  if (typeof value !== 'string') return fail(code, `${field} is required`);
  const text = value.trim();
  if (!text || text.length > max) return fail(code, `${field} must be 1-${max} characters`);
  return text;
}

function cleanReason(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return fail('REASON_INVALID', 'reason must be text');
  const text = value.trim();
  if (text.length > MAX_REASON) return fail('REASON_INVALID', `reason must be at most ${MAX_REASON} characters`);
  return text || null;
}

/** D-61 cash guard. There is no code path that converts a subscription credit into cash, a refund or a payout. */
export function refuseSubscriptionCreditCashWithdrawal(): never {
  return fail('CASH_WITHDRAWAL_NOT_ALLOWED', 'Subscription credit is ledger-only: it may only be applied to future subscription charges and can never be withdrawn, refunded or paid out as cash');
}

function sameIntent(entry: SubscriptionCreditLedgerRecord, quote: DowngradeCreditQuote): boolean {
  return entry.kind === quote.kind
    && entry.policyVersion === quote.policyVersion
    && entry.subscriptionId === quote.subscriptionId
    && entry.fromPlanId === quote.fromPlanId
    && entry.toPlanId === quote.toPlanId
    && entry.periodInterval === quote.periodInterval
    && entry.currency === quote.currency
    && entry.periodStart.getTime() === quote.periodStart.getTime()
    && entry.periodEnd.getTime() === quote.periodEnd.getTime()
    && entry.effectiveAt.getTime() === quote.effectiveAt.getTime()
    && entry.remainingMs === BigInt(quote.remainingMs)
    && entry.periodMs === BigInt(quote.periodMs)
    && entry.fromPlanPriceMinor === quote.fromPlanPriceMinor
    && entry.toPlanPriceMinor === quote.toPlanPriceMinor
    && entry.paidMinor === quote.paidMinor
    && entry.oldPlanUnusedMinor === quote.oldPlanUnusedMinor
    && entry.newPlanUnusedMinor === quote.newPlanUnusedMinor
    && entry.creditMinor === quote.creditMinor;
}

function alreadyCredited(entry: SubscriptionCreditLedgerRecord | null): never {
  const ref = entry ? ` (existing ledger entry ${entry.id})` : '';
  return fail('ALREADY_CREDITED_PERIOD', `a downgrade credit was already posted for this subscription period${ref}; a second credit is refused`);
}

export class SubscriptionCreditLedger {
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(private readonly store: SubscriptionCreditStore, options: SubscriptionCreditLedgerOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? (() => `sc_${randomUUID()}`);
  }

  /**
   * Post one downgrade credit, idempotently.
   *  - new request → POSTED (one appended, immutable ledger entry);
   *  - exact replay of the same credit under the same key → REPLAYED, same entry, nothing written;
   *  - same key with different credit facts → IDEMPOTENCY_KEY_REUSED;
   *  - different key but the same subscription period already credited → ALREADY_CREDITED_PERIOD.
   */
  async postDowngradeCredit(request: PostDowngradeCreditRequest): Promise<PostDowngradeCreditResult> {
    if (!request || typeof request !== 'object') return fail('INVALID_INPUT', 'credit request is required');
    if (typeof request.idempotencyKey !== 'string' || !IDEMPOTENCY_KEY.test(request.idempotencyKey)) {
      return fail('IDEMPOTENCY_KEY_INVALID', 'idempotencyKey must be 8-160 characters [A-Za-z0-9:._-]');
    }
    const idempotencyKey = request.idempotencyKey;
    const recordedBy = cleanText(request.actorId, 'ACTOR_REQUIRED', 'actorId', MAX_ACTOR);
    const sourceInvoiceRef = cleanText(request.sourceInvoiceRef, 'SOURCE_INVOICE_REQUIRED', 'sourceInvoiceRef', MAX_INVOICE_REF);
    const reason = cleanReason(request.reason);

    // Throws for any ineligible downgrade (NOT_A_DOWNGRADE, OUTSIDE_PAID_PERIOD, NO_CREDIT_DUE, ...) before any lookup.
    const quote = calculateDowngradeCredit(request);

    const keyed = await this.store.findByIdempotencyKey(idempotencyKey);
    if (keyed) return this.replayOrReject(keyed, quote);

    const periodEntry = await this.store.findByPeriod(quote.subscriptionId, quote.periodStart, quote.periodEnd);
    if (periodEntry) return alreadyCredited(periodEntry);

    const record: SubscriptionCreditLedgerRecord = {
      id: this.newId(),
      idempotencyKey,
      kind: CREDIT_KIND,
      status: 'POSTED',
      policyVersion: CREDIT_POLICY_VERSION,
      subscriptionId: quote.subscriptionId,
      fromPlanId: quote.fromPlanId,
      toPlanId: quote.toPlanId,
      periodInterval: quote.periodInterval,
      currency: quote.currency,
      periodStart: new Date(quote.periodStart.getTime()),
      periodEnd: new Date(quote.periodEnd.getTime()),
      effectiveAt: new Date(quote.effectiveAt.getTime()),
      remainingMs: BigInt(quote.remainingMs),
      periodMs: BigInt(quote.periodMs),
      fromPlanPriceMinor: quote.fromPlanPriceMinor,
      toPlanPriceMinor: quote.toPlanPriceMinor,
      paidMinor: quote.paidMinor,
      oldPlanUnusedMinor: quote.oldPlanUnusedMinor,
      newPlanUnusedMinor: quote.newPlanUnusedMinor,
      creditMinor: quote.creditMinor,
      rounding: CREDIT_ROUNDING,
      ledgerOnly: true,
      cashWithdrawalAllowed: false,
      sourceInvoiceRef,
      reason,
      recordedBy,
      createdAt: this.now(),
    };

    const appended = await this.store.append(record);
    if (appended.created) return { outcome: 'POSTED', entry: appended.record };

    // Lost a concurrent race: never overwrite; re-read the winner and classify.
    if (appended.conflict === 'IDEMPOTENCY_KEY') {
      const winner = await this.store.findByIdempotencyKey(idempotencyKey);
      if (winner) return this.replayOrReject(winner, quote);
      return fail('IDEMPOTENCY_KEY_REUSED', 'idempotency key conflict without a readable existing entry; credit refused');
    }
    return alreadyCredited(await this.store.findByPeriod(quote.subscriptionId, quote.periodStart, quote.periodEnd));
  }

  private replayOrReject(existing: SubscriptionCreditLedgerRecord, quote: DowngradeCreditQuote): PostDowngradeCreditResult {
    if (sameIntent(existing, quote)) return { outcome: 'REPLAYED', entry: existing };
    return fail('IDEMPOTENCY_KEY_REUSED', 'this idempotency key was already used for a different credit; nothing was written');
  }
}
