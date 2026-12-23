/**
 * Provider-side signed flag snapshot consumer with a persisted last-known-good (LKG) cache.
 *
 * Leaf module: imports only `@kiorly/contracts` (shared evaluator + signing) and its own store/contract files.
 * No barrel, no Prisma, no other provider module, so it cannot join the port-config barrel cycle (DEFECT-05).
 *
 * Behaviour (G12 / plan row 3):
 *  - the poll fetches the signed product snapshot (HMAC product-key request, ETag/304, 30 s default) and persists
 *    only snapshots whose signature verifies; a failed poll keeps the last-known-good copy (fail-static);
 *  - cacheState: UNMANAGED (no control plane, no snapshot) / COLD (managed, nothing usable) / FRESH / STALE / EXPIRED;
 *  - bounded staleness: beyond KIORLY_FLAGS_MAX_STALE_MS (default 24 h, 0 = unbounded) launch-locked flags evaluate
 *    OFF while ordinary flags keep their last-known values; a managed cold start has no snapshot at all and fails
 *    closed for every flag (launch-locked included) - never fail-open;
 *  - a persisted cache or a response that fails signature verification is ignored (COLD / last-known kept);
 *  - poll circuit breaker: after 3 consecutive failures, polls back off to one probe every 5 minutes; any success
 *    (manual or probe) closes it;
 *  - AH-B8 phase 2 (W9 design D1-D5): a validly signed snapshot whose version is LOWER than the applied one is rejected
 *    (rejectedRollback, LKG kept, failure logged); an equal version is idempotent; a lower version is accepted only through the
 *    documented operator path KIORLY_FLAGS_ACCEPT_VERSION_RESET=<product> (logged); any error in the check falls back to the LKG;
 *  - a per-flag OFF `expiresAt` is never evaluated on this process's clock (OFF stays OFF until a newer verified snapshot);
 *  - managed COLD: ordinary flags (catalogue Module/AI, no launch lock, no org scope, ordinary dependencies) evaluate to the code
 *    default ON (`cold_default`); launch-locked, readiness, real-channel (Integration/Commercial) and unknown keys stay CLOSED;
 *  - hard validity 72 h (KIORLY_FLAGS_HARD_VALIDITY_MS): beyond it reads are counted (expiredHeldReads); ordinary values stay last-known;
 *  - meta()/metrics()/logs carry state and counts only - never flag payloads, values, request headers or PHI.
 */
import { randomUUID } from 'node:crypto';
import {
  CATALOGUE_CODE_DEFAULTS,
  FLAG_CATALOGUE,
  evaluateFlag,
  lookupCodeDefault,
  signControlPlaneRequest,
  verifySnapshot,
  type FlagDecision,
  type FlagReason,
  type SnapshotFlag,
} from '@kiorly/contracts';
import { DEFAULT_SNAPSHOT_PRODUCT, SNAPSHOT_PATH, validateSnapshotShape, type FlagSnapshot } from './flag-snapshot';
import { CACHE_SCHEMA_VERSION, type FlagSnapshotStore, type StoredFlagSnapshot } from './flag-snapshot-store';

/** UNMANAGED: no control plane configured and no snapshot. COLD: managed, no usable snapshot/cache. */
export type SnapshotCacheState = 'UNMANAGED' | 'COLD' | 'FRESH' | 'STALE' | 'EXPIRED';
export type SnapshotRefreshSource = 'startup' | 'poll' | 'manual';

export const DEFAULT_POLL_MS = 30_000;
export const DEFAULT_STALE_MS = 10 * 60 * 1000;
/** Beyond this age launch-locked flags are held OFF; 0 disables the bound. Override: KIORLY_FLAGS_MAX_STALE_MS. */
export const DEFAULT_MAX_STALE_MS = 24 * 60 * 60 * 1000;
/** Hard validity of an applied snapshot (D4): beyond it reads are counted as expired-held; ordinary values stay last-known. Override: KIORLY_FLAGS_HARD_VALIDITY_MS. */
export const DEFAULT_HARD_VALIDITY_MS = 72 * 60 * 60 * 1000;
export const BREAKER_THRESHOLD = 3;
export const BREAKER_PROBE_MS = 5 * 60 * 1000;
export const DEFAULT_TIMEOUT_MS = 8_000;

export type SnapshotLogLevel = 'log' | 'warn';
export type SnapshotLog = (level: SnapshotLogLevel, message: string) => void;

export interface FlagSnapshotRuntime {
  /** fetch implementation (defaults to globalThis.fetch). */
  fetch?: typeof fetch;
  /** Clock in epoch milliseconds (defaults to Date.now); drives ages, breaker deadlines and timestamps. */
  now?: () => number;
  /** Nonce source for the HMAC request (defaults to randomUUID). */
  newNonce?: () => string;
  /** Log sink; messages are state/count strings built here, never payload text. */
  log?: SnapshotLog;
  timeoutMs?: number;
}

export interface SnapshotMeta {
  managed: boolean;
  product: string;
  version: number | null;
  generatedAt: string | null;
  /** ISO time of the last successful contact with the control plane (200 or 304). */
  fetchedAt: string | null;
  ageSeconds: number | null;
  /** Older than the stale alert threshold (STALE or EXPIRED). */
  stale: boolean;
  cacheState: SnapshotCacheState;
  /** True when launch-locked flags are held OFF: managed cold start (COLD) or beyond the bound (EXPIRED). */
  launchLockedHeldOff: boolean;
  /** Number of launch-locked evaluations that were held OFF since start (COLD/EXPIRED reads only). */
  launchLockedHeldOffReads: number;
  maxStaleSeconds: number | null;
  staleAfterSeconds: number;
  pollSeconds: number;
  breakerThreshold: number;
  breakerProbeSeconds: number;
  refreshOk: number;
  refreshFailed: number;
  consecutiveFailures: number;
  servedStaleReads: number;
  breakerOpen: boolean;
  lastError: string | null;
  /** Validly signed snapshots refused because their version was lower than the applied one (anti-rollback). */
  rejectedRollback: number;
  /** Ordinary-flag reads answered with the code default ON on a managed cold start. */
  coldDefaultReads: number;
  /** Reads served after the 72 h hard validity (last-known values). */
  expiredHeldReads: number;
}

/** Flat, PHI-free metric record for logs/scrapers; 1/0 for booleans, null for "not applicable". */
export interface FlagSnapshotMetrics {
  managed: number;
  cacheState: SnapshotCacheState;
  version: number | null;
  ageSeconds: number | null;
  refreshOk: number;
  refreshFailed: number;
  consecutiveFailures: number;
  servedStaleReads: number;
  launchLockedHeldOff: number;
  launchLockedHeldOffReads: number;
  breakerOpen: number;
  maxStaleSeconds: number | null;
  rejectedRollback: number;
  coldDefaultReads: number;
  expiredHeldReads: number;
}

export type SnapshotDecisionReason = FlagReason | 'unmanaged' | 'cold_no_snapshot' | 'cold_default' | 'launch_locked_held_off';

export interface SnapshotEvalContext {
  market?: string;
  orgId?: string;
  entitled?: boolean;
  now?: number | Date;
  edition?: string;
  packs?: readonly string[];
}

export interface SnapshotFlagDecision extends Omit<FlagDecision, 'reason'> {
  reason: SnapshotDecisionReason;
  launchLocked: boolean;
  /** True when this consumer has authority (managed): false answers must not be mistaken for an OFF decision on UNMANAGED. */
  enforced: boolean;
  /** True when the flag is OFF because of launch-locked hold-off (COLD or EXPIRED). */
  heldOff: boolean;
}

class SnapshotRefreshError extends Error {}

const isTimeoutLike = (e: unknown): boolean => e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');

const CATALOGUE_BY_KEY = new Map<string, (typeof FLAG_CATALOGUE)[number]>(FLAG_CATALOGUE.map((f) => [f.key, f]));

/** Cold-start ordinary class (D2): Module/AI, not launch-locked, no org scope or edition, every dependency ordinary too. Anything else is closed. */
function isColdOrdinary(key: string, depth = 0): boolean {
  if (depth > 8) return false;
  const e = CATALOGUE_BY_KEY.get(key);
  if (!e || e.launchLocked) return false;
  const cls: string = e.class;
  if (cls !== 'Module' && cls !== 'AI') return false;
  if (('orgScope' in e && e.orgScope) || ('edition' in e && e.edition)) return false;
  return e.dependsOn.every((d) => isColdOrdinary(d, depth + 1));
}

const isLaunchLockedClass = (cls: unknown): boolean => typeof cls === 'string' && cls.toUpperCase().replace(/[^A-Z]/g, '') === 'LAUNCHLOCKED';

export class FlagSnapshotConsumer {
  private snapshot: FlagSnapshot | null = null;
  private byKey = new Map<string, SnapshotFlag>();
  /** The verified snapshot with per-flag `expiresAt` removed: the evaluator must never lift an OFF on this process's clock (D5). The signed payload is untouched. */
  private evalShape: FlagSnapshot | null = null;
  private rejectedRollback = 0;
  private coldDefaultReads = 0;
  private expiredHeldReads = 0;
  private etag: string | null = null;
  private fetchedAt: number | null = null;
  private lastError: string | null = null;
  private readonly startedAt: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private refreshing: Promise<boolean> | null = null;
  private refreshOk = 0;
  private refreshFailed = 0;
  private consecutiveFailures = 0;
  private servedStaleReads = 0;
  private launchLockedHeldOffReads = 0;
  private lastState: SnapshotCacheState | null = null;
  private nextProbeAt = 0;

  constructor(
    private readonly store: FlagSnapshotStore,
    private readonly runtime: FlagSnapshotRuntime = {},
    private readonly env: Record<string, string | undefined> = process.env,
  ) {
    this.startedAt = this.now();
  }

  // ---- configuration -------------------------------------------------------------------------------------------

  private get fetchImpl(): typeof fetch {
    return this.runtime.fetch ?? globalThis.fetch;
  }

  private now(): number {
    return this.runtime.now ? this.runtime.now() : Date.now();
  }

  private nonce(): string {
    return this.runtime.newNonce ? this.runtime.newNonce() : randomUUID();
  }

  private emit(level: SnapshotLogLevel, message: string): void {
    if (this.runtime.log) {
      this.runtime.log(level, message);
    } else if (level === 'warn') {
      console.warn(`[provider-flag-snapshot] ${message}`);
    } else {
      console.log(`[provider-flag-snapshot] ${message}`);
    }
  }

  private envValue(name: string): string | undefined {
    return this.env[name]?.trim() || undefined;
  }

  /** Control plane base URL (KIORLY_CONTROL_PLANE_URL or KIORLY_FLAGS_URL); unset means no polling. */
  controlPlaneUrl(): string | null {
    return (this.envValue('KIORLY_CONTROL_PLANE_URL') ?? this.envValue('KIORLY_FLAGS_URL') ?? '').replace(/\/+$/, '') || null;
  }

  /** Snapshot product (KIORLY_FLAGS_PRODUCT, default `kiorly`). */
  product(): string {
    return this.envValue('KIORLY_FLAGS_PRODUCT') ?? DEFAULT_SNAPSHOT_PRODUCT;
  }

  /** Product key id sent as X-Kiorly-Product-Key; dev default mirrors the control-plane seed naming. */
  productKey(): string {
    return this.envValue('KIORLY_FLAGS_PRODUCT_KEY') ?? `ff_${this.product()}_dev`;
  }

  /** Product secret used for request signing and snapshot verification. Never logged, never defaulted. */
  private secret(): string | null {
    return this.envValue('KIORLY_FLAGS_SECRET') ?? null;
  }

  pollMs(): number {
    const n = Number(this.envValue('KIORLY_FLAGS_POLL_MS'));
    return Number.isFinite(n) && n >= 1000 ? n : DEFAULT_POLL_MS;
  }

  staleMs(): number {
    const n = Number(this.envValue('KIORLY_FLAGS_STALE_ALERT_MS'));
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_STALE_MS;
  }

  /** Maximum snapshot age before launch-locked flags are held OFF; null = unbounded (KIORLY_FLAGS_MAX_STALE_MS=0). */
  maxStaleMs(): number | null {
    const raw = this.envValue('KIORLY_FLAGS_MAX_STALE_MS');
    if (raw === undefined) return DEFAULT_MAX_STALE_MS;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return DEFAULT_MAX_STALE_MS;
    return n === 0 ? null : n;
  }

  /** Hard validity bound in ms (D4, default 72 h); invalid or non-positive values fall back to the default. */
  hardValidityMs(): number {
    const n = Number(this.envValue('KIORLY_FLAGS_HARD_VALIDITY_MS'));
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_HARD_VALIDITY_MS;
  }

  /** Documented version-reset path: the operator sets KIORLY_FLAGS_ACCEPT_VERSION_RESET to this consumer's product name for the run that must accept a lower version. */
  private versionResetAllowed(): boolean {
    return this.envValue('KIORLY_FLAGS_ACCEPT_VERSION_RESET') === this.product();
  }

  /** Anti-rollback (D1/D3): compare an incoming verified snapshot with the applied one. */
  private versionVerdict(incoming: FlagSnapshot): 'accept' | 'rollback' {
    const current = this.snapshot?.version;
    if (current == null || !Number.isInteger(incoming.version)) return Number.isInteger(incoming.version) ? 'accept' : 'rollback';
    if (incoming.version >= current) return 'accept'; // equal is idempotent: same version, same content
    if (this.versionResetAllowed()) {
      this.emit('warn', `Flag snapshot version reset accepted by operator override (from ${current} to ${incoming.version})`);
      return 'accept';
    }
    return 'rollback';
  }

  timeoutMs(): number {
    if (this.runtime.timeoutMs !== undefined) return this.runtime.timeoutMs;
    const n = Number(this.envValue('KIORLY_FLAGS_TIMEOUT_MS'));
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_TIMEOUT_MS;
  }

  /** Managed: a control plane is configured or a verified snapshot (from cache) exists. */
  isManaged(): boolean {
    return this.snapshot != null || this.controlPlaneUrl() != null;
  }

  // ---- lifecycle -----------------------------------------------------------------------------------------------

  /** Sets the transition baseline without logging, so the first refresh after a cold/tampered boot logs COLD -> FRESH. */
  private primeStateBaseline(): void {
    if (this.lastState === null) this.lastState = this.cacheState();
  }

  /** Loads the persisted LKG copy (signature-verified) without touching the network. */
  async loadPersisted(): Promise<boolean> {
    let row: StoredFlagSnapshot | null;
    try {
      row = await this.store.load();
    } catch {
      this.emit('warn', 'Could not load the persisted flag snapshot; starting without a cache');
      this.primeStateBaseline();
      return false;
    }
    if (!row) {
      this.primeStateBaseline();
      return false;
    }
    const product = this.product();
    if (row.product !== product) {
      this.emit('warn', 'Persisted flag snapshot belongs to another product; ignoring the cache');
      this.primeStateBaseline();
      return false;
    }
    const shapeError = validateSnapshotShape(row.payload, product);
    if (shapeError) {
      this.emit('warn', `Persisted flag snapshot is invalid (${shapeError}); ignoring the cache`);
      this.primeStateBaseline();
      return false;
    }
    const snap = row.payload as FlagSnapshot;
    const secret = this.secret();
    if (!secret) {
      this.emit('warn', 'Persisted flag snapshot cannot be verified without KIORLY_FLAGS_SECRET; ignoring the cache');
      this.primeStateBaseline();
      return false;
    }
    if (!verifySnapshot(secret, snap as unknown as Record<string, unknown>)) {
      // A cache that does not verify is not trusted: start cold (launch-locked stay OFF) and let the poll refill it.
      this.emit('warn', 'Persisted flag snapshot failed signature verification; ignoring the cache');
      this.primeStateBaseline();
      return false;
    }
    const fetchedAt = Date.parse(row.fetchedAt);
    if (!Number.isFinite(fetchedAt)) {
      this.emit('warn', 'Persisted flag snapshot has no valid fetchedAt; ignoring the cache');
      this.primeStateBaseline();
      return false;
    }
    // Only the signature-verified payload and the age anchor are trusted from disk. The cache file is provider-owned
    // but not HMAC-covered as a whole, so free-text diagnostics (lastError) and the conditional-request ETag are never
    // loaded from it: meta().lastError is populated by live refresh failures only, and a malformed ETag is dropped.
    const safeEtag = row.etag && /^[\x21-\x7e]{1,256}$/.test(row.etag) ? row.etag : null;
    this.setCurrent(snap, safeEtag, fetchedAt);
    this.lastError = null;
    this.logTransition();
    return true;
  }

  /** Starts the poll timer (and one startup refresh) when a control plane is configured. Safe to call twice. */
  startPolling(): void {
    if (this.timer || !this.controlPlaneUrl()) return;
    void this.refresh('startup');
    this.timer = setInterval(() => {
      void this.tick();
    }, this.pollMs());
    this.timer.unref?.();
  }

  stopPolling(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  // ---- cache state ---------------------------------------------------------------------------------------------

  /** Cache state at `now` (pure read; no side effects). */
  cacheState(now = this.now()): SnapshotCacheState {
    if (!this.isManaged()) return 'UNMANAGED';
    if (!this.snapshot) return 'COLD';
    const age = now - (this.fetchedAt ?? this.startedAt);
    const max = this.maxStaleMs();
    if (max != null && age > max) return 'EXPIRED';
    return age > this.staleMs() ? 'STALE' : 'FRESH';
  }

  /** True when launch-locked flags must evaluate OFF: managed cold start or beyond the staleness bound. */
  holdsLaunchLockedOff(now = this.now()): boolean {
    const st = this.cacheState(now);
    return st === 'COLD' || st === 'EXPIRED';
  }

  private breakerOpen(): boolean {
    return this.consecutiveFailures >= BREAKER_THRESHOLD;
  }

  private logTransition(): void {
    const st = this.cacheState();
    if (st === this.lastState) return;
    const prev = this.lastState;
    this.lastState = st;
    if (prev === null && st === 'FRESH') return;
    const line = `flag cache state ${prev ?? '-'} -> ${st} version=${this.snapshot?.version ?? '-'} failures=${this.consecutiveFailures}`;
    if (st === 'FRESH') this.emit('log', `${line} (control plane recovered)`);
    else this.emit('warn', line);
  }

  private setCurrent(snap: FlagSnapshot, etag: string | null, fetchedAt: number): void {
    this.snapshot = snap;
    this.byKey = new Map(snap.flags.map((f) => [f.key, f as SnapshotFlag]));
    this.evalShape = { ...snap, flags: snap.flags.map(({ expiresAt: _expiresAt, ...rest }) => rest) } as unknown as FlagSnapshot;
    this.etag = etag;
    this.fetchedAt = fetchedAt;
  }

  // ---- refresh / poll -------------------------------------------------------------------------------------------

  /** Returns true when the control plane answered with a verified snapshot or 304; false on any failure (LKG kept). */
  refresh(source: SnapshotRefreshSource = 'manual'): Promise<boolean> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.doRefresh(source).finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  /**
   * One poll attempt. The circuit breaker skips the network call while open and before nextProbeAt
   * (BREAKER_PROBE_MS after the last failure); a probe at/after the deadline goes through.
   */
  async tick(): Promise<boolean> {
    const now = this.now();
    if (this.breakerOpen() && now < this.nextProbeAt) {
      this.logTransition();
      return false;
    }
    const ok = await this.refresh('poll');
    this.logTransition();
    return ok;
  }

  private async doRefresh(source: SnapshotRefreshSource): Promise<boolean> {
    const base = this.controlPlaneUrl();
    if (!base) return false;
    const attemptAt = this.now();
    try {
      const secret = this.secret();
      if (!secret) throw new SnapshotRefreshError('flag snapshot secret is not configured');
      const product = this.product();
      const signed = signControlPlaneRequest({
        productKey: this.productKey(),
        productSecret: secret,
        method: 'GET',
        path: SNAPSHOT_PATH,
        timestamp: String(this.now()),
        nonce: this.nonce(),
      });
      const headers: Record<string, string> = { Accept: 'application/json', ...signed.headers };
      if (this.etag) headers['If-None-Match'] = this.etag;

      let res: Response;
      try {
        res = await this.fetchImpl(`${base}${SNAPSHOT_PATH}?product=${encodeURIComponent(product)}`, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(this.timeoutMs()),
        });
      } catch (e) {
        throw new SnapshotRefreshError(isTimeoutLike(e) ? 'control plane request timed out' : 'control plane request failed');
      }

      if (res.status === 304) {
        this.fetchedAt = this.now();
        this.lastError = null;
        this.noteSuccess();
        await this.persistCurrent(attemptAt);
        return true;
      }
      if (!res.ok) throw new SnapshotRefreshError(`control plane responded ${res.status}`);

      let body: unknown;
      try {
        body = await res.json();
      } catch {
        throw new SnapshotRefreshError('invalid snapshot: response is not JSON');
      }
      const shapeError = validateSnapshotShape(body, product);
      if (shapeError) throw new SnapshotRefreshError(`invalid snapshot: ${shapeError}`);
      const snap = body as FlagSnapshot;
      if (!verifySnapshot(secret, snap as unknown as Record<string, unknown>)) {
        throw new SnapshotRefreshError('snapshot signature mismatch');
      }

      let verdict: 'accept' | 'rollback';
      try {
        verdict = this.versionVerdict(snap);
      } catch {
        throw new SnapshotRefreshError('snapshot version check failed');
      }
      if (verdict === 'rollback') {
        this.rejectedRollback++;
        throw new SnapshotRefreshError('snapshot rollback rejected');
      }

      const etag = res.headers?.get?.('etag') ?? null;
      this.setCurrent(snap, etag, this.now());
      this.lastError = null;
      this.noteSuccess();
      await this.persistCurrent(attemptAt);
      return true;
    } catch (e) {
      this.lastError = e instanceof SnapshotRefreshError ? e.message : 'flag snapshot refresh failed';
      this.refreshFailed++;
      this.consecutiveFailures++;
      this.nextProbeAt = this.now() + BREAKER_PROBE_MS;
      this.emit('warn', `Flag snapshot refresh (${source}) failed, keeping last-known: ${this.lastError}`);
      this.logTransition();
      await this.persistCurrent(attemptAt);
      return false;
    }
  }

  private noteSuccess(): void {
    this.refreshOk++;
    this.consecutiveFailures = 0;
    this.nextProbeAt = 0;
    this.logTransition();
  }

  private async persistCurrent(attemptAt: number): Promise<void> {
    if (!this.snapshot || this.fetchedAt == null) return;
    const record: StoredFlagSnapshot = {
      schemaVersion: CACHE_SCHEMA_VERSION,
      product: this.product(),
      etag: this.etag,
      payload: this.snapshot,
      fetchedAt: new Date(this.fetchedAt).toISOString(),
      lastAttemptAt: new Date(attemptAt).toISOString(),
      lastError: this.lastError,
    };
    try {
      await this.store.save(record);
    } catch {
      // Persistence is best-effort while the process is alive; the verified snapshot stays served from memory.
      this.emit('warn', 'Could not persist the flag snapshot; serving from memory until the cache is writable');
    }
  }

  // ---- evaluation ----------------------------------------------------------------------------------------------

  getFlag(key: string): SnapshotFlag | undefined {
    return this.byKey.get(key);
  }

  getSnapshot(): FlagSnapshot | null {
    return this.snapshot;
  }

  /** True when the snapshot marks the key launch-locked (or the catalogue code default does). */
  isLaunchLocked(key: string): boolean {
    const flag = this.byKey.get(key);
    if (flag) return flag.launchLocked || isLaunchLockedClass(flag.class);
    return lookupCodeDefault(CATALOGUE_CODE_DEFAULTS, key)?.launchLocked === true;
  }

  /**
   * Evaluates a flag against the verified snapshot with the LKG rules:
   *  - UNMANAGED: no authority; `enforced=false`, `enabled=false` (defer to the local evaluator, never grants here);
   *  - COLD (managed, no usable snapshot): every flag fails closed (`cold_no_snapshot`), launch-locked held OFF;
   *  - FRESH/STALE: the shared contracts evaluator over the snapshot (any-OFF-wins, entitlement, gate, dependencies);
   *  - EXPIRED: ordinary flags keep their last-known snapshot values; launch-locked flags are forced OFF.
   * Reads in STALE/EXPIRED increment servedStaleReads; held-off launch-locked reads increment launchLockedHeldOffReads.
   */
  evaluate(key: string, ctx: SnapshotEvalContext = {}): SnapshotFlagDecision {
    const nowMs = typeof ctx.now === 'number' ? ctx.now : ctx.now instanceof Date ? ctx.now.getTime() : this.now();
    const state = this.cacheState(nowMs);
    const launchLocked = this.isLaunchLocked(key);

    if (state === 'UNMANAGED') {
      return { key, enabled: false, reason: 'unmanaged', launchLocked, enforced: false, heldOff: false };
    }
    if (state === 'COLD' || !this.snapshot) {
      if (isColdOrdinary(key)) {
        this.coldDefaultReads++;
        return { key, enabled: true, reason: 'cold_default', launchLocked: false, enforced: true, heldOff: false };
      }
      const heldOff = launchLocked;
      if (heldOff) this.launchLockedHeldOffReads++;
      return { key, enabled: false, reason: 'cold_no_snapshot', launchLocked, enforced: true, heldOff };
    }

    if (state === 'STALE' || state === 'EXPIRED') this.servedStaleReads++;
    if (nowMs - (this.fetchedAt ?? this.startedAt) > this.hardValidityMs()) this.expiredHeldReads++;
    const base = evaluateFlag(this.evalShape ?? this.snapshot, key, {
      market: ctx.market,
      orgId: ctx.orgId,
      entitled: ctx.entitled,
      now: nowMs,
      edition: ctx.edition,
      packs: ctx.packs,
    });
    const heldOff = state === 'EXPIRED' && launchLocked;
    if (!heldOff) return { ...base, launchLocked, enforced: true, heldOff: false };

    this.launchLockedHeldOffReads++;
    if (!base.enabled) return { ...base, launchLocked: true, enforced: true, heldOff: true };
    return { key, enabled: false, reason: 'launch_locked_held_off', launchLocked: true, enforced: true, heldOff: true };
  }

  /** Convenience boolean: false unless a verified snapshot currently enables the flag (UNMANAGED included). */
  isEnabled(key: string, ctx: SnapshotEvalContext = {}): boolean {
    return this.evaluate(key, ctx).enabled;
  }

  // ---- observability (PHI-free: state, versions, timestamps and counts only) -----------------------------------

  meta(now = this.now()): SnapshotMeta {
    const state = this.cacheState(now);
    const ageMs = this.fetchedAt != null ? Math.max(0, now - this.fetchedAt) : null;
    const max = this.maxStaleMs();
    return {
      managed: this.isManaged(),
      product: this.product(),
      version: this.snapshot?.version ?? null,
      generatedAt: this.snapshot?.generatedAt ?? null,
      fetchedAt: this.fetchedAt != null ? new Date(this.fetchedAt).toISOString() : null,
      ageSeconds: ageMs == null ? null : Math.floor(ageMs / 1000),
      stale: ageMs != null && ageMs > this.staleMs(),
      cacheState: state,
      launchLockedHeldOff: state === 'COLD' || state === 'EXPIRED',
      launchLockedHeldOffReads: this.launchLockedHeldOffReads,
      maxStaleSeconds: max == null ? null : Math.floor(max / 1000),
      staleAfterSeconds: Math.floor(this.staleMs() / 1000),
      pollSeconds: Math.floor(this.pollMs() / 1000),
      breakerThreshold: BREAKER_THRESHOLD,
      breakerProbeSeconds: Math.floor(BREAKER_PROBE_MS / 1000),
      refreshOk: this.refreshOk,
      refreshFailed: this.refreshFailed,
      consecutiveFailures: this.consecutiveFailures,
      servedStaleReads: this.servedStaleReads,
      breakerOpen: this.breakerOpen(),
      lastError: this.lastError,
      rejectedRollback: this.rejectedRollback,
      coldDefaultReads: this.coldDefaultReads,
      expiredHeldReads: this.expiredHeldReads,
    };
  }

  metrics(now = this.now()): FlagSnapshotMetrics {
    const m = this.meta(now);
    return {
      managed: m.managed ? 1 : 0,
      cacheState: m.cacheState,
      version: m.version,
      ageSeconds: m.ageSeconds,
      refreshOk: m.refreshOk,
      refreshFailed: m.refreshFailed,
      consecutiveFailures: m.consecutiveFailures,
      servedStaleReads: m.servedStaleReads,
      launchLockedHeldOff: m.launchLockedHeldOff ? 1 : 0,
      launchLockedHeldOffReads: m.launchLockedHeldOffReads,
      breakerOpen: m.breakerOpen ? 1 : 0,
      maxStaleSeconds: m.maxStaleSeconds,
      rejectedRollback: m.rejectedRollback,
      coldDefaultReads: m.coldDefaultReads,
      expiredHeldReads: m.expiredHeldReads,
    };
  }
}
