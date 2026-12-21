import { randomBytes, randomUUID } from 'node:crypto';
import { includedHostOf, parseIncludedHost } from '../host-core';
import { DomainError, type Actor, type OwnerNotifier, type ProviderDomainsConfig, type ProviderDomainsService, noopNotifier } from '../provider-domains.service';
import { SLUG_QUARANTINE_DAYS, transition, type SiteRecord } from '../registry-core';
import type { RegistryRepo } from '../registry.port';
import { extendExpiry, isLive, newExpiry, withinLimit, type ReservationPolicy, type ReservationPurpose, type ReservationRecord } from './reservation-core';
import { checkSlug, type ReservedNameRegistry, type SlugVerdict } from './slug-policy';
import { deriveSlugState, type SlugState } from './slug-state-core';
import { PurposeBusyError, SlugHeldError, type RedirectRecord, type RedirectRepo, type ReservationRepo, type ReviewRepo } from './subdomain.port';

export type SubdomainErrorCode =
  | 'SITE_NOT_FOUND' | 'RESERVATION_NOT_FOUND' | 'NAME_NOT_ALLOWED' | 'NAME_TAKEN' | 'REVIEW_REQUIRED' | 'RATE_LIMITED' | 'PURPOSE_NOT_ALLOWED' | 'RESERVATION_EXPIRED' | 'EXTENSION_REFUSED'
  | 'VERIFICATION_FAILED' | 'RENAME_FAILED' | 'FORBIDDEN' | 'REDIRECT_NOT_FOUND';
export class SubdomainError extends Error { constructor(public readonly code: SubdomainErrorCode, message: string, public readonly detail?: Record<string, unknown>) { super(message); } }

/** Proves a new included host is ready to serve BEFORE the switch. The default checks configuration; a hosted probe is bound where an ingress exists. */
export interface HostVerifier { verify(host: string): Promise<{ ok: boolean; reason?: string }> }
export class ConfigHostVerifier implements HostVerifier {
  constructor(private readonly cfg: Pick<ProviderDomainsConfig, 'includedZone' | 'wildcardCertRef' | 'platformZones'>) {}
  async verify(host: string) {
    if (!this.cfg.includedZone) return { ok: false, reason: 'NO_INCLUDED_ZONE' };
    if (!this.cfg.wildcardCertRef) return { ok: false, reason: 'NO_WILDCARD_CERTIFICATE' }; // never assume a parent zone's certificate covers this environment's zone
    return parseIncludedHost(host, [this.cfg.includedZone]) ? { ok: true } : { ok: false, reason: 'NOT_UNDER_INCLUDED_ZONE' };
  }
}

/** Answer of the availability check. `state` is the contract; `reason` is a stable code. Nothing here names the holder of a taken name. */
export type AvailabilityState = 'AVAILABLE' | 'INVALID' | 'RESERVED_NAME' | 'TAKEN' | 'TEMPORARILY_HELD' | 'YOURS' | 'HELD_BY_YOU' | 'REVIEW_REQUIRED' | 'RATE_LIMITED';
export interface AvailabilityResult {
  state: AvailabilityState; reason: string | null; slug: string; host: string | null; suggestions: string[];
  /** Echo of the caller's counter so a debounced UI can discard late answers. */
  seq: number | null; debounceMs: number; retryAfterMs: number | null; checkedAt: string; reservation: { id: string; expiresAt: string } | null;
}
const iso = (d: Date) => d.toISOString();
const DEBOUNCE_MS = 350;

export class SubdomainLifecycleService {
  private readonly checkLog = new Map<string, number[]>();
  constructor(
    private readonly domains: ProviderDomainsService, private readonly registry: RegistryRepo, private readonly reservations: ReservationRepo, private readonly redirects: RedirectRepo,
    private readonly reviews: ReviewRepo, private readonly names: ReservedNameRegistry, private readonly cfg: ProviderDomainsConfig, private readonly policy: ReservationPolicy,
    private readonly verifier: HostVerifier, private readonly notifier: OwnerNotifier = noopNotifier, private readonly clock: () => Date = () => new Date(),
  ) {}

  // ───────────── authorisation (same rule as V5-A: another tenant's id answers like "does not exist") ─────────────
  private async siteFor(actor: Actor, siteId: string): Promise<SiteRecord> {
    const s = await this.registry.getSite(siteId);
    if (!s || !(actor.ops || actor.system || actor.organizationIds.includes(s.organizationId))) throw new SubdomainError('SITE_NOT_FOUND', 'site not found');
    return s;
  }
  private async reservationFor(actor: Actor, id: string): Promise<{ r: ReservationRecord; site: SiteRecord }> {
    const r = await this.reservations.get(id);
    if (!r) throw new SubdomainError('RESERVATION_NOT_FOUND', 'reservation not found');
    try { return { r, site: await this.siteFor(actor, r.siteId) }; } catch { throw new SubdomainError('RESERVATION_NOT_FOUND', 'reservation not found'); }
  }
  private audit(siteId: string, event: string, actor: Actor, detail?: Record<string, unknown>, host?: string) { return this.registry.addAudit({ siteId, event, actor: actor.sub, host: host ?? null, detail: detail ?? null }); }

  // ───────────── 07: availability ─────────────
  /** Read-only: creates no reservation, writes nothing. `siteId` (optional) lets the answer say YOURS or HELD_BY_YOU. */
  async check(actor: Actor, input: { slug: unknown; siteId?: string | null; market?: string; seq?: number | null }): Promise<AvailabilityResult> {
    const now = this.clock();
    const base = (o: Partial<AvailabilityResult> & Pick<AvailabilityResult, 'state'>): AvailabilityResult => ({
      reason: null, slug: typeof input.slug === 'string' ? input.slug.trim().toLowerCase() : '', host: null, suggestions: [], seq: typeof input.seq === 'number' ? input.seq : null,
      debounceMs: DEBOUNCE_MS, retryAfterMs: null, checkedAt: iso(now), reservation: null, ...o,
    });
    const key = actor.sub;
    const log = (this.checkLog.get(key) ?? []).filter((t) => t > now.getTime() - this.policy.checkLimit.windowMs);
    if (!withinLimit(log, now, this.policy.checkLimit)) return base({ state: 'RATE_LIMITED', reason: 'TOO_MANY_CHECKS', retryAfterMs: this.policy.checkLimit.windowMs });
    log.push(now.getTime()); this.checkLog.set(key, log);

    let site: SiteRecord | null = null;
    if (input.siteId) site = await this.siteFor(actor, input.siteId);
    const market = site?.market ?? input.market ?? 'EG';
    const verdict = checkSlug(input.slug, this.names);
    if (verdict.verdict === 'INVALID') return base({ state: 'INVALID', reason: verdict.reason, suggestions: [] });
    if (verdict.verdict === 'RESERVED' || verdict.verdict === 'IMPERSONATION') return base({ state: 'RESERVED_NAME', reason: 'NOT_AVAILABLE_FOR_PROVIDERS', suggestions: await this.suggest(String(input.slug), market) }); // category never disclosed
    const slug = (verdict as Extract<SlugVerdict, { verdict: 'OK' | 'REVIEW' }>).verdict === 'OK' ? (verdict as { slug: string }).slug : String(input.slug).trim().toLowerCase();
    const host = includedHostOf(slug, this.cfg.includedZone);
    const out = await this.stateOf(slug, site, now);
    if (out.state === 'ACTIVE' && out.holderSiteId === site?.siteId) return base({ state: 'YOURS', slug, host });
    if (verdict.verdict === 'REVIEW') {
      const rv = await this.reviews.get(slug);
      if (!(rv && rv.status === 'APPROVED' && site && rv.siteId === site.siteId)) return base({ state: 'REVIEW_REQUIRED', reason: rv?.status === 'REJECTED' ? 'REVIEW_REJECTED' : 'NEEDS_PLATFORM_REVIEW', slug, host, suggestions: await this.suggest(slug, market) });
    }
    switch (out.state) {
      case 'AVAILABLE': return base({ state: 'AVAILABLE', slug, host });
      case 'RESERVED': {
        if (site && out.holderSiteId === site.siteId) { const r = await this.reservations.activeBySlug(slug); return base({ state: 'HELD_BY_YOU', slug, host, reservation: r ? { id: r.id, expiresAt: r.expiresAt } : null }); }
        return base({ state: 'TEMPORARILY_HELD', reason: 'HELD_BY_ANOTHER_REQUEST', slug, host, suggestions: await this.suggest(slug, market) });
      }
      case 'QUARANTINED': case 'REDIRECTING':
        if (site && out.holderSiteId === site.siteId) return base({ state: 'AVAILABLE', reason: 'YOUR_PREVIOUS_NAME', slug, host });
        return base({ state: 'TAKEN', reason: 'NOT_AVAILABLE', slug, host, suggestions: await this.suggest(slug, market) });
      case 'REVIEW_REQUIRED': return base({ state: 'REVIEW_REQUIRED', reason: 'NEEDS_PLATFORM_REVIEW', slug, host });
      default: return base({ state: 'TAKEN', reason: 'NOT_AVAILABLE', slug, host, suggestions: await this.suggest(slug, market) });
    }
  }
  /** Deterministic: same input and same registry state give the same list. Only names that pass the policy and are free are returned. No model is involved. */
  async suggest(slug: string, market: string, count = 3): Promise<string[]> {
    const base = slug.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 30);
    if (base.length < 2) return [];
    const m = market.toLowerCase().replace(/[^a-z]/g, '').slice(0, 3);
    const raw = [...(m ? [`${base}-${m}`] : []), `${base}-clinic`, `${base}-care`, ...Array.from({ length: 6 }, (_, i) => `${base}-${i + 2}`)].map((s) => s.slice(0, 40));
    const now = this.clock();
    const taken = await this.registry.takenSlugs(raw, now);
    const out: string[] = [];
    for (const c of raw) {
      if (taken.has(c) || out.includes(c) || checkSlug(c, this.names).verdict !== 'OK') continue;
      if ((await this.stateOf(c, null, now)).state !== 'AVAILABLE') continue;
      out.push(c); if (out.length === count) break;
    }
    return out;
  }
  // kept for callers that want the V5-A flavour
  alternates(slug: string, market: string) { return this.domains.alternates(slug, market); }

  /** 09: the durable state of a name, from registry facts. */
  async stateOf(slug: string, forSite: SiteRecord | null, now = this.clock()): Promise<{ state: SlugState; holderSiteId: string | null }> {
    const site = await this.registry.getSiteBySlug(slug);
    const host = includedHostOf(slug, this.cfg.includedZone);
    const lookup = await this.registry.lookupHost(host);
    const holding = lookup?.bindings.find((b) => b.state !== 'DETACHED' && b.origin === 'INCLUDED');
    const q = await this.registry.getSlugQuarantine(slug);
    const realQ = q && q.reason !== 'RESERVED' ? q : null;
    const res = await this.reservations.activeBySlug(slug);
    const rv = await this.reviews.get(slug);
    void forSite;
    return deriveSlugState({
      activeSiteId: holding ? holding.siteId : site ? site.siteId : null,
      reservedForSiteId: res && isLive(res, now) ? res.siteId : null,
      quarantine: realQ ? { siteId: realQ.siteId, until: realQ.until, redirectUntil: realQ.redirectUntil ?? null } : null,
      reviewPending: rv?.status === 'PENDING',
    }, now);
  }

  // ───────────── 08: reservations ─────────────
  async reserve(actor: Actor, siteId: string, input: { slug: string; purpose?: ReservationPurpose; idempotencyKey?: string | null }): Promise<ReservationRecord> {
    const site = await this.siteFor(actor, siteId);
    const now = this.clock();
    const purpose: ReservationPurpose = input.purpose ?? (site.publication === 'UNPUBLISHED' ? 'INITIAL' : 'RENAME');
    if (purpose === 'INITIAL' && site.publication !== 'UNPUBLISHED') throw new SubdomainError('PURPOSE_NOT_ALLOWED', 'the initial name can only be reserved while the site is unpublished');
    const key = input.idempotencyKey ? String(input.idempotencyKey).slice(0, 80) : null;
    // idempotent replay first: same key returns the stored row, even after it ended
    const verdict = checkSlug(input.slug, this.names);
    if (verdict.verdict === 'INVALID') throw new SubdomainError('NAME_NOT_ALLOWED', 'name refused', { reason: verdict.reason });
    if (verdict.verdict === 'RESERVED' || verdict.verdict === 'IMPERSONATION') throw new SubdomainError('NAME_NOT_ALLOWED', 'this name is not available for providers', { reason: 'NOT_AVAILABLE_FOR_PROVIDERS' });
    const slug = String(input.slug).trim().toLowerCase();
    if (verdict.verdict === 'REVIEW') {
      const rv = await this.reviews.get(slug);
      if (!(rv && rv.status === 'APPROVED' && rv.siteId === siteId)) {
        if (!rv) { await this.reviews.open({ slug, siteId, organizationId: site.organizationId, reason: `${verdict.basis}:${verdict.category}`, status: 'PENDING', decidedBy: null, decidedAt: null, createdAt: iso(now) }); await this.audit(siteId, 'SLUG_REVIEW_OPENED', actor, { slug, basis: verdict.basis }); }
        throw new SubdomainError('REVIEW_REQUIRED', 'this name needs a platform review before it can be reserved', { slug, reason: rv?.status === 'REJECTED' ? 'REVIEW_REJECTED' : 'NEEDS_PLATFORM_REVIEW' });
      }
    }
    if (key) { /* replay handled by the repo's unique (siteId, idempotencyKey); also short-circuit when this site already holds this slug live */ }
    await this.expireDueFor(slug, siteId, purpose, now);
    const mine = await this.reservations.activeBySitePurpose(siteId, purpose);
    if (mine && mine.slug === slug && isLive(mine, now)) return mine; // same name again: idempotent, no new row, no new rate-limit charge
    const state = await this.stateOf(slug, site, now);
    if (state.state === 'RESERVED') { const held = await this.reservations.activeBySlug(slug); if (held && held.siteId === siteId && held.purpose === purpose && isLive(held, now)) return held; } // a concurrent identical request from this site stored it between our read and now: replay
    if (state.state === 'ACTIVE' && state.holderSiteId === siteId) throw new SubdomainError('NAME_TAKEN', 'this is already your name', { reason: 'YOURS' });
    if (state.state === 'ACTIVE' || state.state === 'RESERVED' || state.state === 'REVIEW_REQUIRED' || ((state.state === 'QUARANTINED' || state.state === 'REDIRECTING') && state.holderSiteId !== siteId)) {
      throw new SubdomainError('NAME_TAKEN', 'this name is not available', { reason: state.state === 'RESERVED' ? 'TEMPORARILY_HELD' : 'TAKEN', suggestions: await this.suggest(slug, site.market) });
    }
    if ((await this.reservations.countCreatedSince(site.organizationId, new Date(now.getTime() - this.policy.createLimit.windowMs))) >= this.policy.createLimit.max) throw new SubdomainError('RATE_LIMITED', 'too many reservations today', { retryAfterMs: this.policy.createLimit.windowMs });
    if (mine) await this.endReservation(actor, mine, 'RELEASED', 'REPLACED'); // one active per site and purpose: choosing another name releases the previous one
    const exp = newExpiry(now, this.policy);
    const rec: ReservationRecord = { id: randomUUID(), siteId, organizationId: site.organizationId, purpose, slug, status: 'ACTIVE', idempotencyKey: key, ...exp, extensions: 0, reminderSentAt: null, endedAt: null, createdAt: iso(now) };
    let created: ReservationRecord;
    try { created = await this.reservations.insertActive(rec); }
    catch (e) {
      if (e instanceof SlugHeldError) { const ex = await this.reservations.activeBySlug(slug); if (ex && ex.siteId === siteId && ex.purpose === purpose) return ex; } // concurrent identical request from the same site: replay
      if (e instanceof SlugHeldError) throw new SubdomainError('NAME_TAKEN', 'this name is temporarily held', { reason: 'TEMPORARILY_HELD' });
      if (e instanceof PurposeBusyError) return e.existing;
      throw e;
    }
    if (created.id !== rec.id) return created; // idempotent replay returned the stored row
    // Insert-then-verify closes the race with a concurrent V5-A rename/provision that took the same name between our check and our insert.
    const raced = await this.registry.getSiteBySlug(slug) ?? ((await this.registry.lookupHost(includedHostOf(slug, this.cfg.includedZone)))?.bindings.find((b) => b.state !== 'DETACHED' && b.siteId !== siteId) ?? null);
    if (raced) { await this.reservations.end(created.id, 'RELEASED', now); throw new SubdomainError('NAME_TAKEN', 'this name is not available', { reason: 'TAKEN' }); }
    await this.audit(siteId, 'SLUG_RESERVED', actor, { slug, purpose, reservationId: created.id, expiresAt: created.expiresAt });
    return created;
  }
  private async expireDueFor(slug: string, siteId: string, purpose: ReservationPurpose, now: Date) {
    for (const r of [await this.reservations.activeBySlug(slug), await this.reservations.activeBySitePurpose(siteId, purpose)]) {
      if (r && !isLive(r, now)) await this.endReservation({ sub: 'system:lazy-expiry', organizationIds: [], ops: true, system: true }, r, 'EXPIRED', 'LAZY');
    }
  }
  private async endReservation(actor: Actor, r: ReservationRecord, to: 'RELEASED' | 'EXPIRED' | 'CONSUMED', why: string): Promise<ReservationRecord | null> {
    const ended = await this.reservations.end(r.id, to, this.clock(), to === 'EXPIRED' ? this.clock() : undefined);
    if (ended) await this.audit(r.siteId, `SLUG_RESERVATION_${to}`, actor, { slug: r.slug, reservationId: r.id, why });
    return ended;
  }
  async extend(actor: Actor, reservationId: string): Promise<ReservationRecord> {
    const { r } = await this.reservationFor(actor, reservationId);
    const now = this.clock();
    const e = extendExpiry(r, now, this.policy);
    if (!e.ok) throw new SubdomainError(e.reason === 'NOT_LIVE' ? 'RESERVATION_EXPIRED' : 'EXTENSION_REFUSED', 'the reservation cannot be extended', { reason: e.reason });
    const next = await this.reservations.extend(r.id, r.extensions, e.expiresAt, now);
    if (!next) throw new SubdomainError('EXTENSION_REFUSED', 'the reservation changed; reload', { reason: 'CONCURRENT_CHANGE' });
    await this.audit(r.siteId, 'SLUG_RESERVATION_EXTENDED', actor, { reservationId: r.id, expiresAt: next.expiresAt, extensions: next.extensions });
    return next;
  }
  /** Idempotent: releasing an ended reservation returns it unchanged. */
  async release(actor: Actor, reservationId: string): Promise<ReservationRecord> {
    const { r } = await this.reservationFor(actor, reservationId);
    if (r.status !== 'ACTIVE') return r;
    await this.endReservation(actor, r, 'RELEASED', 'USER');
    return (await this.reservations.get(r.id))!;
  }
  async listReservations(actor: Actor, siteId: string): Promise<ReservationRecord[]> {
    await this.siteFor(actor, siteId); const now = this.clock();
    return (await this.reservations.listActiveBySite(siteId)).filter((r) => isLive(r, now));
  }
  /** Lazy cleanup is in reserve(); this is the background half: expire, remind. Idempotent, safe to run on many nodes. */
  async sweep(limit = 200): Promise<{ expired: string[]; reminded: string[] }> {
    const sys: Actor = { sub: 'system:subdomain-sweep', organizationIds: [], ops: true, system: true };
    const now = this.clock(); const expired: string[] = []; const reminded: string[] = [];
    for (const r of await this.reservations.listExpired(now, limit)) if (await this.endReservation(sys, r, 'EXPIRED', 'SWEEP')) expired.push(r.id);
    for (const r of await this.reservations.listNeedingReminder(now, this.policy.reminderBeforeMs, limit)) {
      await this.reservations.markReminder(r.id, now); // mark first: a crash after notify can at worst skip one reminder, never send two
      await this.notifier.notify(r.organizationId, 'SUBDOMAIN_RESERVATION_EXPIRING', { siteId: r.siteId, reservationId: r.id, expiresAt: r.expiresAt });
      reminded.push(r.id);
    }
    return { expired, reminded };
  }

  // ───────────── 10: rename without downtime ─────────────
  /**
   * Order matters and is the whole guarantee: (1) the reservation is live NOW on the server clock, (2) the new host is verified while the old one is still serving, (3) one atomic switch
   * in the registry (V5-A rename: new host first, primary moved, old detached only after). Any failure before (3) leaves the old name untouched; a failure inside (3) is rolled back by V5-A.
   * The old name keeps redirecting for the redirect period (default 30 days) and stays quarantined for 90.
   */
  async commitRename(actor: Actor, siteId: string, input: { reservationId: string }): Promise<{ site: SiteRecord; previousSlug: string; redirectUntil: string; quarantineUntil: string; purged: string[] }> {
    const site = await this.siteFor(actor, siteId);
    const { r } = await this.reservationFor(actor, input.reservationId);
    const now = this.clock();
    if (r.siteId !== siteId) throw new SubdomainError('RESERVATION_NOT_FOUND', 'reservation not found');
    if (!isLive(r, now)) { if (r.status === 'ACTIVE') await this.endReservation(actor, r, 'EXPIRED', 'AT_COMMIT'); throw new SubdomainError('RESERVATION_EXPIRED', 'the reservation expired; reserve the name again', { slug: r.slug }); }
    const host = includedHostOf(r.slug, this.cfg.includedZone);
    const v = await this.verifier.verify(host);
    if (!v.ok) { await this.audit(siteId, 'SLUG_RENAME_VERIFY_FAILED', actor, { slug: r.slug, reason: v.reason }, host); throw new SubdomainError('VERIFICATION_FAILED', 'the new address is not ready; your current address keeps working', { reason: v.reason }); }
    // Server-authoritative expiry: re-read the clock after the (possibly slow) verification.
    if (!isLive(r, this.clock())) { await this.endReservation(actor, r, 'EXPIRED', 'DURING_VERIFY'); throw new SubdomainError('RESERVATION_EXPIRED', 'the reservation expired while verifying', { slug: r.slug }); }
    const previousSlug = site.slug;
    let renamed;
    try { renamed = await this.domains.renameSlug(actor, siteId, r.slug); }
    catch (e) {
      await this.audit(siteId, 'SLUG_RENAME_FAILED', actor, { slug: r.slug, code: e instanceof DomainError ? e.code : 'ERROR' }, host);
      throw new SubdomainError('RENAME_FAILED', 'the rename could not be completed; your current address keeps working', { code: e instanceof DomainError ? e.code : 'ERROR' });
    }
    await this.endReservation(actor, r, 'CONSUMED', 'RENAMED');
    const q = await this.registry.getSlugQuarantine(previousSlug);
    return { site: renamed.site, previousSlug, redirectUntil: q?.redirectUntil ?? iso(now), quarantineUntil: q?.until ?? iso(new Date(now.getTime() + SLUG_QUARANTINE_DAYS * 86400_000)), purged: renamed.purged };
  }

  // ───────────── 11: release and reuse ─────────────
  /**
   * The site gives its included name up (site closed or withdrawn). Nothing keyed by the name survives: bindings detach, the name is quarantined for the previous holder with NO redirect,
   * QR redirect ids are revoked, cache tags purged. After the quarantine the name is plain AVAILABLE and a new owner gets a new site id; nothing of the old site is reachable from it.
   */
  async releaseSite(actor: Actor, siteId: string, reason = 'SITE_CLOSED'): Promise<{ released: string[]; quarantineUntil: string | null }> {
    const site = await this.siteFor(actor, siteId);
    const now = this.clock(); const released: string[] = [];
    if (site.publication !== 'WITHDRAWN') await this.domains.setPublication({ ...actor, ops: true, system: true }, siteId, 'WITHDRAWN');
    for (const b of await this.registry.listBindings(siteId)) {
      if (b.origin !== 'INCLUDED' || b.state === 'DETACHED') continue;
      const t = transition(b.state, 'DETACH');
      if (!t.ok) continue;
      await this.registry.updateBinding(b.bindingId, b.version, { state: 'DETACHED', detachedAt: iso(now) });
      await this.audit(siteId, 'DETACH', actor, { reason }, b.host);
      const inc = parseIncludedHost(b.host, [this.cfg.includedZone]);
      if (inc) { await this.registry.quarantineSlug({ slug: inc.slug, siteId, until: iso(new Date(now.getTime() + SLUG_QUARANTINE_DAYS * 86400_000)), reason: 'RELEASED', redirectUntil: iso(new Date(0)) }); released.push(inc.slug); }
    }
    // The global-unique site slug is freed too (tombstone: not a valid name, so it can never collide), otherwise the name could never be reused after quarantine.
    const fresh = await this.registry.getSite(siteId);
    if (fresh && !fresh.slug.startsWith('~')) await this.registry.updateSite(siteId, { slug: `~released-${siteId}`, publicationVersion: fresh.publicationVersion + 1 });
    for (const rd of await this.redirects.listBySite(siteId)) await this.redirects.revoke(rd.id, now);
    for (const r of await this.reservations.listActiveBySite(siteId)) await this.endReservation(actor, r, 'RELEASED', 'SITE_RELEASED');
    await this.audit(siteId, 'SITE_NAME_RELEASED', actor, { slugs: released, reason });
    return { released, quarantineUntil: released.length ? iso(new Date(now.getTime() + SLUG_QUARANTINE_DAYS * 86400_000)) : null };
  }

  // ───────────── stable QR redirect ids ─────────────
  async createQrRedirect(actor: Actor, siteId: string, label?: string): Promise<RedirectRecord> {
    await this.siteFor(actor, siteId);
    const rec = await this.redirects.create({ id: `r${randomBytes(12).toString('base64url')}`, siteId, kind: 'QR', label: label ? String(label).slice(0, 80) : null, revokedAt: null, createdAt: iso(this.clock()) });
    await this.audit(siteId, 'QR_REDIRECT_CREATED', actor, { redirectId: rec.id });
    return rec;
  }
  async listQrRedirects(actor: Actor, siteId: string) { await this.siteFor(actor, siteId); return this.redirects.listBySite(siteId); }
  async revokeQrRedirect(actor: Actor, siteId: string, id: string) {
    await this.siteFor(actor, siteId);
    const r = await this.redirects.get(id);
    if (!r || r.siteId !== siteId) throw new SubdomainError('REDIRECT_NOT_FOUND', 'redirect not found');
    await this.redirects.revoke(id, this.clock()); await this.audit(siteId, 'QR_REDIRECT_REVOKED', actor, { redirectId: id });
  }
  /** Public. Resolves by site id (never by slug) to the site's CURRENT primary host. A released and reused name can never receive an old code's traffic. */
  async resolveRedirect(id: string): Promise<{ kind: 'REDIRECT'; location: string } | { kind: 'NOT_FOUND' }> {
    const r = typeof id === 'string' && /^r[A-Za-z0-9_-]{16}$/.test(id) ? await this.redirects.get(id) : null;
    if (!r || r.revokedAt) return { kind: 'NOT_FOUND' };
    const site = await this.registry.getSite(r.siteId);
    if (!site || site.publication !== 'PUBLISHED') return { kind: 'NOT_FOUND' };
    const primary = (await this.registry.listBindings(site.siteId)).find((b) => b.isPrimary && (b.state === 'ACTIVE' || b.state === 'DEGRADED'));
    return primary ? { kind: 'REDIRECT', location: `https://${primary.host}/` } : { kind: 'NOT_FOUND' };
  }

  // ───────────── 12: review decisions (platform staff) ─────────────
  async decideReview(actor: Actor, slug: string, decision: 'APPROVED' | 'REJECTED') {
    if (!actor.ops && !actor.system) throw new SubdomainError('FORBIDDEN', 'platform staff only');
    const r = await this.reviews.decide(slug, decision, actor.sub, this.clock());
    if (!r) throw new SubdomainError('RESERVATION_NOT_FOUND', 'no pending review for this name');
    await this.audit(r.siteId, `SLUG_REVIEW_${decision}`, actor, { slug });
    return r;
  }
  async pendingReviews(actor: Actor, limit = 100) { if (!actor.ops && !actor.system) throw new SubdomainError('FORBIDDEN', 'platform staff only'); return this.reviews.listPending(Math.min(limit, 500)); }
}
