import { INTAKE_MAX_SKEW_SECONDS } from '@kiorly/contracts';
import { DEFAULT_REPLAY_RETENTION_MS, MIN_REPLAY_RETENTION_MS, PrismaIntakeReplayStore, StoreBackedIntakeReplayLedger, type IntakeReplayStore } from './intake-replay-ledger';

/** In-memory store with the semantics of the table: primary key on id, seenAt set on insert from the injected clock. */
class MemStore implements IntakeReplayStore {
  rows = new Map<string, number>(); failing = false; delayMs = 0;
  constructor(private readonly now: () => number) {}
  async insert(id: string) {
    if (this.failing) throw new Error('db down');
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.rows.has(id)) return false; this.rows.set(id, this.now()); return true;
  }
  async deleteSeenBefore(cutoff: Date) { if (this.failing) throw new Error('db down'); let n = 0; for (const [k, t] of this.rows) if (t < cutoff.getTime()) { this.rows.delete(k); n++; } return n; }
}
const mk = (retention?: number) => { let t = 1_000_000_000_000; const clock = { now: () => t, advance: (ms: number) => { t += ms; } }; const store = new MemStore(clock.now); return { clock, store, ledger: new StoreBackedIntakeReplayLedger(store, retention, clock.now) }; };

describe('IntakeReplayLedger (provider-owned replay protection of the public partner intake)', () => {
  it('first use is accepted, a replay of the same nonce is rejected', async () => {
    const { ledger } = mk();
    expect(await ledger.claim('n1')).toBe('ACCEPTED');
    expect(await ledger.claim('n1')).toBe('REPLAY');
    expect(await ledger.claim('n2')).toBe('ACCEPTED');
  });

  it('concurrent double submit of the same nonce produces exactly one accepted effect', async () => {
    const { ledger, store } = mk(); store.delayMs = 5;
    const results = await Promise.all(Array.from({ length: 20 }, () => ledger.claim('same')));
    expect(results.filter((r) => r === 'ACCEPTED')).toHaveLength(1);
    expect(results.filter((r) => r === 'REPLAY')).toHaveLength(19);
    expect(store.rows.size).toBe(1);
  });

  it('an expired nonce (older than the retention) is swept, a live one is never swept', async () => {
    const { ledger, store, clock } = mk();
    await ledger.claim('old'); clock.advance(DEFAULT_REPLAY_RETENTION_MS + 1);
    await ledger.claim('live');
    clock.advance(MIN_REPLAY_RETENTION_MS - 1_000); // "live" is younger than the signature validity window
    expect(await ledger.sweep()).toBe(1);
    expect([...store.rows.keys()]).toEqual(['live']);
    expect(await ledger.claim('live')).toBe('REPLAY'); // still rejected after the sweep
    expect(await ledger.claim('old')).toBe('ACCEPTED'); // an expired id is gone (its signature is long invalid: stale timestamp is refused before the ledger)
  });

  it('cleanup never deletes a nonce whose signature can still verify (retention >= 2 x skew)', async () => {
    const { ledger, store, clock } = mk();
    await ledger.claim('n'); clock.advance(2 * INTAKE_MAX_SKEW_SECONDS * 1000); // the latest moment the same signed request can still verify
    expect(await ledger.sweep()).toBe(0); expect(store.rows.has('n')).toBe(true);
    expect(await ledger.claim('n')).toBe('REPLAY');
  });

  it('refuses a retention shorter than the signature validity window', () => {
    const { store, clock } = mk();
    expect(() => new StoreBackedIntakeReplayLedger(store, MIN_REPLAY_RETENTION_MS - 1, clock.now)).toThrow(/shorter than the signature validity window/);
    expect(() => new StoreBackedIntakeReplayLedger(store, Number.NaN, clock.now)).toThrow();
    expect(() => new StoreBackedIntakeReplayLedger(store, MIN_REPLAY_RETENTION_MS, clock.now)).not.toThrow();
  });

  it('fails closed when the store is unavailable (never accepted, never "assume fresh")', async () => {
    const { ledger, store } = mk();
    expect(await ledger.claim('n')).toBe('ACCEPTED');
    store.failing = true;
    expect(await ledger.claim('n')).toBe('UNAVAILABLE');
    expect(await ledger.claim('brand-new')).toBe('UNAVAILABLE');
    await expect(ledger.sweep()).rejects.toThrow('db down');
    store.failing = false;
    expect(store.rows.has('brand-new')).toBe(false); // nothing was recorded as accepted while down
    expect(await ledger.claim('brand-new')).toBe('ACCEPTED');
  });
});

describe('PrismaIntakeReplayStore (maps the provider-owned table onto the port)', () => {
  const store = (create: (a: any) => Promise<unknown>) => new PrismaIntakeReplayStore({ providerIntakeNonce: { create, deleteMany: async () => ({ count: 3 }) } });
  it('unique violation (P2002) = replay; any other error propagates (so the ledger fails closed)', async () => {
    expect(await store(async () => ({})).insert('a')).toBe(true);
    expect(await store(async () => { throw Object.assign(new Error('unique'), { code: 'P2002' }); }).insert('a')).toBe(false);
    await expect(store(async () => { throw Object.assign(new Error('conn'), { code: 'P1001' }); }).insert('a')).rejects.toThrow('conn');
    const ledger = new StoreBackedIntakeReplayLedger(store(async () => { throw new Error('conn lost'); }));
    expect(await ledger.claim('a')).toBe('UNAVAILABLE');
  });
  it('deletes by seenAt cutoff and reports the count', async () => { expect(await store(async () => ({})).deleteSeenBefore(new Date())).toBe(3); });
});
