/**
 * Offline unit tests for the provider-side signed flag snapshot consumer and its persisted LKG cache.
 * Cold start, stale, expired, tampered cache/response, recovery, poll breaker, request signing and PHI-free meta/logs.
 * No network, no database, no timers: fetch, clock, nonce and log sink are injected; synthetic data only.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { signSnapshot, verifyControlPlaneRequest } from '@kiorly/contracts';
import {
  BREAKER_PROBE_MS,
  BREAKER_THRESHOLD,
  CACHE_SCHEMA_VERSION,
  DEFAULT_MAX_STALE_MS,
  FileFlagSnapshotStore,
  MemoryFlagSnapshotStore,
  SNAPSHOT_PATH,
  flagSnapshotCacheFile,
  type FlagSnapshot,
  type FlagSnapshotStore,
  type SnapshotMeta,
  type StoredFlagSnapshot,
} from '@kiorly/platform/flag-snapshot/flag-snapshot-public';
import { PROVIDER_CACHE_FILE_NAME, createProviderFlagSnapshotConsumer, providerFlagSnapshotConfig } from './provider-flag-snapshot.factory';
import { ProviderHealthController } from '../provider-runtime/provider-health';
import { snapshotOverlay } from './provider-flag-snapshot.module';
import { flagShadowStats, shadowCompare } from '@kiorly/platform/control-plane/flag-decision-overlay';

const SECRET = 'synthetic-flags-secret-for-unit-tests-only';
const PRODUCT = 'kiorly';
const PRODUCT_KEY = 'ff_kiorly_test';
const T0 = Date.parse('2026-12-22T10:00:00.000Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const LOCKED = 'kiorly.telemedicine'; // catalogue LAUNCH_LOCKED, no dependencies
const ORDINARY_ON = 'kiorly.marketplace'; // ordinary, no dependencies, default ON
const ORDINARY_OFF = 'growth.attribution'; // ordinary, last-known explicit GLOBAL OFF

function buildSnapshot(opts: { version?: number; gateSatisfied?: boolean; extraFlagKey?: string } = {}): FlagSnapshot {
  const unsigned = {
    product: PRODUCT,
    version: opts.version ?? 7,
    generatedAt: '2026-12-22T09:00:00.000Z',
    flags: [
      { key: LOCKED, class: 'LAUNCH_LOCKED', scopes: ['global', 'market'], dependsOn: [], launchLocked: true, gateSatisfied: opts.gateSatisfied ?? true, values: {} },
      { key: ORDINARY_ON, class: 'MODULE', scopes: ['global', 'market'], dependsOn: [], launchLocked: false, gateSatisfied: true, values: {} },
      { key: ORDINARY_OFF, class: 'COMMERCIAL', scopes: ['global', 'market'], dependsOn: [], launchLocked: false, gateSatisfied: true, values: { global: 'OFF' } },
      ...(opts.extraFlagKey ? [{ key: opts.extraFlagKey, class: 'MODULE', scopes: ['global'], dependsOn: [], launchLocked: false, gateSatisfied: true, values: {} }] : []),
    ],
  };
  return { ...unsigned, signature: signSnapshot(SECRET, unsigned as unknown as Record<string, unknown>) } as unknown as FlagSnapshot;
}

function stored(payload: FlagSnapshot, fetchedAt: number, overrides: Partial<StoredFlagSnapshot> = {}): StoredFlagSnapshot {
  return {
    schemaVersion: CACHE_SCHEMA_VERSION,
    product: PRODUCT,
    etag: '"v7:kiorly"',
    payload,
    fetchedAt: new Date(fetchedAt).toISOString(),
    lastAttemptAt: new Date(fetchedAt).toISOString(),
    lastError: null,
    ...overrides,
  };
}

type Responder = (url: string, init: RequestInit) => Promise<Response>;

function harness(opts: { env?: Record<string, string | undefined>; store?: FlagSnapshotStore; start?: number } = {}) {
  let now = opts.start ?? T0;
  const logs: Array<{ level: string; message: string }> = [];
  const requests: Array<{ url: string; init: RequestInit }> = [];
  let responder: Responder = async () => {
    throw new Error('no responder configured');
  };
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? input);
    const requestInit = init ?? {};
    requests.push({ url, init: requestInit });
    return responder(url, requestInit);
  }) as unknown as typeof fetch;
  const env: Record<string, string | undefined> = {
    KIORLY_CONTROL_PLANE_URL: 'http://control-plane.test',
    KIORLY_FLAGS_SECRET: SECRET,
    KIORLY_FLAGS_PRODUCT: PRODUCT,
    KIORLY_FLAGS_PRODUCT_KEY: PRODUCT_KEY,
    ...(opts.env ?? {}),
  };
  const store = opts.store ?? new MemoryFlagSnapshotStore();
  const consumer = createProviderFlagSnapshotConsumer(
    store,
    env,
    {
      fetch: fetchImpl,
      now: () => now,
      newNonce: () => 'synthetic-nonce',
      log: (level, message) => {
        logs.push({ level, message });
      },
    },
  );
  return {
    consumer,
    store,
    env,
    logs,
    requests,
    setNow: (value: number) => {
      now = value;
    },
    advance: (ms: number) => {
      now += ms;
    },
    respondWith: (fn: Responder) => {
      responder = fn;
    },
  };
}

const okSnapshot = (snap: FlagSnapshot, etag = '"v8:kiorly"') =>
  new Response(JSON.stringify(snap), { status: 200, headers: { 'content-type': 'application/json', etag } });

const META_KEYS: Array<keyof SnapshotMeta> = [
  'managed', 'product', 'version', 'generatedAt', 'fetchedAt', 'ageSeconds', 'stale', 'cacheState',
  'launchLockedHeldOff', 'launchLockedHeldOffReads', 'maxStaleSeconds', 'staleAfterSeconds', 'pollSeconds',
  'breakerThreshold', 'breakerProbeSeconds', 'refreshOk', 'refreshFailed', 'consecutiveFailures',
  'servedStaleReads', 'breakerOpen', 'lastError', 'rejectedRollback', 'coldDefaultReads', 'expiredHeldReads',
  // additive fields of the shared consumer (W218): counters and the (always null here) gate-satisfied extension; still counts, states and timestamps only
  'gateSatisfiedMaxStaleSeconds', 'persistFailed', 'refreshNotModified', 'rejectedSignature', 'restoreRejected', 'restored',
];

describe('provider flag snapshot consumer (LKG cache)', () => {
  it('unmanaged: no control plane and no snapshot -> UNMANAGED, no authority and no polling', async () => {
    const h = harness({ env: { KIORLY_CONTROL_PLANE_URL: undefined, KIORLY_FLAGS_SECRET: undefined } });
    expect(await h.consumer.loadPersisted()).toBe(false);
    expect(h.consumer.isManaged()).toBe(false);
    expect(h.consumer.cacheState()).toBe('UNMANAGED');
    expect(h.consumer.holdsLaunchLockedOff()).toBe(false);
    expect(h.consumer.evaluate(LOCKED)).toMatchObject({ key: LOCKED, enabled: false, reason: 'unmanaged', enforced: false, heldOff: false, launchLocked: true });
    expect(h.consumer.isEnabled(ORDINARY_ON)).toBe(false);
    expect(h.consumer.meta()).toMatchObject({ managed: false, cacheState: 'UNMANAGED', launchLockedHeldOff: false, version: null, fetchedAt: null, ageSeconds: null, refreshOk: 0, refreshFailed: 0, breakerOpen: false });
    expect(h.consumer.metrics()).toMatchObject({ managed: 0, cacheState: 'UNMANAGED', launchLockedHeldOff: 0, launchLockedHeldOffReads: 0 });
    h.consumer.startPolling();
    expect(h.requests).toHaveLength(0);
    h.consumer.stopPolling();
  });

  it('managed cold start with no snapshot and no cache -> COLD, every flag fails closed, launch-locked held off', async () => {
    const h = harness();
    expect(await h.consumer.loadPersisted()).toBe(false);
    expect(h.consumer.isManaged()).toBe(true);
    expect(h.consumer.cacheState()).toBe('COLD');
    expect(h.consumer.holdsLaunchLockedOff()).toBe(true);
    expect(h.consumer.meta()).toMatchObject({ managed: true, cacheState: 'COLD', launchLockedHeldOff: true, version: null, fetchedAt: null, ageSeconds: null, stale: false, refreshOk: 0 });
    expect(h.consumer.getSnapshot()).toBeNull();
    const locked = h.consumer.evaluate(LOCKED);
    expect(locked).toMatchObject({ enabled: false, reason: 'cold_no_snapshot', enforced: true, heldOff: true, launchLocked: true });
    // D2: an ordinary Module flag keeps its code default ON on a cold start; a Commercial (real-channel class) flag stays closed
    expect(h.consumer.evaluate(ORDINARY_ON)).toMatchObject({ enabled: true, reason: 'cold_default', enforced: true, heldOff: false });
    expect(h.consumer.evaluate(ORDINARY_OFF)).toMatchObject({ enabled: false, reason: 'cold_no_snapshot', heldOff: false });
    const meta = h.consumer.meta();
    expect(meta.launchLockedHeldOffReads).toBe(1);
    expect(meta.coldDefaultReads).toBe(1);
    expect(meta.servedStaleReads).toBe(0);
    expect(h.consumer.metrics()).toMatchObject({ managed: 1, cacheState: 'COLD', launchLockedHeldOff: 1, launchLockedHeldOffReads: 1, servedStaleReads: 0 });
  });

  it('managed cold start with an unreachable control plane stays COLD and counts the failed refresh', async () => {
    const h = harness();
    await h.consumer.loadPersisted();
    h.respondWith(async () => {
      throw new TypeError('fetch failed');
    });
    expect(await h.consumer.refresh('startup')).toBe(false);
    expect(h.consumer.cacheState()).toBe('COLD');
    expect(h.consumer.meta()).toMatchObject({ managed: true, cacheState: 'COLD', launchLockedHeldOff: true, version: null, refreshOk: 0, refreshFailed: 1, consecutiveFailures: 1, breakerOpen: false, lastError: 'control plane request failed' });
    expect(h.consumer.evaluate(LOCKED)).toMatchObject({ enabled: false, reason: 'cold_no_snapshot', heldOff: true });
    expect(h.logs.map((l) => l.message)).toContain('Flag snapshot refresh (startup) failed, keeping last-known: control plane request failed');
    expect(h.requests).toHaveLength(1);
  });

  it('serves a verified persisted snapshot as STALE: last-known values keep working and stale reads are counted', async () => {
    const store = new MemoryFlagSnapshotStore();
    await store.save(stored(buildSnapshot({ version: 7 }), T0 - HOUR));
    const h = harness({ store });
    expect(await h.consumer.loadPersisted()).toBe(true);
    expect(h.consumer.cacheState()).toBe('STALE');
    expect(h.consumer.holdsLaunchLockedOff()).toBe(false);
    expect(h.consumer.meta()).toMatchObject({ managed: true, version: 7, generatedAt: '2026-12-22T09:00:00.000Z', fetchedAt: new Date(T0 - HOUR).toISOString(), ageSeconds: 3600, stale: true, cacheState: 'STALE', launchLockedHeldOff: false, maxStaleSeconds: 86400 });
    expect(h.consumer.evaluate(LOCKED)).toMatchObject({ enabled: true, reason: 'default', enforced: true, launchLocked: true, heldOff: false });
    expect(h.consumer.evaluate(ORDINARY_ON)).toMatchObject({ enabled: true, reason: 'default', enforced: true, heldOff: false });
    expect(h.consumer.evaluate(ORDINARY_OFF)).toMatchObject({ enabled: false, reason: 'global_off', scope: 'global', heldOff: false });
    const meta = h.consumer.meta();
    expect(meta.servedStaleReads).toBe(3);
    expect(meta.launchLockedHeldOffReads).toBe(0);
    expect(meta.refreshOk).toBe(0);
    expect(meta.refreshFailed).toBe(0);
    expect(h.consumer.metrics()).toMatchObject({ cacheState: 'STALE', version: 7, servedStaleReads: 3, launchLockedHeldOff: 0 });
  });

  it('beyond KIORLY_FLAGS_MAX_STALE_MS -> EXPIRED: launch-locked flags forced OFF, ordinary flags keep last-known values', async () => {
    const store = new MemoryFlagSnapshotStore();
    await store.save(stored(buildSnapshot({ version: 7 }), T0 - 25 * HOUR));
    const h = harness({ store });
    expect(await h.consumer.loadPersisted()).toBe(true);
    expect(h.consumer.cacheState()).toBe('EXPIRED');
    expect(h.consumer.holdsLaunchLockedOff()).toBe(true);
    expect(h.consumer.meta()).toMatchObject({ version: 7, ageSeconds: 25 * 3600, stale: true, cacheState: 'EXPIRED', launchLockedHeldOff: true, maxStaleSeconds: 86400 });
    expect(h.consumer.evaluate(LOCKED)).toMatchObject({ key: LOCKED, enabled: false, reason: 'launch_locked_held_off', launchLocked: true, enforced: true, heldOff: true });
    expect(h.consumer.evaluate(ORDINARY_ON)).toMatchObject({ enabled: true, reason: 'default', heldOff: false });
    expect(h.consumer.evaluate(ORDINARY_OFF)).toMatchObject({ enabled: false, reason: 'global_off', scope: 'global', heldOff: false });
    const meta = h.consumer.meta();
    expect(meta.launchLockedHeldOffReads).toBe(1);
    expect(meta.servedStaleReads).toBe(3);
    expect(h.consumer.metrics()).toMatchObject({ cacheState: 'EXPIRED', launchLockedHeldOff: 1, launchLockedHeldOffReads: 1 });
  });

  it('the staleness bound is configurable: 0 disables it, a custom bound is honoured, an invalid value falls back to 24 h', async () => {
    const old25h = new MemoryFlagSnapshotStore();
    await old25h.save(stored(buildSnapshot({ version: 7 }), T0 - 25 * HOUR));
    const unbounded = harness({ store: old25h, env: { KIORLY_FLAGS_MAX_STALE_MS: '0' } });
    expect(await unbounded.consumer.loadPersisted()).toBe(true);
    expect(unbounded.consumer.cacheState()).toBe('STALE');
    expect(unbounded.consumer.meta().maxStaleSeconds).toBeNull();
    expect(unbounded.consumer.meta().launchLockedHeldOff).toBe(false);
    expect(unbounded.consumer.evaluate(LOCKED)).toMatchObject({ enabled: true, heldOff: false });

    const old3h = new MemoryFlagSnapshotStore();
    await old3h.save(stored(buildSnapshot({ version: 7 }), T0 - 3 * HOUR));
    const custom = harness({ store: old3h, env: { KIORLY_FLAGS_MAX_STALE_MS: String(2 * HOUR) } });
    expect(await custom.consumer.loadPersisted()).toBe(true);
    expect(custom.consumer.cacheState()).toBe('EXPIRED');
    expect(custom.consumer.meta().maxStaleSeconds).toBe(7200);
    expect(custom.consumer.evaluate(LOCKED)).toMatchObject({ enabled: false, reason: 'launch_locked_held_off', heldOff: true });

    const old25hAgain = new MemoryFlagSnapshotStore();
    await old25hAgain.save(stored(buildSnapshot({ version: 7 }), T0 - 25 * HOUR));
    const invalid = harness({ store: old25hAgain, env: { KIORLY_FLAGS_MAX_STALE_MS: '-5' } });
    await invalid.consumer.loadPersisted();
    expect(invalid.consumer.cacheState()).toBe('EXPIRED');
    expect(invalid.consumer.meta().maxStaleSeconds).toBe(Math.floor(DEFAULT_MAX_STALE_MS / 1000));
  });

  it('fresh snapshot: the gate bit still decides launch-locked flags and ordinary OFF wins', async () => {
    const store = new MemoryFlagSnapshotStore();
    await store.save(stored(buildSnapshot({ version: 3, gateSatisfied: false }), T0 - 1000));
    const h = harness({ store });
    expect(await h.consumer.loadPersisted()).toBe(true);
    expect(h.consumer.cacheState()).toBe('FRESH');
    expect(h.consumer.meta()).toMatchObject({ launchLockedHeldOff: false, launchLockedHeldOffReads: 0, servedStaleReads: 0 });
    expect(h.consumer.evaluate(LOCKED)).toMatchObject({ enabled: false, reason: 'awaiting_gate', launchLocked: true, heldOff: false, enforced: true });
    expect(h.consumer.evaluate(ORDINARY_ON)).toMatchObject({ enabled: true, reason: 'default' });
    expect(h.consumer.evaluate(ORDINARY_OFF)).toMatchObject({ enabled: false, reason: 'global_off' });
    expect(h.consumer.meta().servedStaleReads).toBe(0);
  });

  it('a tampered persisted cache is ignored -> COLD, launch-locked held off, nothing served', async () => {
    const signedClosed = buildSnapshot({ version: 5, gateSatisfied: false });
    // privilege-escalation attempt: flip the gate bit after signing (version unchanged)
    const tampered = { ...signedClosed, flags: signedClosed.flags.map((f) => (f.key === LOCKED ? { ...f, gateSatisfied: true } : f)) } as FlagSnapshot;
    const store = new MemoryFlagSnapshotStore();
    await store.save(stored(tampered, T0 - 1000));
    const h = harness({ store });
    expect(await h.consumer.loadPersisted()).toBe(false);
    expect(h.consumer.isManaged()).toBe(true);
    expect(h.consumer.cacheState()).toBe('COLD');
    expect(h.consumer.getSnapshot()).toBeNull();
    expect(h.consumer.meta()).toMatchObject({ version: null, fetchedAt: null, cacheState: 'COLD', launchLockedHeldOff: true, launchLockedHeldOffReads: 0 });
    expect(h.consumer.evaluate(LOCKED)).toMatchObject({ enabled: false, reason: 'cold_no_snapshot', heldOff: true });
    expect(h.logs.map((l) => l.message)).toContain('Persisted flag snapshot failed signature verification; ignoring the cache');

    // a cache signed with another secret is ignored the same way
    const wrongSecret = buildSnapshot({ version: 6 });
    const forged = { ...wrongSecret, signature: signSnapshot('another-synthetic-secret', { ...wrongSecret, signature: undefined } as unknown as Record<string, unknown>) };
    const store2 = new MemoryFlagSnapshotStore();
    await store2.save(stored(forged as unknown as FlagSnapshot, T0 - 1000));
    const h2 = harness({ store: store2 });
    expect(await h2.consumer.loadPersisted()).toBe(false);
    expect(h2.consumer.cacheState()).toBe('COLD');
    expect(h2.consumer.evaluate(LOCKED)).toMatchObject({ enabled: false, heldOff: true });
  });

  it('invalid or tampered poll responses are rejected and keep the last-known-good snapshot', async () => {
    const store = new MemoryFlagSnapshotStore();
    await store.save(stored(buildSnapshot({ version: 7 }), T0));
    const h = harness({ store });
    expect(await h.consumer.loadPersisted()).toBe(true);

    // 200 with a snapshot signed by the wrong secret
    const forged = buildSnapshot({ version: 9 });
    forged.signature = signSnapshot('wrong-secret', { ...forged, signature: undefined } as unknown as Record<string, unknown>);
    h.respondWith(async () => okSnapshot(forged));
    expect(await h.consumer.refresh('poll')).toBe(false);
    expect(h.consumer.meta()).toMatchObject({ version: 7, cacheState: 'FRESH', refreshOk: 0, refreshFailed: 1, consecutiveFailures: 1, lastError: 'snapshot signature mismatch' });
    expect(h.consumer.evaluate(LOCKED)).toMatchObject({ enabled: true, heldOff: false });

    // 200 for another product (properly signed): shape validation refuses it
    const otherProduct = { ...buildSnapshot({ version: 9 }), product: 'another-product' } as unknown as FlagSnapshot;
    h.respondWith(async () => okSnapshot(otherProduct));
    expect(await h.consumer.refresh('poll')).toBe(false);
    expect(h.consumer.meta()).toMatchObject({ version: 7, refreshFailed: 2, consecutiveFailures: 2, lastError: 'invalid snapshot: unexpected product' });

    // 200 whose body is not JSON
    h.respondWith(async () => new Response('<html>gateway</html>', { status: 200 }));
    expect(await h.consumer.refresh('poll')).toBe(false);
    expect(h.consumer.meta()).toMatchObject({ version: 7, refreshFailed: 3, consecutiveFailures: 3, breakerOpen: true, lastError: 'invalid snapshot: response is not JSON' });

    // the stored LKG copy is untouched (still version 7)
    expect((await store.load())?.payload).toMatchObject({ version: 7 });
    expect(h.consumer.evaluate(ORDINARY_ON)).toMatchObject({ enabled: true });
  });

  it('recovers: an expired cache is refreshed back to FRESH, counters reset and the persisted LKG is replaced', async () => {
    const store = new MemoryFlagSnapshotStore();
    await store.save(stored(buildSnapshot({ version: 7 }), T0 - 25 * HOUR));
    const h = harness({ store });
    expect(await h.consumer.loadPersisted()).toBe(true);
    expect(h.consumer.cacheState()).toBe('EXPIRED');
    expect(h.consumer.evaluate(LOCKED)).toMatchObject({ enabled: false, heldOff: true });

    h.respondWith(async () => okSnapshot(buildSnapshot({ version: 8 }), '"v8:kiorly"'));
    expect(await h.consumer.refresh('poll')).toBe(true);
    expect(h.consumer.cacheState()).toBe('FRESH');
    expect(h.consumer.holdsLaunchLockedOff()).toBe(false);
    expect(h.consumer.meta()).toMatchObject({ version: 8, fetchedAt: new Date(T0).toISOString(), ageSeconds: 0, stale: false, cacheState: 'FRESH', launchLockedHeldOff: false, refreshOk: 1, refreshFailed: 0, consecutiveFailures: 0, breakerOpen: false, lastError: null });
    expect(h.consumer.evaluate(LOCKED)).toMatchObject({ enabled: true, reason: 'default', heldOff: false });
    expect(h.consumer.evaluate(ORDINARY_ON)).toMatchObject({ enabled: true });
    // conditional request carried the previous etag
    expect((h.requests[0].init.headers as Record<string, string>)['If-None-Match']).toBe('"v7:kiorly"');

    const persisted = await store.load();
    expect(persisted).toMatchObject({ product: PRODUCT, etag: '"v8:kiorly"', fetchedAt: new Date(T0).toISOString(), lastError: null });
    expect((persisted?.payload as FlagSnapshot).version).toBe(8);

    // a fresh process started from the same persisted cache serves v8 as FRESH
    const restarted = harness({ store });
    expect(await restarted.consumer.loadPersisted()).toBe(true);
    expect(restarted.consumer.cacheState()).toBe('FRESH');
    expect(restarted.consumer.meta()).toMatchObject({ version: 8, launchLockedHeldOff: false });
    expect(restarted.consumer.evaluate(LOCKED)).toMatchObject({ enabled: true });
  });

  it('304 Not Modified re-anchors fetchedAt without replacing the snapshot and keeps sending the etag', async () => {
    const store = new MemoryFlagSnapshotStore();
    await store.save(stored(buildSnapshot({ version: 7 }), T0 - 20 * MIN));
    const h = harness({ store });
    expect(await h.consumer.loadPersisted()).toBe(true);
    expect(h.consumer.cacheState()).toBe('STALE');
    h.respondWith(async () => new Response(null, { status: 304 }));
    expect(await h.consumer.refresh('poll')).toBe(true);
    expect(h.consumer.cacheState()).toBe('FRESH');
    expect(h.consumer.meta()).toMatchObject({ version: 7, fetchedAt: new Date(T0).toISOString(), ageSeconds: 0, refreshOk: 1, refreshFailed: 0, lastError: null });
    expect((h.requests[0].init.headers as Record<string, string>)['If-None-Match']).toBe('"v7:kiorly"');
    expect((await store.load())?.fetchedAt).toBe(new Date(T0).toISOString());
    expect(h.consumer.evaluate(LOCKED)).toMatchObject({ enabled: true });
  });

  it('poll breaker: 3 consecutive failures open it, ticks skip polls until the 5 minute probe, a successful probe closes it', async () => {
    const store = new MemoryFlagSnapshotStore();
    await store.save(stored(buildSnapshot({ version: 7 }), T0));
    const h = harness({ store });
    expect(await h.consumer.loadPersisted()).toBe(true);
    h.respondWith(async () => {
      throw new TypeError('fetch failed');
    });

    expect(await h.consumer.tick()).toBe(false);
    expect(h.consumer.meta()).toMatchObject({ refreshFailed: 1, consecutiveFailures: 1, breakerOpen: false, cacheState: 'FRESH', version: 7 });
    expect(await h.consumer.tick()).toBe(false);
    expect(h.consumer.meta()).toMatchObject({ refreshFailed: 2, consecutiveFailures: 2, breakerOpen: false });
    expect(await h.consumer.tick()).toBe(false);
    expect(h.consumer.meta()).toMatchObject({ refreshFailed: 3, consecutiveFailures: 3, breakerOpen: true });
    expect(h.requests).toHaveLength(3);

    // breaker open: polls are skipped until nextProbeAt = last failure + BREAKER_PROBE_MS
    expect(await h.consumer.tick()).toBe(false);
    expect(h.requests).toHaveLength(3);
    h.advance(BREAKER_PROBE_MS - 1);
    expect(await h.consumer.tick()).toBe(false);
    expect(h.requests).toHaveLength(3);
    expect(h.consumer.meta()).toMatchObject({ consecutiveFailures: 3, breakerOpen: true, refreshFailed: 3 });

    // probe at the deadline goes through; success closes the breaker and restores the fresh snapshot
    h.advance(1);
    h.respondWith(async () => okSnapshot(buildSnapshot({ version: 8 }), '"v8:kiorly"'));
    expect(await h.consumer.tick()).toBe(true);
    expect(h.requests).toHaveLength(4);
    expect(h.consumer.cacheState()).toBe('FRESH');
    expect(h.consumer.meta()).toMatchObject({ version: 8, refreshOk: 1, refreshFailed: 3, consecutiveFailures: 0, breakerOpen: false, lastError: null, launchLockedHeldOff: false });
    expect(h.consumer.meta().breakerThreshold).toBe(BREAKER_THRESHOLD);

    // a timeout is classified without echoing the error message
    const timeout = new Error('upstream text must not be logged');
    timeout.name = 'TimeoutError';
    h.respondWith(async () => {
      throw timeout;
    });
    expect(await h.consumer.tick()).toBe(false);
    expect(h.consumer.meta().lastError).toBe('control plane request timed out');
    expect(h.logs.every((l) => !l.message.includes('upstream text'))).toBe(true);
  });

  it('manual refresh bypasses an open breaker and closes it on success', async () => {
    const store = new MemoryFlagSnapshotStore();
    await store.save(stored(buildSnapshot({ version: 7 }), T0));
    const h = harness({ store });
    await h.consumer.loadPersisted();
    h.respondWith(async () => {
      throw new TypeError('fetch failed');
    });
    for (let i = 0; i < 3; i++) await h.consumer.tick();
    expect(h.consumer.meta()).toMatchObject({ consecutiveFailures: 3, breakerOpen: true });
    expect(h.requests).toHaveLength(3);

    h.respondWith(async () => okSnapshot(buildSnapshot({ version: 9 }), '"v9:kiorly"'));
    expect(await h.consumer.refresh('manual')).toBe(true);
    expect(h.requests).toHaveLength(4);
    expect(h.consumer.meta()).toMatchObject({ version: 9, breakerOpen: false, consecutiveFailures: 0, refreshOk: 1, refreshFailed: 3, cacheState: 'FRESH' });
  });

  it('signs control-plane requests with the product key and never sends or logs the secret', async () => {
    const h = harness();
    h.respondWith(async () => okSnapshot(buildSnapshot({ version: 8 }), '"v8:kiorly"'));
    expect(await h.consumer.refresh('poll')).toBe(true);
    expect(h.requests).toHaveLength(1);
    const { url, init } = h.requests[0];
    expect(url).toBe(`http://control-plane.test${SNAPSHOT_PATH}?product=${PRODUCT}`);
    expect(init.method).toBe('GET');
    const headers = init.headers as Record<string, string>;
    expect(headers['X-Kiorly-Product-Key']).toBe(PRODUCT_KEY);
    expect(headers['X-Kiorly-Timestamp']).toBe(String(T0));
    expect(headers['X-Kiorly-Nonce']).toBe('synthetic-nonce');
    expect(headers.Accept).toBe('application/json');
    expect(headers['If-None-Match']).toBeUndefined();
    // independently verifies against the shared contract (path without query, empty body, fresh timestamp)
    expect(verifyControlPlaneRequest({ headers, method: 'GET', path: SNAPSHOT_PATH, secret: SECRET, now: T0 })).toEqual({ ok: true });
    expect(verifyControlPlaneRequest({ headers, method: 'GET', path: SNAPSHOT_PATH, secret: 'another-secret', now: T0 })).toEqual({ ok: false, reason: 'bad_signature' });
    expect(JSON.stringify(init)).not.toContain(SECRET);
    expect(JSON.stringify(h.logs)).not.toContain(SECRET);
    expect(JSON.stringify(h.logs)).not.toContain(PRODUCT_KEY);

    // the next refresh is conditional on the ETag the control plane returned
    h.respondWith(async () => new Response(null, { status: 304 }));
    expect(await h.consumer.refresh('poll')).toBe(true);
    expect((h.requests[1].init.headers as Record<string, string>)['If-None-Match']).toBe('"v8:kiorly"');
  });

  it('meta(), metrics() and logs carry state and counts only: no payload, no flag keys, no sentinel values', async () => {
    const sentinel = 'SYNTHETIC-PATIENT-01000000000-DO-NOT-LOG';
    const h = harness();
    await h.consumer.loadPersisted(); // baseline COLD
    h.respondWith(async () => okSnapshot(buildSnapshot({ version: 7, extraFlagKey: sentinel }), '"v7:kiorly"'));
    expect(await h.consumer.refresh('startup')).toBe(true);

    // free-text response bodies and error messages never reach lastError or logs
    h.advance(11 * MIN);
    h.respondWith(async () => new Response(sentinel, { status: 503 }));
    expect(await h.consumer.refresh('poll')).toBe(false);
    expect(h.consumer.meta().lastError).toBe('control plane responded 503');
    h.respondWith(async () => new Response(JSON.stringify({ product: sentinel, version: 1, generatedAt: 'x', flags: [], signature: 'x' }), { status: 200 }));
    expect(await h.consumer.refresh('poll')).toBe(false);
    expect(h.consumer.meta().lastError).toBe('invalid snapshot: unexpected product');

    // failures move FRESH -> STALE -> EXPIRED with age (one state log per transition)
    h.advance(25 * HOUR);
    h.respondWith(async () => {
      throw new TypeError(sentinel);
    });
    expect(await h.consumer.tick()).toBe(false);
    expect(h.consumer.cacheState()).toBe('EXPIRED');

    h.respondWith(async () => okSnapshot(buildSnapshot({ version: 8, extraFlagKey: sentinel }), '"v8:kiorly"'));
    h.advance(BREAKER_PROBE_MS);
    expect(await h.consumer.tick()).toBe(true);
    expect(h.consumer.cacheState()).toBe('FRESH');

    const meta = h.consumer.meta();
    expect(Object.keys(meta).sort()).toEqual([...META_KEYS].sort());
    expect(JSON.stringify(meta)).not.toContain(sentinel);
    expect(JSON.stringify(h.consumer.metrics())).not.toContain(sentinel);
    for (const line of h.logs) {
      expect(line.message).not.toContain(sentinel);
      expect(line.message).not.toContain(LOCKED);
      expect(line.message).not.toContain(ORDINARY_ON);
      expect(line.message).not.toContain(ORDINARY_OFF);
    }
    const transitions = h.logs.filter((l) => l.message.startsWith('flag cache state')).map((l) => l.message.replace(/ version=.*$/, ''));
    expect(transitions).toEqual([
      'flag cache state COLD -> FRESH',
      'flag cache state FRESH -> STALE',
      'flag cache state STALE -> EXPIRED',
      'flag cache state EXPIRED -> FRESH',
    ]);
    expect(h.logs.filter((l) => l.message.includes('EXPIRED -> FRESH'))[0].level).toBe('log');
    expect(meta).toMatchObject({ cacheState: 'FRESH', version: 8, refreshOk: 2, refreshFailed: 3, consecutiveFailures: 0, breakerOpen: false, launchLockedHeldOff: false, lastError: null });
  });

  it('unverified cache diagnostics are never loaded into meta() and a malformed persisted etag is dropped', async () => {
    const squatter = 'SYNTHETIC-UNVERIFIED-CACHE-DIAGNOSTIC';
    const store = new MemoryFlagSnapshotStore();
    await store.save(stored(buildSnapshot({ version: 7 }), T0 - HOUR, { lastError: squatter, etag: 'bad etag\r\nX-Injected: 1' }));
    const h = harness({ store });
    expect(await h.consumer.loadPersisted()).toBe(true);
    expect(h.consumer.meta().lastError).toBeNull();
    expect(JSON.stringify(h.consumer.meta())).not.toContain(squatter);
    h.respondWith(async () => okSnapshot(buildSnapshot({ version: 8 }), '"v8:kiorly"'));
    expect(await h.consumer.refresh('poll')).toBe(true);
    expect((h.requests[0].init.headers as Record<string, string>)['If-None-Match']).toBeUndefined();
  });

  it('GET /health/service surface carries meta() as flagSnapshot (same PHI-free record)', async () => {
    const h = harness();
    await h.consumer.loadPersisted();
    const saved = { role: process.env.KIORLY_SERVICE_ROLE, mode: process.env.KIORLY_PORT_TRANSPORT };
    process.env.KIORLY_SERVICE_ROLE = 'provider';
    process.env.KIORLY_PORT_TRANSPORT = 'inprocess';
    try {
      const body = new ProviderHealthController(h.consumer).service();
      expect(body.flagSnapshot).toEqual(h.consumer.meta());
      expect(body.flagSnapshot).toMatchObject({ managed: true, cacheState: 'COLD', launchLockedHeldOff: true, refreshOk: 0, refreshFailed: 0, breakerOpen: false });
      expect(Object.keys(body.flagSnapshot as object).sort()).toEqual([...META_KEYS].sort());
      expect(new ProviderHealthController().service().flagSnapshot).toBeNull();
    } finally {
      for (const [key, value] of [['KIORLY_SERVICE_ROLE', saved.role], ['KIORLY_PORT_TRANSPORT', saved.mode]] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});

describe('AH-B8 phase 2: anti-rollback, expired OFF, cold default, hard validity', () => {
  const withLkg = async (version: number, env: Record<string, string | undefined> = {}) => {
    const store = new MemoryFlagSnapshotStore();
    await store.save(stored(buildSnapshot({ version }), T0));
    const h = harness({ store, env });
    expect(await h.consumer.loadPersisted()).toBe(true);
    return { h, store };
  };

  it('an older validly signed snapshot never replaces a newer applied one; the LKG is kept, counted and logged', async () => {
    const { h, store } = await withLkg(10);
    h.respondWith(async () => okSnapshot(buildSnapshot({ version: 7, gateSatisfied: false })));
    expect(await h.consumer.refresh('poll')).toBe(false);
    expect(h.consumer.meta()).toMatchObject({ version: 10, rejectedRollback: 1, refreshFailed: 1, lastError: 'snapshot version 7 is lower than the applied 10: refused (anti-rollback)' });
    expect(h.consumer.evaluate(LOCKED)).toMatchObject({ enabled: true });
    expect((await store.load())?.payload).toMatchObject({ version: 10 });
    expect(h.logs.some((l) => l.level === 'warn' && l.message.includes('refused (anti-rollback)'))).toBe(true);
  });

  it('an equal version is idempotent and a higher one is applied', async () => {
    const { h } = await withLkg(10);
    h.respondWith(async () => okSnapshot(buildSnapshot({ version: 10 })));
    expect(await h.consumer.refresh('poll')).toBe(true);
    expect(h.consumer.meta()).toMatchObject({ version: 10, rejectedRollback: 0, refreshOk: 1 });
    h.respondWith(async () => okSnapshot(buildSnapshot({ version: 11 })));
    expect(await h.consumer.refresh('poll')).toBe(true);
    expect(h.consumer.meta()).toMatchObject({ version: 11, rejectedRollback: 0 });
  });

  it('a version reset is accepted only through KIORLY_FLAGS_ACCEPT_VERSION_RESET=<product> and is logged', async () => {
    const wrong = await withLkg(10, { KIORLY_FLAGS_ACCEPT_VERSION_RESET: 'another-product' });
    wrong.h.respondWith(async () => okSnapshot(buildSnapshot({ version: 3 })));
    expect(await wrong.h.consumer.refresh('poll')).toBe(false);
    expect(wrong.h.consumer.meta().version).toBe(10);
    const ok = await withLkg(10, { KIORLY_FLAGS_ACCEPT_VERSION_RESET: PRODUCT });
    ok.h.respondWith(async () => okSnapshot(buildSnapshot({ version: 3 })));
    expect(await ok.h.consumer.refresh('poll')).toBe(true);
    expect(ok.h.consumer.meta()).toMatchObject({ version: 3, rejectedRollback: 0 });
    expect(ok.h.logs.some((l) => l.message.includes('version reset accepted by operator override'))).toBe(true);
  });

  it('a failure inside the version check falls back to the last good snapshot and is logged', async () => {
    const { h } = await withLkg(10);
    h.respondWith(async () => okSnapshot({ ...buildSnapshot({ version: 12 }), version: 1.5 } as unknown as FlagSnapshot));
    expect(await h.consumer.refresh('poll')).toBe(false);
    expect(h.consumer.meta()).toMatchObject({ version: 10, refreshFailed: 1 });
    expect(h.logs.some((l) => l.level === 'warn' && l.message.includes('keeping last-known'))).toBe(true);
    expect(h.consumer.evaluate(ORDINARY_ON)).toMatchObject({ enabled: true });
  });

  it('an OFF whose expiresAt has passed stays OFF on this consumer, and is lifted only by a newer verified snapshot', async () => {
    const unsigned = (version: number, off: boolean) => {
      const u = { product: PRODUCT, version, generatedAt: '2026-12-22T09:00:00.000Z', flags: [{ key: ORDINARY_ON, class: 'MODULE', scopes: ['global'], dependsOn: [], launchLocked: false, gateSatisfied: true, values: off ? { global: 'OFF' } : {}, ...(off ? { expiresAt: new Date(T0 - HOUR).toISOString() } : {}) }] };
      return { ...u, signature: signSnapshot(SECRET, u as unknown as Record<string, unknown>) } as unknown as FlagSnapshot;
    };
    const store = new MemoryFlagSnapshotStore();
    await store.save(stored(unsigned(5, true), T0));
    const h = harness({ store });
    expect(await h.consumer.loadPersisted()).toBe(true);
    expect(h.consumer.evaluate(ORDINARY_ON)).toMatchObject({ enabled: false, reason: 'global_off' });
    h.respondWith(async () => okSnapshot(unsigned(6, false)));
    expect(await h.consumer.refresh('poll')).toBe(true);
    expect(h.consumer.evaluate(ORDINARY_ON)).toMatchObject({ enabled: true });
  });

  it('cold start: ordinary ON, launch-locked and real-channel classes and unknown keys stay closed', async () => {
    const h = harness();
    await h.consumer.loadPersisted();
    expect(h.consumer.evaluate(ORDINARY_ON)).toMatchObject({ enabled: true, reason: 'cold_default' });
    expect(h.consumer.evaluate(LOCKED)).toMatchObject({ enabled: false, heldOff: true });
    expect(h.consumer.evaluate(ORDINARY_OFF)).toMatchObject({ enabled: false, reason: 'cold_no_snapshot' });
    expect(h.consumer.evaluate('not.a.catalogue.key')).toMatchObject({ enabled: false, reason: 'cold_no_snapshot' });
    expect(h.consumer.meta().coldDefaultReads).toBe(1);
  });

  it('72 h hard validity: reads past it are counted, ordinary values stay last-known and launch-locked stays closed', async () => {
    const store = new MemoryFlagSnapshotStore();
    await store.save(stored(buildSnapshot({ version: 7 }), T0 - 73 * HOUR));
    const h = harness({ store });
    expect(await h.consumer.loadPersisted()).toBe(true);
    expect(h.consumer.evaluate(ORDINARY_ON)).toMatchObject({ enabled: true });
    expect(h.consumer.evaluate(ORDINARY_OFF)).toMatchObject({ enabled: false, reason: 'global_off' });
    expect(h.consumer.evaluate(LOCKED)).toMatchObject({ enabled: false, heldOff: true });
    expect(h.consumer.meta().expiredHeldReads).toBe(3);
    expect(providerFlagSnapshotConfig(h.env).hardValidityMs).toBe(72 * HOUR);
  });
});

describe('W218: shared consumer wiring (provider settings pinned) and the accepted behaviour changes', () => {
  const cfgOf = (env: Record<string, string | undefined>) => providerFlagSnapshotConfig(env);

  it('provider settings: product default, URL and credential names, strict shape, 24 h bound, 72 h hard validity, breaker, 8 s timeout', () => {
    const c = cfgOf({ KIORLY_FLAGS_SECRET: SECRET, KIORLY_CONTROL_PLANE_URL: 'http://control-plane.test/' });
    expect(c).toMatchObject({ product: 'kiorly', controlPlaneUrl: 'http://control-plane.test', productKey: 'ff_kiorly_dev', snapshotPath: SNAPSHOT_PATH, strictShape: true, maxStaleMs: 24 * HOUR, hardValidityMs: 72 * HOUR, timeoutMs: 8000, backoff: 'breaker', pollMs: 30_000, expiredOffHold: 'always', gateSatisfiedMaxStaleMs: null });
    expect(cfgOf({ KIORLY_FLAGS_URL: 'http://legacy.test', KIORLY_FLAGS_PRODUCT: 'other', KIORLY_FLAGS_PRODUCT_KEY: 'k1' })).toMatchObject({ controlPlaneUrl: 'http://legacy.test', product: 'other', productKey: 'k1' });
    expect(cfgOf({ KIORLY_FLAGS_MAX_STALE_MS: '0' }).maxStaleMs).toBeNull();
  });

  it('the shared module\'s NEW env switches cannot loosen the provider: sticky OFF stays always, no gate-satisfied extension', async () => {
    const c = cfgOf({ KIORLY_FLAGS_HOLD_EXPIRED_OFF: '0', KIORLY_FLAGS_GATE_SATISFIED_MAX_STALE_MS: String(100 * HOUR) });
    expect(c.expiredOffHold).toBe('always');
    expect(c.gateSatisfiedMaxStaleMs).toBeNull();
    // behaviour, not only config: a 25 h old snapshot with a satisfied non-MFA launch-locked flag is still held OFF at EXPIRED
    const store = new MemoryFlagSnapshotStore();
    await store.save(stored(buildSnapshot({ version: 7, gateSatisfied: true }), T0 - 25 * HOUR));
    const h = harness({ store, env: { KIORLY_FLAGS_HOLD_EXPIRED_OFF: '0', KIORLY_FLAGS_GATE_SATISFIED_MAX_STALE_MS: String(100 * HOUR) } });
    expect(await h.consumer.loadPersisted()).toBe(true);
    expect(h.consumer.cacheState()).toBe('EXPIRED');
    expect(h.consumer.evaluate(LOCKED)).toMatchObject({ enabled: false, reason: 'launch_locked_held_off', heldOff: true });
  });

  it('an old-format cache file written by the former local store loads unchanged (schemaVersion 1, same fields)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'psvc-old-cache-'));
    try {
      const file = join(dir, 'provider-flag-snapshot.json');
      // literal record exactly as the former local FileFlagSnapshotStore wrote it
      writeFileSync(file, `${JSON.stringify(stored(buildSnapshot({ version: 12 }), T0 - 2 * MIN, { etag: '"v12:kiorly"' }))}\n`, { mode: 0o600 });
      const h = harness({ store: new FileFlagSnapshotStore(file) });
      expect(await h.consumer.loadPersisted()).toBe(true);
      expect(h.consumer.meta()).toMatchObject({ version: 12, cacheState: 'FRESH', fetchedAt: new Date(T0 - 2 * MIN).toISOString() });
      expect(h.consumer.evaluate(LOCKED)).toMatchObject({ enabled: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // D-PSV-1 (accepted by the coordinator, W218): no control plane URL plus a verified snapshot reads FRESH instead of ageing to EXPIRED.
  describe('D-PSV-1: no control plane URL, verified persisted snapshot', () => {
    const noUrl = { KIORLY_CONTROL_PLANE_URL: undefined, KIORLY_FLAGS_URL: undefined };

    it('stays FRESH however old it is (nothing is expected to refresh it) and polls nothing', async () => {
      const store = new MemoryFlagSnapshotStore();
      await store.save(stored(buildSnapshot({ version: 7 }), T0 - 30 * 24 * HOUR));
      const h = harness({ store, env: noUrl });
      expect(await h.consumer.loadPersisted()).toBe(true);
      expect(h.consumer.cacheState()).toBe('FRESH');
      h.consumer.startPolling();
      expect(h.requests).toHaveLength(0);
      h.consumer.stopPolling();
    });

    it('cannot open anything the signed snapshot keeps closed: gate not satisfied and explicit OFF stay OFF', async () => {
      const store = new MemoryFlagSnapshotStore();
      await store.save(stored(buildSnapshot({ version: 7, gateSatisfied: false }), T0 - 30 * 24 * HOUR));
      const h = harness({ store, env: noUrl });
      await h.consumer.loadPersisted();
      expect(h.consumer.evaluate(LOCKED)).toMatchObject({ enabled: false });
      expect(h.consumer.evaluate(ORDINARY_OFF)).toMatchObject({ enabled: false, reason: 'global_off' });
    });

    it('a persisted copy that does not verify (no secret, wrong secret, edited gate bit) is ignored: COLD or UNMANAGED, never FRESH', async () => {
      const good = buildSnapshot({ version: 7, gateSatisfied: false });
      const flipped = { ...good, flags: good.flags.map((f) => (f.key === LOCKED ? { ...f, gateSatisfied: true } : f)) } as FlagSnapshot;
      for (const [name, env, payload] of [
        ['no secret', { ...noUrl, KIORLY_FLAGS_SECRET: undefined }, good],
        ['wrong secret', { ...noUrl, KIORLY_FLAGS_SECRET: 'some-other-secret' }, good],
        ['edited gate bit', { ...noUrl }, flipped],
      ] as const) {
        const store = new MemoryFlagSnapshotStore();
        await store.save(stored(payload, T0));
        const h = harness({ store, env });
        expect(await h.consumer.loadPersisted()).toBe(false);
        expect(['COLD', 'UNMANAGED']).toContain(h.consumer.cacheState());
        expect(h.consumer.evaluate(LOCKED).enabled).toBe(false);
        expect(h.consumer.cacheState()).not.toBe('FRESH');
        void name;
      }
    });
  });
});

describe('provider flag snapshot persisted LKG store', () => {
  let dir: string;
  const cacheFile = () => join(dir, 'nested', 'flag-snapshot.json');

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'provider-flag-snapshot-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('resolves KIORLY_FLAGS_CACHE_FILE or defaults under <cwd>/.cache', () => {
    expect(flagSnapshotCacheFile({ KIORLY_FLAGS_CACHE_FILE: 'relative/cache.json' }, PROVIDER_CACHE_FILE_NAME)).toBe(resolve('relative/cache.json'));
    expect(flagSnapshotCacheFile({}, PROVIDER_CACHE_FILE_NAME)).toBe(resolve(process.cwd(), '.cache', 'provider-flag-snapshot.json'));
  });

  it('missing file means no cache; saves are atomic, mode 0600, and round-trip through a new consumer', async () => {
    const store = new FileFlagSnapshotStore(cacheFile());
    expect(await store.load()).toBeNull();

    const h = harness({ store });
    h.respondWith(async () => okSnapshot(buildSnapshot({ version: 8 }), '"v8:kiorly"'));
    expect(await h.consumer.refresh('manual')).toBe(true);
    const raw = JSON.parse(readFileSync(cacheFile(), 'utf8')) as StoredFlagSnapshot;
    expect(raw).toMatchObject({ schemaVersion: CACHE_SCHEMA_VERSION, product: PRODUCT, etag: '"v8:kiorly"', fetchedAt: new Date(T0).toISOString(), lastError: null });
    expect((raw.payload as FlagSnapshot).version).toBe(8);
    expect(statSync(cacheFile()).mode & 0o777).toBe(0o600);
    expect(readdirSync(dirname(cacheFile()))).toEqual(['flag-snapshot.json']);

    // restart with the control plane down: the persisted LKG copy is served without any network call
    const restarted = harness({ store: new FileFlagSnapshotStore(cacheFile()) });
    expect(await restarted.consumer.loadPersisted()).toBe(true);
    expect(restarted.consumer.cacheState()).toBe('FRESH');
    expect(restarted.consumer.meta()).toMatchObject({ version: 8, fetchedAt: new Date(T0).toISOString(), launchLockedHeldOff: false });
    expect(restarted.consumer.evaluate(LOCKED)).toMatchObject({ enabled: true, heldOff: false });
    expect(restarted.consumer.evaluate(ORDINARY_OFF)).toMatchObject({ enabled: false, reason: 'global_off' });
    expect(restarted.requests).toHaveLength(0);
  });

  it('a tampered persisted file (gate bit flipped without re-signing) is ignored -> COLD, launch-locked OFF', async () => {
    const store = new FileFlagSnapshotStore(cacheFile());
    const h = harness({ store });
    h.respondWith(async () => okSnapshot(buildSnapshot({ version: 8, gateSatisfied: false }), '"v8:kiorly"'));
    expect(await h.consumer.refresh('manual')).toBe(true);

    const raw = JSON.parse(readFileSync(cacheFile(), 'utf8')) as StoredFlagSnapshot;
    const payload = raw.payload as FlagSnapshot;
    raw.payload = { ...payload, flags: payload.flags.map((f) => (f.key === LOCKED ? { ...f, gateSatisfied: true } : f)) };
    writeFileSync(cacheFile(), JSON.stringify(raw));

    const h2 = harness({ store: new FileFlagSnapshotStore(cacheFile()) });
    expect(await h2.consumer.loadPersisted()).toBe(false);
    expect(h2.consumer.cacheState()).toBe('COLD');
    expect(h2.consumer.getSnapshot()).toBeNull();
    expect(h2.consumer.meta()).toMatchObject({ managed: true, version: null, cacheState: 'COLD', launchLockedHeldOff: true });
    expect(h2.consumer.evaluate(LOCKED)).toMatchObject({ enabled: false, reason: 'cold_no_snapshot', heldOff: true });
    expect(h2.logs.map((l) => l.message)).toContain('Persisted flag snapshot failed signature verification; ignoring the cache');
  });

  it('an unreadable or corrupt cache file starts COLD instead of crashing and logs no file content', async () => {
    const sentinel = 'SYNTHETIC-PATIENT-01000000000-CORRUPT';
    mkdirSync(dirname(cacheFile()), { recursive: true });
    writeFileSync(cacheFile(), sentinel);
    const h = harness({ store: new FileFlagSnapshotStore(cacheFile()) });
    expect(await h.consumer.loadPersisted()).toBe(false);
    expect(h.consumer.cacheState()).toBe('COLD');
    expect(h.consumer.meta()).toMatchObject({ version: null, launchLockedHeldOff: true, lastError: null });
    expect(h.consumer.evaluate(LOCKED)).toMatchObject({ enabled: false, heldOff: true });
    expect(h.logs.map((l) => l.message)).toContain('Could not load the persisted flag snapshot; starting without a cache');
    expect(JSON.stringify(h.logs)).not.toContain(sentinel);

    // wrong envelope shape is rejected by the store as well
    writeFileSync(cacheFile(), JSON.stringify({ schemaVersion: 99 }));
    await expect(new FileFlagSnapshotStore(cacheFile()).load()).rejects.toThrow('flag snapshot cache has an unexpected shape');
  });
});

describe('AH-B8 P3: snapshot consumer as a shadow decision overlay', () => {
  it('passes the consumer decision through and the shared comparator counts agree / disagree / skip', async () => {
    const store = new MemoryFlagSnapshotStore();
    await store.save(stored(buildSnapshot({ version: 7 }), T0));
    const h = harness({ store });
    await h.consumer.loadPersisted();
    const overlay = snapshotOverlay(h.consumer);
    flagShadowStats.reset();
    shadowCompare(overlay, ORDINARY_ON, {}, true);
    shadowCompare(overlay, ORDINARY_OFF, {}, true); // snapshot has a global OFF here, local says ON: disagreement
    expect(flagShadowStats.view()).toMatchObject({ compared: 2, agreed: 1, disagreed: 1, skipped: 0, disagreementKeys: [ORDINARY_OFF] });

    const cold = harness();
    await cold.consumer.loadPersisted();
    flagShadowStats.reset();
    shadowCompare(snapshotOverlay(cold.consumer), ORDINARY_ON, {}, true);
    shadowCompare(snapshotOverlay(cold.consumer), LOCKED, {}, false);
    expect(flagShadowStats.view()).toMatchObject({ compared: 0, skipped: 2, disagreed: 0 });
    flagShadowStats.reset();
  });
});
