import { createHash } from 'node:crypto';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';

/**
 * Idempotency and one-action-at-a-time for staff actions, over the shared KvState table (the primary key decides every race), so no migration is needed.
 */
export interface ActionLedger {
  /** NEW: go ahead. REPLAY: this key already did exactly this. MISMATCH: the key was used for something else. BUSY: the first call is still running. */
  begin(i: { organizationId: string; actorSub: string; key: string; fingerprint: string }): Promise<'NEW' | 'REPLAY' | 'MISMATCH' | 'BUSY'>;
  done(i: { organizationId: string; actorSub: string; key: string }): Promise<void>;
  /** Nothing was applied: the key may be used again. */
  abandon(i: { organizationId: string; actorSub: string; key: string }): Promise<void>;
  /** One staff action per request at a time, across instances. False when another holds it. */
  lock(organizationId: string, target: string): Promise<boolean>;
  unlock(organizationId: string, target: string): Promise<void>;
}

/** A crashed call must not block a request for ever. */
export const STALE_MS = 2 * 60_000;
/** How long a finished action stays replayable. */
export const REPLAY_MS = 24 * 60 * 60_000;
const h = (v: string): string => createHash('sha256').update(v).digest('hex').slice(0, 40);
const isUnique = (e: unknown): boolean => (e as { code?: string } | null)?.code === 'P2002';
type Call = { organizationId: string; actorSub: string; key: string };
interface Held { fingerprint: string | null; state: 'IN_FLIGHT' | 'DONE' }

export class PrismaActionLedger implements ActionLedger {
  constructor(private readonly db: PrismaService, private readonly now: () => Date = () => new Date()) {}
  private actorPrefix(i: Call): string { return `site-worklist:action:${h(`${i.organizationId}|${i.actorSub}`)}:`; }
  private actionKey(i: Call): string { return this.actorPrefix(i) + h(i.key); }
  private lockKey(organizationId: string, target: string): string { return `site-worklist:lock:${h(`${organizationId}|${target}`)}`; }
  private async insert(key: string, value: Held): Promise<boolean> {
    try { await this.db.kvState.create({ data: { key, value: value as never } }); return true; }
    catch (e) { if (isUnique(e)) return false; throw e; }
  }
  private async read(key: string): Promise<(Held & { age: number }) | null> {
    const r = await this.db.kvState.findUnique({ where: { key } });
    return r ? { ...(r.value as unknown as Held), age: this.now().getTime() - r.updatedAt.getTime() } : null;
  }
  /** Drops the row when it is a finished action past replay, or a call that never finished. */
  private async expire(key: string): Promise<void> {
    const r = await this.read(key);
    if (r && r.age > (r.state === 'DONE' ? REPLAY_MS : STALE_MS)) await this.db.kvState.deleteMany({ where: { key, updatedAt: { lte: new Date(this.now().getTime() - STALE_MS) } } });
  }
  async begin(i: Call & { fingerprint: string }) {
    const key = this.actionKey(i);
    await this.expire(key);
    if (await this.insert(key, { fingerprint: i.fingerprint, state: 'IN_FLIGHT' })) return 'NEW' as const;
    const prior = await this.read(key);
    if (!prior) return 'BUSY' as const;
    if (prior.fingerprint !== i.fingerprint) return 'MISMATCH' as const;
    return prior.state === 'DONE' ? ('REPLAY' as const) : ('BUSY' as const);
  }
  async done(i: Call) {
    const key = this.actionKey(i); const r = await this.read(key);
    if (r) await this.db.kvState.update({ where: { key }, data: { value: { fingerprint: r.fingerprint, state: 'DONE' } as never } });
  }
  async abandon(i: Call) { await this.db.kvState.deleteMany({ where: { key: this.actionKey(i) } }); }
  async lock(organizationId: string, target: string) {
    const key = this.lockKey(organizationId, target);
    await this.expire(key);
    return this.insert(key, { fingerprint: null, state: 'IN_FLIGHT' });
  }
  async unlock(organizationId: string, target: string) { await this.db.kvState.deleteMany({ where: { key: this.lockKey(organizationId, target) } }); }
}
