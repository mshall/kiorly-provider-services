/**
 * D-61 — fair unused-value credit on eligible subscription downgrades: pure calculation policy (no I/O, no clock read).
 *
 * Marketplace does not own subscriptions, invoices or revenue recognition: product billing stays the source of truth
 * (Docs/BILLING_READ_CONTRACTS.md, FIN-01). This policy only turns product-supplied facts (the current prepaid period,
 * the amount actually paid for it, and the old and target plan prices) into a deterministic, self-describing credit quote.
 * Nothing is invented and no price is read from the public catalogue: a missing or mismatched fact is refused, never defaulted.
 *
 * Credit is ledger-only. It may be applied to a future subscription charge by the billing source of truth; it can never
 * be withdrawn, refunded or paid out as cash (see subscription-credit-ledger.ts).
 */

export const CREDIT_POLICY_VERSION = 'subscription-credit-downgrade-v1' as const;
export const CREDIT_KIND = 'DOWNGRADE_UNUSED_VALUE' as const;
export const CREDIT_ROUNDING = 'HALF_UP_MINOR_UNIT' as const;
export const CREDIT_LEDGER_ONLY = true as const;
export const CREDIT_CASH_WITHDRAWAL_ALLOWED = false as const;

export const BILLING_INTERVALS = ['MONTHLY', 'ANNUAL'] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];

/** Every `*Minor` column is a PostgreSQL INTEGER / Prisma Int, so amounts outside this range are refused before any write. */
export const MAX_CREDIT_MINOR = 2_147_483_647;

export type SubscriptionCreditErrorCode =
  | 'INVALID_INPUT'
  | 'INVALID_CURRENCY'
  | 'INVALID_INTERVAL'
  | 'INTERVAL_CHANGE_NOT_SUPPORTED'
  | 'NOT_A_DOWNGRADE'
  | 'PAID_AMOUNT_EXCEEDS_LIST_PRICE'
  | 'OUTSIDE_PAID_PERIOD'
  | 'NO_CREDIT_DUE'
  | 'IDEMPOTENCY_KEY_INVALID'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'ALREADY_CREDITED_PERIOD'
  | 'ACTOR_REQUIRED'
  | 'SOURCE_INVOICE_REQUIRED'
  | 'REASON_INVALID'
  | 'CASH_WITHDRAWAL_NOT_ALLOWED';

export class SubscriptionCreditError extends Error {
  constructor(readonly code: SubscriptionCreditErrorCode, message: string) {
    super(message);
    this.name = 'SubscriptionCreditError';
  }
}

const fail = (code: SubscriptionCreditErrorCode, message: string): never => {
  throw new SubscriptionCreditError(code, message);
};

export type DateInput = Date | string;

/**
 * Facts supplied by the billing source of truth for one downgrade. The actor, invoice evidence and idempotency key are
 * added by the ledger request — never taken from this calculation input.
 */
export interface DowngradeCreditInput {
  subscriptionId: string;
  fromPlanId: string;
  toPlanId: string;
  /** Billing interval of the current prepaid period. */
  periodInterval: BillingInterval | string;
  /** Billing interval the target plan is priced at. A different interval is a re-contract, not an eligible downgrade. */
  targetPlanInterval: BillingInterval | string;
  /** ISO 4217 code of every amount below (single currency; the policy never converts money). */
  currency: string;
  /** Start of the current prepaid period (inclusive). */
  periodStart: DateInput;
  /** End of the current prepaid period (exclusive). */
  periodEnd: DateInput;
  /** Instant the downgrade takes effect; must fall inside [periodStart, periodEnd). */
  effectiveAt: DateInput;
  /** Amount actually paid for the current period, in integer minor units (after discounts, excluding tax). */
  paidMinor: number;
  /** Current plan list price for one period, in integer minor units. */
  fromPlanPriceMinor: number;
  /** Target plan list price for one period, in integer minor units. */
  toPlanPriceMinor: number;
}

/** Deterministic, auditable basis of one unused-value credit. All amounts are integer minor units of `currency`. */
export interface DowngradeCreditQuote {
  policyVersion: typeof CREDIT_POLICY_VERSION;
  kind: typeof CREDIT_KIND;
  rounding: typeof CREDIT_ROUNDING;
  subscriptionId: string;
  fromPlanId: string;
  toPlanId: string;
  periodInterval: BillingInterval;
  targetPlanInterval: BillingInterval;
  currency: string;
  periodStart: Date;
  periodEnd: Date;
  effectiveAt: Date;
  paidMinor: number;
  fromPlanPriceMinor: number;
  toPlanPriceMinor: number;
  /** round-half-up(paidMinor × remainingMs / periodMs): unused value of what was actually paid. */
  oldPlanUnusedMinor: number;
  /** round-half-up(toPlanPriceMinor × remainingMs / periodMs): unused value of the target plan for the same remainder. */
  newPlanUnusedMinor: number;
  /** oldPlanUnusedMinor − newPlanUnusedMinor; always > 0 for a posted credit. */
  creditMinor: number;
  remainingMs: number;
  periodMs: number;
  ledgerOnly: typeof CREDIT_LEDGER_ONLY;
  cashWithdrawalAllowed: typeof CREDIT_CASH_WITHDRAWAL_ALLOWED;
}

/**
 * Exact integer round-half-up of a non-negative rational number. Ties go up (0.5 → 1), never to even.
 * BigInt is used because paidMinor × remainingMs (an annual period is ~31.5e9 ms) exceeds Number.MAX_SAFE_INTEGER.
 */
export function roundHalfUpRatio(numerator: bigint, denominator: bigint): bigint {
  if (numerator < 0n) fail('INVALID_INPUT', 'roundHalfUpRatio expects a non-negative numerator');
  if (denominator <= 0n) fail('INVALID_INPUT', 'roundHalfUpRatio expects a positive denominator');
  return (2n * numerator + denominator) / (2n * denominator);
}

const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const PRINTABLE_ID = /^[\x21-\x7E]{1,128}$/;
const CURRENCY = /^[A-Z]{3}$/;

function instant(value: DateInput, field: string): Date {
  let parsed: Date;
  if (value instanceof Date) parsed = new Date(value.getTime());
  else if (typeof value === 'string' && ISO_WITH_ZONE.test(value)) parsed = new Date(value);
  else return fail('INVALID_INPUT', `${field} must be a Date or an ISO-8601 instant with an explicit timezone (Z or ±hh:mm)`);
  if (Number.isNaN(parsed.getTime())) return fail('INVALID_INPUT', `${field} is not a valid instant`);
  return parsed;
}

function identifier(value: unknown, field: string): string {
  if (typeof value !== 'string' || !PRINTABLE_ID.test(value)) fail('INVALID_INPUT', `${field} must be 1-128 printable characters without whitespace`);
  return value as string;
}

function interval(value: unknown, field: string): BillingInterval {
  if (typeof value !== 'string' || !(BILLING_INTERVALS as readonly string[]).includes(value)) {
    return fail('INVALID_INTERVAL', `${field} must be MONTHLY or ANNUAL`);
  }
  return value as BillingInterval;
}

function minor(value: unknown, field: string, minimum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) fail('INVALID_INPUT', `${field} must be an integer amount in minor units`);
  const amount = value as number;
  if (amount < minimum) fail('INVALID_INPUT', `${field} must be at least ${minimum} minor units`);
  if (amount > MAX_CREDIT_MINOR) fail('INVALID_INPUT', `${field} exceeds the ledger integer range (${MAX_CREDIT_MINOR})`);
  return amount;
}

/**
 * Quote the unused-value credit of one eligible downgrade, or throw a SubscriptionCreditError (fail closed, no credit posted).
 *
 * Eligibility (v1):
 *  - same subscription, different plans, target priced on the same billing interval and in one currency;
 *  - a real downgrade: toPlanPriceMinor < fromPlanPriceMinor;
 *  - the current period is prepaid evidence: paidMinor > 0 and paidMinor <= fromPlanPriceMinor (a paid amount above list is refused);
 *  - the downgrade takes effect inside [periodStart, periodEnd).
 *
 * Formula (pro rata temporis over the exact period length in UTC milliseconds, never calendar days or 30-day months):
 *  - remainingMs = periodEnd − effectiveAt; periodMs = periodEnd − periodStart;
 *  - oldPlanUnusedMinor = roundHalfUp(paidMinor × remainingMs / periodMs);
 *  - newPlanUnusedMinor = roundHalfUp(toPlanPriceMinor × remainingMs / periodMs);
 *  - creditMinor = oldPlanUnusedMinor − newPlanUnusedMinor; if it is 0 or negative, no credit is due (NO_CREDIT_DUE).
 * Each side is rounded independently to the nearest minor unit, ties up. Because paidMinor <= fromPlanPriceMinor and
 * toPlanPriceMinor < fromPlanPriceMinor, creditMinor is always <= oldPlanUnusedMinor <= paidMinor: the credit can never
 * exceed the unused value of what the subscriber actually paid for this period.
 */
export function calculateDowngradeCredit(input: DowngradeCreditInput): DowngradeCreditQuote {
  if (!input || typeof input !== 'object') return fail('INVALID_INPUT', 'downgrade credit input is required');

  const subscriptionId = identifier(input.subscriptionId, 'subscriptionId');
  const fromPlanId = identifier(input.fromPlanId, 'fromPlanId');
  const toPlanId = identifier(input.toPlanId, 'toPlanId');
  if (fromPlanId === toPlanId) return fail('NOT_A_DOWNGRADE', 'fromPlanId and toPlanId must be different plans');

  const periodInterval = interval(input.periodInterval, 'periodInterval');
  const targetPlanInterval = interval(input.targetPlanInterval, 'targetPlanInterval');
  if (targetPlanInterval !== periodInterval) {
    return fail('INTERVAL_CHANGE_NOT_SUPPORTED', 'a downgrade must keep the billing interval; a MONTHLY↔ANNUAL change is a re-contract, not an eligible unused-value credit');
  }

  if (typeof input.currency !== 'string' || !CURRENCY.test(input.currency)) return fail('INVALID_CURRENCY', 'currency must be an uppercase ISO 4217 code');

  const paidMinor = minor(input.paidMinor, 'paidMinor', 0);
  const fromPlanPriceMinor = minor(input.fromPlanPriceMinor, 'fromPlanPriceMinor', 1);
  const toPlanPriceMinor = minor(input.toPlanPriceMinor, 'toPlanPriceMinor', 0);
  if (paidMinor > fromPlanPriceMinor) {
    return fail('PAID_AMOUNT_EXCEEDS_LIST_PRICE', 'paidMinor cannot exceed the current plan list price for the period');
  }
  if (toPlanPriceMinor >= fromPlanPriceMinor) {
    return fail('NOT_A_DOWNGRADE', 'the target plan price must be lower than the current plan price for the period');
  }

  const periodStart = instant(input.periodStart, 'periodStart');
  const periodEnd = instant(input.periodEnd, 'periodEnd');
  const effectiveAt = instant(input.effectiveAt, 'effectiveAt');
  const periodMs = periodEnd.getTime() - periodStart.getTime();
  if (periodMs <= 0) return fail('INVALID_INPUT', 'periodEnd must be after periodStart');
  if (effectiveAt.getTime() < periodStart.getTime() || effectiveAt.getTime() >= periodEnd.getTime()) {
    return fail('OUTSIDE_PAID_PERIOD', 'the downgrade must take effect inside the current prepaid period [periodStart, periodEnd)');
  }
  const remainingMs = periodEnd.getTime() - effectiveAt.getTime();
  if (remainingMs <= 0 || remainingMs > periodMs) return fail('OUTSIDE_PAID_PERIOD', 'no unused part of the prepaid period remains');

  const oldUnused = roundHalfUpRatio(BigInt(paidMinor) * BigInt(remainingMs), BigInt(periodMs));
  const newUnused = roundHalfUpRatio(BigInt(toPlanPriceMinor) * BigInt(remainingMs), BigInt(periodMs));
  const oldPlanUnusedMinor = Number(oldUnused);
  const newPlanUnusedMinor = Number(newUnused);
  const credit = oldUnused - newUnused;
  if (credit <= 0n) {
    return fail('NO_CREDIT_DUE', 'the unused value of the target plan is not lower than the unused value actually paid: no credit is due');
  }
  const creditMinor = Number(credit);

  return {
    policyVersion: CREDIT_POLICY_VERSION,
    kind: CREDIT_KIND,
    rounding: CREDIT_ROUNDING,
    subscriptionId,
    fromPlanId,
    toPlanId,
    periodInterval,
    targetPlanInterval,
    currency: input.currency,
    periodStart,
    periodEnd,
    effectiveAt,
    paidMinor,
    fromPlanPriceMinor,
    toPlanPriceMinor,
    oldPlanUnusedMinor,
    newPlanUnusedMinor,
    creditMinor,
    remainingMs,
    periodMs,
    ledgerOnly: CREDIT_LEDGER_ONLY,
    cashWithdrawalAllowed: CREDIT_CASH_WITHDRAWAL_ALLOWED,
  };
}
