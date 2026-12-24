import { INTAKE_MAX_SKEW_SECONDS } from '@kiorly/contracts';

/**
 * Replay ledger of the provider's public partner intake (V20.2 Finding B).
 *
 * Owner: the provider service. The rows live in the provider's OWN database (model `ProviderIntakeNonce`), are written only by the intake endpoint through this port,
 * and nothing in the marketplace reads them. The marketplace keeps its own, unrelated `PartnerIntakeNonce` for its guards.
 *
 * Contract (every caller must go through `claim`, never the table):
 * - `claim(id)` is atomic: the first caller for an id gets ACCEPTED, every later one gets REPLAY (primary key), concurrent callers included.
 * - Fail closed: any store error is UNAVAILABLE and the intake refuses the request. A nonce is never "assumed fresh" because the ledger could not answer.
 * - Retention: a row is kept for `retentionMs`. A signed request is acceptable for at most 2 x INTAKE_MAX_SKEW_SECONDS after its first use (timestamp up to +skew in the
 *   future, valid until +skew after), so the constructor refuses a retention that could delete a nonce whose signature is still valid.
 * - `sweep()` only deletes rows older than the retention; a live nonce is never deleted.
 */
export type ClaimResult = 'ACCEPTED' | 'REPLAY' | 'UNAVAILABLE';

export interface IntakeReplayStore {
  /** Inserts the id; true when inserted, false when the id already exists. Any other failure throws. */
  insert(id: string): Promise<boolean>;
  /** Deletes rows seen before the cutoff; returns how many. */
  deleteSeenBefore(cutoff: Date): Promise<number>;
}

export interface IntakeReplayLedger {
  claim(id: string): Promise<ClaimResult>;
  sweep(): Promise<number>;
}
export const INTAKE_REPLAY_LEDGER = Symbol('INTAKE_REPLAY_LEDGER');

/** A signature is accepted from -skew to +skew around its timestamp, so a first use can still be replayed for up to 2 x skew. */
export const MIN_REPLAY_RETENTION_MS = 2 * INTAKE_MAX_SKEW_SECONDS * 1000;
export const DEFAULT_REPLAY_RETENTION_MS = 3_600_000;

export class StoreBackedIntakeReplayLedger implements IntakeReplayLedger {
  constructor(private readonly store: IntakeReplayStore, private readonly retentionMs = DEFAULT_REPLAY_RETENTION_MS, private readonly now: () => number = Date.now) {
    if (!(retentionMs >= MIN_REPLAY_RETENTION_MS)) throw new Error(`intake replay retention ${retentionMs}ms is shorter than the signature validity window ${MIN_REPLAY_RETENTION_MS}ms`);
  }
  async claim(id: string): Promise<ClaimResult> {
    try { return (await this.store.insert(id)) ? 'ACCEPTED' : 'REPLAY'; } catch { return 'UNAVAILABLE'; }
  }
  async sweep(): Promise<number> { return this.store.deleteSeenBefore(new Date(this.now() - this.retentionMs)); }
}

/** The slice of the provider's Prisma client the store needs (its own model only). */
export interface ProviderIntakeNonceDelegate {
  providerIntakeNonce: {
    create(args: { data: { id: string } }): Promise<unknown>;
    deleteMany(args: { where: { seenAt: { lt: Date } } }): Promise<{ count: number }>;
  };
}
export class PrismaIntakeReplayStore implements IntakeReplayStore {
  constructor(private readonly db: ProviderIntakeNonceDelegate) {}
  async insert(id: string): Promise<boolean> {
    try { await this.db.providerIntakeNonce.create({ data: { id } }); return true; }
    catch (e) { if ((e as { code?: string })?.code === 'P2002') return false; throw e; }
  }
  async deleteSeenBefore(cutoff: Date): Promise<number> { return (await this.db.providerIntakeNonce.deleteMany({ where: { seenAt: { lt: cutoff } } })).count; }
}
