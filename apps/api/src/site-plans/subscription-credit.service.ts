import { Injectable } from '@nestjs/common';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import {
  calculateDowngradeCredit, SubscriptionCreditError,
  type DowngradeCreditInput, type DowngradeCreditQuote,
} from './subscription-credit-policy';
import {
  SubscriptionCreditLedger, refuseSubscriptionCreditCashWithdrawal,
  type CreditLedgerConflict, type PostDowngradeCreditRequest, type PostDowngradeCreditResult,
  type SubscriptionCreditLedgerRecord, type SubscriptionCreditStore,
} from './subscription-credit-ledger';

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002';
}

/**
 * Prisma-backed append-only store for the D-61 credit ledger.
 * The two unique indexes on SubscriptionCreditLedgerEntry (idempotencyKey, and subscriptionId+periodStart+periodEnd) are
 * the database-level double-credit guard: `append` only ever INSERTs. On a unique conflict it reports which constraint
 * lost so the engine can re-read the winner and answer REPLAYED vs ALREADY_CREDITED_PERIOD. UPDATE/DELETE are refused by
 * a database trigger (migration 20271222184500_subscription_credit_ledger) and no method here exposes them.
 */
export class PrismaSubscriptionCreditStore implements SubscriptionCreditStore {
  constructor(private readonly prisma: PrismaService) {}

  async findByIdempotencyKey(idempotencyKey: string): Promise<SubscriptionCreditLedgerRecord | null> {
    return this.prisma.subscriptionCreditLedgerEntry.findUnique({ where: { idempotencyKey } });
  }

  async findByPeriod(subscriptionId: string, periodStart: Date, periodEnd: Date): Promise<SubscriptionCreditLedgerRecord | null> {
    return this.prisma.subscriptionCreditLedgerEntry.findUnique({
      where: { subscriptionId_periodStart_periodEnd: { subscriptionId, periodStart, periodEnd } },
    });
  }

  async append(record: SubscriptionCreditLedgerRecord): Promise<
    | { created: true; record: SubscriptionCreditLedgerRecord }
    | { created: false; conflict: CreditLedgerConflict }
  > {
    try {
      const saved = await this.prisma.subscriptionCreditLedgerEntry.create({ data: record });
      return { created: true, record: saved };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // Lost a concurrent race. Never overwrite: re-read to find which unique index won.
      if (await this.findByIdempotencyKey(record.idempotencyKey)) return { created: false, conflict: 'IDEMPOTENCY_KEY' };
      if (await this.findByPeriod(record.subscriptionId, record.periodStart, record.periodEnd)) return { created: false, conflict: 'PERIOD' };
      throw error;
    }
  }
}

/**
 * D-61 subscription credit service (Marketplace commercial domain).
 *
 * No HTTP route is exposed: Marketplace has no subscription mutation / downgrade door today (Control Center commercial
 * lifecycle: subscriptionMutation = RESIDUAL for every vertical; downgrades are product billing events). This service is
 * the Marketplace credit-policy and ledger kernel a future signed downgrade hook calls with facts verified against the
 * product billing source of truth. Until such a hook exists, live subscriptions are unchanged.
 */
@Injectable()
export class SubscriptionCreditService {
  private readonly ledger: SubscriptionCreditLedger;

  constructor(private readonly prisma: PrismaService) {
    this.ledger = new SubscriptionCreditLedger(new PrismaSubscriptionCreditStore(prisma));
  }

  /** Deterministic quote only; nothing is written and no credit exists until postDowngradeCredit succeeds. */
  quoteDowngradeCredit(input: DowngradeCreditInput): DowngradeCreditQuote {
    return calculateDowngradeCredit(input);
  }

  /**
   * Idempotent append-only posting of one unused-value credit for an eligible downgrade.
   * Same key + same facts → REPLAYED (existing entry, nothing written); same period + another key → ALREADY_CREDITED_PERIOD.
   */
  postDowngradeCredit(request: PostDowngradeCreditRequest): Promise<PostDowngradeCreditResult> {
    return this.ledger.postDowngradeCredit(request);
  }

  /** Read-only audit trail for one subscription, oldest first. No update or delete exists. */
  async listForSubscription(subscriptionId: string): Promise<SubscriptionCreditLedgerRecord[]> {
    if (typeof subscriptionId !== 'string' || !/^[\x21-\x7E]{1,128}$/.test(subscriptionId)) {
      throw new SubscriptionCreditError('INVALID_INPUT', 'subscriptionId must be 1-128 printable characters without whitespace');
    }
    return this.prisma.subscriptionCreditLedgerEntry.findMany({
      where: { subscriptionId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  /** D-61 cash guard: subscription credit is ledger-only and can never be withdrawn, refunded or paid out as cash. */
  withdrawAsCash(): never {
    return refuseSubscriptionCreditCashWithdrawal();
  }
}
