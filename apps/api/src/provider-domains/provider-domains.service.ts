import { randomUUID } from 'node:crypto';
import { alternateSlugs, includedHostOf, normalizeCustomHost, parseIncludedHost, validateSlug, type HostPolicy } from './host-core';
import {
  CHALLENGE_TTL_MS, GRACE_DEFAULT_DAYS, MAX_ROUTING_RETRIES, NO_TLS, SLUG_QUARANTINE_DAYS, SLUG_REDIRECT_DAYS, activationGuard, challengeRecordName, evaluateRouting, newChallenge, nextRetryAt, proofValue, transition, verifyProof,
  type BindingRecord, type ChallengeOperation, type DnsObservation, type DomainEvent, type Env, type RoutingExpectation, type SiteRecord,
} from './registry-core';
import { INGRESS_HEADERS, purgeTags, resolveHost, verifyIngress, type Resolution, type ResolveOptions } from './resolver-core';
import { HostTakenError, SlugTakenError, VersionConflictError, type RegistryRepo } from './registry.port';

/** Who is acting. The service authorises on `organizationIds` (tenant) and `ops` (platform staff); role mapping to these is done at the HTTP edge. */
export interface Actor { sub: string; organizationIds: readonly string[]; ops: boolean; system?: boolean }

export interface DnsProbe {
  txt(name: string): Promise<string[]>;
  routing(host: string): Promise<DnsObservation>;
}
export interface CachePurger { purge(tags: readonly string[], reason: string): Promise<void> }
export interface OwnerNotifier { notify(organizationId: string, event: string, detail: Record<string, unknown>): Promise<void> }
export const noopPurger: CachePurger = { purge: async () => undefined };
export const noopNotifier: OwnerNotifier = { notify: async () => undefined };

export interface ProviderDomainsConfig {
  env: Env;
  platformZones: readonly string[];
  /** Zone used for included subdomains of this environment (must be one of platformZones). */
  includedZone: string;
  /** Name (stable hostname) the provider's CNAME must point to. Null = not configured, custom connect refuses. */
  routingTarget: string | null;
  routingAddresses: readonly string[];
  platformAaaa: readonly string[];
  caaIssuers: readonly string[];
  challengeSecret: Buffer | string;
  ingressSecrets: ReadonlyArray<Buffer | string>;
  reservedHosts: ReadonlySet<string>;
  graceDays?: number;
  /** Days a renamed included slug keeps redirecting to the current primary (default 30). The 90-day quarantine is separate and longer. */
  slugRedirectDays?: number;
  /** Reference of the wildcard certificate covering the included zone (opaque). Null = unknown, recorded as such. */
  wildcardCertRef: string | null;
}

export type DomainErrorCode =
  | 'FORBIDDEN' | 'SITE_NOT_FOUND' | 'BINDING_NOT_FOUND' | 'SLUG_INVALID' | 'SLUG_TAKEN' | 'SLUG_QUARANTINED' | 'HOST_INVALID' | 'HOST_TAKEN' | 'ENTITLEMENT_REQUIRED' | 'CUSTOM_HOST_LIMIT'
  | 'ROUTING_NOT_CONFIGURED' | 'ILLEGAL_TRANSITION' | 'CONFLICT_RETRY' | 'PROOF_FAILED' | 'ROUTING_FAILED' | 'ACTIVATION_REFUSED' | 'NOT_CUSTOM' | 'CHALLENGE_NOT_CURRENT';
export class DomainError extends Error { constructor(public readonly code: DomainErrorCode, message: string, public readonly detail?: Record<string, unknown>) { super(message); } }

const iso = (d: Date) => d.toISOString();

export class ProviderDomainsService {
  constructor(
    private readonly repo: RegistryRepo, private readonly cfg: ProviderDomainsConfig, private readonly dns: DnsProbe,
    private readonly purger: CachePurger = noopPurger, private readonly notifier: OwnerNotifier = noopNotifier, private readonly clock: () => Date = () => new Date(),
  ) {}

  private get policy(): HostPolicy { return { platformZones: this.cfg.platformZones, allowFixtureTlds: this.cfg.env === 'local' || this.cfg.env === 'test' }; }
  private get resolveOpts(): ResolveOptions { return { reservedHosts: this.cfg.reservedHosts, noindexEnvironment: this.cfg.env !== 'prod' }; }

  // ───────────── authorisation ─────────────
  private async siteFor(actor: Actor, siteId: string): Promise<SiteRecord> {
    const site = await this.repo.getSite(siteId);
    // Same answer for "no such site" and "someone else's site": no existence oracle across tenants.
    if (!site || !(actor.ops || actor.system || actor.organizationIds.includes(site.organizationId))) throw new DomainError('SITE_NOT_FOUND', 'site not found');
    return site;
  }
  private async bindingFor(actor: Actor, bindingId: string): Promise<{ site: SiteRecord; b: BindingRecord }> {
    const b = await this.repo.getBinding(bindingId);
    if (!b) throw new DomainError('BINDING_NOT_FOUND', 'binding not found');
    try { return { site: await this.siteFor(actor, b.siteId), b }; } catch { throw new DomainError('BINDING_NOT_FOUND', 'binding not found'); }
  }
  private requireOps(actor: Actor) { if (!actor.ops && !actor.system) throw new DomainError('FORBIDDEN', 'platform staff only'); }

  private async step(actor: Actor, b: BindingRecord, event: DomainEvent, patch: Partial<BindingRecord> = {}, detail?: Record<string, unknown>): Promise<BindingRecord> {
    const t = transition(b.state, event);
    if (!t.ok) throw new DomainError('ILLEGAL_TRANSITION', `${event} not allowed from ${b.state}`, { state: b.state, event });
    try {
      const next = await this.repo.updateBinding(b.bindingId, b.version, { ...patch, state: t.to });
      await this.repo.addAudit({ siteId: b.siteId, bindingId: b.bindingId, host: b.host, event, fromState: b.state, toState: t.to, actor: actor.sub, detail: detail ?? null });
      return next;
    } catch (e) { if (e instanceof VersionConflictError) throw new DomainError('CONFLICT_RETRY', 'the domain changed while you were working; reload and retry'); throw e; }
  }
  private async purge(siteId: string, reason: string): Promise<string[]> {
    const tags = purgeTags(siteId, await this.repo.listBindings(siteId));
    await this.purger.purge(tags, reason);
    return tags;
  }

  // ───────────── sites and the included subdomain ─────────────
  /** Provision an UNPUBLISHED site with its included Kiorly subdomain. Idempotent per slug+organisation. Called on onboarding. */
  async provisionSite(actor: Actor, input: { organizationId: string; market: string; branchId?: string | null; slug: string; entitlement?: Partial<SiteRecord['entitlement']> }): Promise<{ site: SiteRecord; binding: BindingRecord }> {
    if (!actor.ops && !actor.system && !actor.organizationIds.includes(input.organizationId)) throw new DomainError('FORBIDDEN', 'not your organisation');
    const v = validateSlug(input.slug);
    if (!v.ok) throw new DomainError('SLUG_INVALID', `slug refused: ${v.reason}`, { reason: v.reason });
    const now = this.clock();
    const q = await this.repo.getSlugQuarantine(v.slug);
    if (q && Date.parse(q.until) > now.getTime()) throw new DomainError('SLUG_QUARANTINED', 'slug is reserved for its previous holder', { alternates: await this.alternates(v.slug, input.market) });
    const existing = await this.repo.getSiteBySlug(v.slug);
    if (existing) {
      if (existing.organizationId === input.organizationId && existing.branchId === (input.branchId ?? null)) {
        const b = (await this.repo.listBindings(existing.siteId)).find((x) => x.origin === 'INCLUDED' && x.state !== 'DETACHED');
        if (b) return { site: existing, binding: b };
      }
      throw new DomainError('SLUG_TAKEN', 'slug is taken', { alternates: await this.alternates(v.slug, input.market) });
    }
    const site: SiteRecord = {
      siteId: randomUUID(), organizationId: input.organizationId, market: input.market.toUpperCase(), branchId: input.branchId ?? null, slug: v.slug, publication: 'UNPUBLISHED', publicationVersion: 1,
      entitlement: { state: 'ACTIVE', customDomain: 'NONE', maxCustomHosts: 0, graceUntil: null, ...input.entitlement }, marketplace: 'NONE', createdAt: iso(now), updatedAt: iso(now),
    };
    let created: SiteRecord;
    try { created = await this.repo.createSite(site); } catch (e) { if (e instanceof SlugTakenError) throw new DomainError('SLUG_TAKEN', 'slug is taken', { alternates: await this.alternates(v.slug, input.market) }); throw e; }
    const binding = await this.insertIncluded(actor, created, v.slug, true);
    await this.repo.addAudit({ siteId: created.siteId, event: 'SITE_PROVISIONED', actor: actor.sub, detail: { slug: v.slug, market: created.market } });
    return { site: created, binding };
  }
  private async insertIncluded(actor: Actor, site: SiteRecord, slug: string, primary: boolean): Promise<BindingRecord> {
    const host = includedHostOf(slug, this.cfg.includedZone);
    const now = this.clock();
    let b: BindingRecord;
    try {
      b = await this.repo.insertBinding({
        bindingId: randomUUID(), siteId: site.siteId, host, origin: 'INCLUDED', hostKind: 'INCLUDED', isPrimary: false, state: 'ACTIVE', dnsTarget: null, challenge: null, proofVerifiedAt: null, lastCheckAt: null,
        nextRetryAt: null, retryCount: 0, lastError: null,
        tls: this.cfg.wildcardCertRef ? { ...NO_TLS, state: 'ISSUED', certRef: this.cfg.wildcardCertRef } : NO_TLS, activatedAt: iso(now), detachedAt: null, graceUntil: null, version: 1, createdAt: iso(now), updatedAt: iso(now),
      });
    } catch (e) { if (e instanceof HostTakenError) throw new DomainError('HOST_TAKEN', 'host is taken'); throw e; }
    if (primary) await this.repo.setPrimary(site.siteId, b.bindingId);
    await this.repo.addAudit({ siteId: site.siteId, bindingId: b.bindingId, host, event: 'INCLUDED_HOST_ISSUED', toState: 'ACTIVE', actor: actor.sub });
    return b;
  }
  async alternates(slug: string, market: string): Promise<string[]> {
    const now = this.clock();
    const m = market.toLowerCase().slice(0, 3);
    const probe = [`${slug}-${m}`, ...Array.from({ length: 12 }, (_, i) => `${slug}-${i + 2}`)].map((s) => s.slice(0, 40));
    return alternateSlugs(slug, await this.repo.takenSlugs(probe, now), market);
  }
  /** Rename the slug: the new host is issued and made primary, the old one is detached and quarantined for 90 days (only the same site can take it back). */
  async renameSlug(actor: Actor, siteId: string, newSlug: string): Promise<{ site: SiteRecord; binding: BindingRecord; purged: string[] }> {
    const site = await this.siteFor(actor, siteId);
    const v = validateSlug(newSlug);
    if (!v.ok) throw new DomainError('SLUG_INVALID', `slug refused: ${v.reason}`, { reason: v.reason });
    if (v.slug === site.slug) { const b = (await this.repo.listBindings(siteId)).find((x) => x.origin === 'INCLUDED' && x.state !== 'DETACHED'); if (b) return { site, binding: b, purged: [] }; }
    const now = this.clock();
    const q = await this.repo.getSlugQuarantine(v.slug);
    if (q && q.siteId !== siteId && Date.parse(q.until) > now.getTime()) throw new DomainError('SLUG_QUARANTINED', 'slug is reserved for its previous holder', { alternates: await this.alternates(v.slug, site.market) });
    const old = (await this.repo.listBindings(siteId)).find((x) => x.origin === 'INCLUDED' && x.state !== 'DETACHED');
    let updated: SiteRecord;
    try { updated = await this.repo.updateSite(siteId, { slug: v.slug, publicationVersion: site.publicationVersion + 1 }); }
    catch (e) { if (e instanceof SlugTakenError) throw new DomainError('SLUG_TAKEN', 'slug is taken', { alternates: await this.alternates(v.slug, site.market) }); throw e; }
    let binding: BindingRecord;
    try { binding = await this.insertIncluded(actor, updated, v.slug, !old || old.isPrimary); }
    catch (e) { await this.repo.updateSite(siteId, { slug: site.slug, publicationVersion: site.publicationVersion }); throw e; }
    if (q && q.siteId === siteId) await this.repo.clearSlugQuarantine(v.slug);
    if (old) {
      await this.step(actor, old, 'DETACH', { detachedAt: iso(now) }, { reason: 'RENAMED', to: v.slug });
      await this.repo.quarantineSlug({ slug: site.slug, siteId, until: iso(new Date(now.getTime() + SLUG_QUARANTINE_DAYS * 86400_000)), reason: 'RENAMED', redirectUntil: iso(new Date(now.getTime() + (this.cfg.slugRedirectDays ?? SLUG_REDIRECT_DAYS) * 86400_000)) });
    }
    await this.repo.addAudit({ siteId, event: 'SLUG_RENAMED', actor: actor.sub, detail: { from: site.slug, to: v.slug } });
    return { site: updated, binding, purged: await this.purge(siteId, 'slug-renamed') };
  }

  // ───────────── publication and entitlement (independent of domain state) ─────────────
  async setPublication(actor: Actor, siteId: string, publication: SiteRecord['publication']): Promise<{ site: SiteRecord; purged: string[] }> {
    const site = await this.siteFor(actor, siteId);
    if ((publication === 'SUSPENDED') && !actor.ops && !actor.system) throw new DomainError('FORBIDDEN', 'suspension is a platform action');
    if (site.publication === 'SUSPENDED' && publication === 'PUBLISHED' && !actor.ops && !actor.system) throw new DomainError('FORBIDDEN', 'a suspended site is released by platform staff');
    if (site.publication === publication) return { site, purged: [] };
    const updated = await this.repo.updateSite(siteId, { publication, publicationVersion: site.publicationVersion + 1 });
    await this.repo.addAudit({ siteId, event: `PUBLICATION_${publication}`, actor: actor.sub, detail: { from: site.publication, version: updated.publicationVersion } });
    return { site: updated, purged: await this.purge(siteId, `publication-${publication.toLowerCase()}`) };
  }
  /**
   * V6-B (additive): a new revision of an already PUBLISHED site changes what is served without changing `publication`. This bumps publicationVersion (part of every cache key)
   * and purges the site's cache tags. Same authorisation as setPublication; refuses a site that is not PUBLISHED.
   */
  async bumpPublicationVersion(actor: Actor, siteId: string, reason: string): Promise<{ site: SiteRecord; purged: string[] }> {
    const site = await this.siteFor(actor, siteId);
    if (site.publication !== 'PUBLISHED') throw new DomainError('ILLEGAL_TRANSITION', 'only a published site has a revision to bump');
    const updated = await this.repo.updateSite(siteId, { publicationVersion: site.publicationVersion + 1 });
    await this.repo.addAudit({ siteId, event: 'PUBLICATION_REVISION', actor: actor.sub, detail: { reason, version: updated.publicationVersion } });
    return { site: updated, purged: await this.purge(siteId, `publication-revision-${reason}`) };
  }
  async setMarketplace(actor: Actor, siteId: string, marketplace: SiteRecord['marketplace']): Promise<SiteRecord> {
    const site = await this.siteFor(actor, siteId); // eligibility never changes routing; no purge, no version bump of the direct site
    const u = await this.repo.updateSite(siteId, { marketplace });
    await this.repo.addAudit({ siteId, event: 'MARKETPLACE_SET', actor: actor.sub, detail: { from: site.marketplace, to: marketplace } });
    return u;
  }
  /**
   * Entitlement changes are applied by the commercial lane (V5-F) through this one method. Losing custom-domain entitlement does not delete anything at once:
   * custom bindings are SUSPENDED with a grace period, the owner is notified (test sink in TEST), and `sweep` detaches them when grace ends.
   */
  async applyEntitlement(actor: Actor, siteId: string, next: Partial<SiteRecord['entitlement']>): Promise<{ site: SiteRecord; purged: string[] }> {
    this.requireOps(actor);
    const site = await this.siteFor(actor, siteId);
    const ent = { ...site.entitlement, ...next };
    const now = this.clock();
    const losing = ent.customDomain === 'NONE' || ent.state === 'LAPSED';
    if (losing) ent.graceUntil = ent.graceUntil ?? iso(new Date(now.getTime() + (this.cfg.graceDays ?? GRACE_DEFAULT_DAYS) * 86400_000));
    else ent.graceUntil = null;
    const updated = await this.repo.updateSite(siteId, { entitlement: ent, publicationVersion: site.publicationVersion + 1 });
    let purged: string[] = [];
    if (losing) {
      for (const b of await this.repo.listBindings(siteId)) {
        if (b.origin !== 'CUSTOM' || b.state === 'DETACHED' || b.state === 'QUARANTINED' || b.state === 'SUSPENDED') continue;
        const s = transition(b.state, 'SUSPEND');
        if (s.ok) await this.step(actor, b, 'SUSPEND', { graceUntil: ent.graceUntil, lastError: 'ENTITLEMENT_LAPSED' }, { reason: 'ENTITLEMENT' });
      }
      await this.notifier.notify(site.organizationId, 'CUSTOM_DOMAIN_ENTITLEMENT_LOST', { siteId, graceUntil: ent.graceUntil });
      purged = await this.purge(siteId, 'entitlement-lost');
    }
    await this.repo.addAudit({ siteId, event: 'ENTITLEMENT_APPLIED', actor: actor.sub, detail: { state: ent.state, customDomain: ent.customDomain, maxCustomHosts: ent.maxCustomHosts } });
    return { site: updated, purged };
  }

  // ───────────── custom domain connect ─────────────
  /**
   * Step 1 of the wizard. Returns the exact hostnames, the TXT challenge and the routing records to show. Never contacts the host.
   * Refuses: invalid or platform names, no entitlement, host limit, and a host already held by anyone (no owner is revealed).
   */
  async connectHost(actor: Actor, siteId: string, hostInput: string, operation: ChallengeOperation = 'CONNECT'): Promise<ConnectInstructions> {
    const site = await this.siteFor(actor, siteId);
    const h = normalizeCustomHost(hostInput, this.policy);
    if (!h.ok) throw new DomainError('HOST_INVALID', `hostname refused: ${h.reason}`, { reason: h.reason });
    if (this.cfg.reservedHosts.has(h.host) || parseIncludedHost(h.host, this.cfg.platformZones)) throw new DomainError('HOST_INVALID', 'hostname refused: RESERVED_NAME', { reason: 'RESERVED_NAME' });
    if (site.entitlement.customDomain === 'NONE' || site.entitlement.state === 'LAPSED') throw new DomainError('ENTITLEMENT_REQUIRED', 'custom domains are not part of this plan');
    const live = (await this.repo.listBindings(siteId)).filter((b) => b.origin === 'CUSTOM' && b.state !== 'DETACHED');
    if (live.length >= site.entitlement.maxCustomHosts) throw new DomainError('CUSTOM_HOST_LIMIT', 'custom hostname limit reached', { limit: site.entitlement.maxCustomHosts });
    if (!this.cfg.routingTarget) throw new DomainError('ROUTING_NOT_CONFIGURED', 'custom domain routing is not configured in this environment');
    const now = this.clock();
    const ch = newChallenge(operation, this.cfg.env, now);
    let b: BindingRecord;
    try {
      b = await this.repo.insertBinding({
        bindingId: randomUUID(), siteId, host: h.host, origin: 'CUSTOM', hostKind: h.kind, isPrimary: false, state: 'REQUESTED', dnsTarget: this.cfg.routingTarget, challenge: null, proofVerifiedAt: null, lastCheckAt: null,
        nextRetryAt: null, retryCount: 0, lastError: null, tls: NO_TLS, activatedAt: null, detachedAt: null, graceUntil: null, version: 1, createdAt: iso(now), updatedAt: iso(now),
      });
    } catch (e) { if (e instanceof HostTakenError) throw new DomainError('HOST_TAKEN', 'this hostname is already connected to a Kiorly site; contact support if it is yours'); throw e; }
    await this.repo.addAudit({ siteId, bindingId: b.bindingId, host: b.host, event: 'HOST_REQUESTED', toState: 'REQUESTED', actor: actor.sub, detail: { kind: h.kind } });
    b = await this.step(actor, b, 'ISSUE_CHALLENGE', { challenge: ch }, { operation });
    return this.instructions(site, b, h.registrable);
  }
  private instructions(site: SiteRecord, b: BindingRecord, registrable: string): ConnectInstructions {
    const ch = b.challenge!;
    const apexNote = b.hostKind === 'APEX' ? 'APEX_NEEDS_ALIAS_OR_FLATTENING' : null;
    return {
      bindingId: b.bindingId, host: b.host, hostKind: b.hostKind, state: b.state, registrable,
      /** Both hostnames the provider may connect; the provider is never required to buy or connect both. */
      suggestedPair: b.hostKind === 'APEX' ? [registrable, `www.${registrable}`] : b.hostKind === 'WWW' ? [`www.${registrable}`, registrable] : [b.host],
      challenge: { type: 'TXT', name: challengeRecordName(b.host), value: proofValue(this.cfg.challengeSecret, { organizationId: site.organizationId, siteId: site.siteId, host: b.host, operation: ch.operation, env: ch.env, nonce: ch.nonce, expiresAt: ch.expiresAt }), expiresAt: ch.expiresAt },
      routing: { type: b.hostKind === 'APEX' ? 'ALIAS_OR_ADDRESS' : 'CNAME', name: b.host, target: this.cfg.routingTarget, addresses: this.cfg.routingAddresses, note: apexNote },
      doNotTouch: ['MX', 'SPF', 'DKIM', 'DMARC', 'other TXT verification records'],
    };
  }
  /** Re-show the instructions for a pending binding (copy buttons). Reissues the challenge when expired. */
  async instructionsFor(actor: Actor, bindingId: string): Promise<ConnectInstructions> {
    let { site, b } = await this.bindingFor(actor, bindingId);
    if (b.origin !== 'CUSTOM') throw new DomainError('NOT_CUSTOM', 'only custom domains have instructions');
    if (b.state === 'PENDING_PROOF' && b.challenge && Date.parse(b.challenge.expiresAt) <= this.clock().getTime()) b = await this.step(actor, b, 'PROOF_EXPIRED', { challenge: null });
    if (b.state === 'REQUESTED') b = await this.step(actor, b, 'ISSUE_CHALLENGE', { challenge: newChallenge('CONNECT', this.cfg.env, this.clock()) });
    if (!b.challenge) throw new DomainError('CHALLENGE_NOT_CURRENT', 'no challenge is active for this state');
    const n = normalizeCustomHost(b.host, this.policy);
    return this.instructions(site, b, n.ok ? n.registrable : b.host);
  }
  /** Step 2: look for the TXT proof. Routing alone never proves ownership. */
  async checkProof(actor: Actor, bindingId: string): Promise<{ binding: BindingRecord; proof: 'VERIFIED' | 'NOT_FOUND' | 'EXPIRED' }> {
    const { site, b } = await this.bindingFor(actor, bindingId);
    if (b.state !== 'PENDING_PROOF') throw new DomainError('ILLEGAL_TRANSITION', `proof is checked in PENDING_PROOF, not ${b.state}`);
    const now = this.clock();
    const txt = await this.dns.txt(challengeRecordName(b.host));
    const res = verifyProof(this.cfg.challengeSecret, site.organizationId, site.siteId, b.host, b.challenge, txt, now);
    if (res.ok) return { binding: await this.step(actor, b, 'PROOF_VERIFIED', { proofVerifiedAt: iso(now), lastCheckAt: iso(now), lastError: null, retryCount: 0, nextRetryAt: null }), proof: 'VERIFIED' };
    if (res.reason === 'EXPIRED') return { binding: await this.step(actor, b, 'PROOF_EXPIRED', { challenge: null, lastCheckAt: iso(now), lastError: 'CHALLENGE_EXPIRED' }), proof: 'EXPIRED' };
    const rc = b.retryCount + 1;
    const nb = await this.repo.updateBinding(b.bindingId, b.version, { lastCheckAt: iso(now), lastError: 'TXT_NOT_FOUND', retryCount: rc, nextRetryAt: nextRetryAt(rc, now) });
    return { binding: nb, proof: 'NOT_FOUND' };
  }
  /** Step 3: expected vs observed routing. Needs a verified proof first. */
  async checkRouting(actor: Actor, bindingId: string): Promise<{ binding: BindingRecord; verdict: ReturnType<typeof evaluateRouting> }> {
    const { b } = await this.bindingFor(actor, bindingId);
    if (b.state !== 'PENDING_ROUTING') throw new DomainError('ILLEGAL_TRANSITION', `routing is checked in PENDING_ROUTING, not ${b.state}`);
    const now = this.clock();
    const verdict = evaluateRouting(b.hostKind, this.expectation(), await this.dns.routing(b.host));
    if (verdict.ok) return { binding: await this.step(actor, b, 'ROUTING_OK', { lastCheckAt: iso(now), lastError: null, retryCount: 0, nextRetryAt: null, tls: { ...NO_TLS, state: 'PENDING' } }), verdict };
    const rc = b.retryCount + 1;
    const nb = await this.repo.updateBinding(b.bindingId, b.version, { lastCheckAt: iso(now), lastError: verdict.issues.join(','), retryCount: rc, nextRetryAt: nextRetryAt(rc, now) });
    return { binding: nb, verdict };
  }
  private expectation(): RoutingExpectation { return { cnameTarget: this.cfg.routingTarget, addresses: this.cfg.routingAddresses, platformAaaa: this.cfg.platformAaaa, caaAllowedIssuers: this.cfg.caaIssuers }; }

  /** Contract for V5-D (TLS): record issuance of a certificate for this exact host. Platform staff or the system worker only. Never carries key material. */
  async recordTlsIssued(actor: Actor, bindingId: string, cert: { certRef: string; notAfter: string; issuedAt?: string }): Promise<BindingRecord> {
    this.requireOps(actor);
    const { b } = await this.bindingFor(actor, bindingId);
    const now = this.clock();
    const tls = { state: 'ISSUED' as const, certRef: cert.certRef, notAfter: cert.notAfter, lastRenewedAt: cert.issuedAt ?? iso(now), lastProbeAt: b.tls.lastProbeAt, lastProbeOk: b.tls.lastProbeOk };
    if (b.state === 'TLS_PENDING') return this.step(actor, b, 'TLS_ISSUED', { tls, lastError: null });
    return this.repo.updateBinding(b.bindingId, b.version, { tls }); // renewal of an already issued binding
  }
  /** Contract for V5-D: HTTPS probe result for this exact host. */
  async recordProbe(actor: Actor, bindingId: string, ok: boolean): Promise<BindingRecord> {
    this.requireOps(actor);
    const { b } = await this.bindingFor(actor, bindingId);
    return this.repo.updateBinding(b.bindingId, b.version, { tls: { ...b.tls, lastProbeAt: iso(this.clock()), lastProbeOk: ok } });
  }
  async recordTlsFailure(actor: Actor, bindingId: string, error: string): Promise<BindingRecord> {
    this.requireOps(actor);
    const { b } = await this.bindingFor(actor, bindingId);
    const rc = b.retryCount + 1;
    return this.repo.updateBinding(b.bindingId, b.version, { tls: { ...b.tls, state: b.tls.state === 'ISSUED' ? 'ISSUED' : 'FAILED' }, lastError: `TLS:${error}`.slice(0, 200), retryCount: rc, nextRetryAt: nextRetryAt(rc, this.clock()) });
  }

  /** Explicit activation by an authorised person. Atomic uniqueness already holds from the claim; this checks proof freshness, TLS, probe, entitlement and host limit. */
  async activate(actor: Actor, bindingId: string): Promise<{ binding: BindingRecord; purged: string[] }> {
    const { site, b } = await this.bindingFor(actor, bindingId);
    const siblings = (await this.repo.listBindings(site.siteId)).filter((x) => x.origin === 'CUSTOM' && (x.state === 'ACTIVE' || x.state === 'DEGRADED'));
    const g = activationGuard(b, site, siblings.length, this.clock());
    if (!g.ok) throw new DomainError('ACTIVATION_REFUSED', `activation refused: ${g.reason}`, { reason: g.reason });
    const nb = await this.step(actor, b, 'ACTIVATE', { activatedAt: iso(this.clock()), graceUntil: null, lastError: null });
    return { binding: nb, purged: await this.purge(site.siteId, 'domain-activated') };
  }
  /** Switch the primary (canonical) host. The new primary must serve; the old one then redirects temporarily. */
  async setPrimary(actor: Actor, siteId: string, bindingId: string): Promise<{ purged: string[] }> {
    await this.siteFor(actor, siteId);
    const b = await this.repo.getBinding(bindingId);
    if (!b || b.siteId !== siteId || (b.state !== 'ACTIVE' && b.state !== 'DEGRADED')) throw new DomainError('ILLEGAL_TRANSITION', 'only an active host can become primary');
    await this.repo.setPrimary(siteId, bindingId);
    await this.repo.addAudit({ siteId, bindingId, host: b.host, event: 'PRIMARY_SET', actor: actor.sub });
    return { purged: await this.purge(siteId, 'primary-switched') };
  }
  /** Detach a custom host (provider or platform). Releases the hostname; if it was primary the included host becomes primary again. Never moves clinical data. */
  async detach(actor: Actor, bindingId: string, reason = 'USER_REQUEST'): Promise<{ binding: BindingRecord; purged: string[] }> {
    const { site, b } = await this.bindingFor(actor, bindingId);
    if (b.origin !== 'CUSTOM') throw new DomainError('NOT_CUSTOM', 'the included subdomain is changed with a rename, not detached');
    const wasPrimary = b.isPrimary;
    const nb = await this.step(actor, b, 'DETACH', { detachedAt: iso(this.clock()), challenge: null, nextRetryAt: null }, { reason });
    if (wasPrimary) await this.restoreIncludedPrimary(site.siteId);
    return { binding: nb, purged: await this.purge(site.siteId, 'domain-detached') };
  }
  private async restoreIncludedPrimary(siteId: string): Promise<void> {
    const inc = (await this.repo.listBindings(siteId)).find((x) => x.origin === 'INCLUDED' && (x.state === 'ACTIVE' || x.state === 'DEGRADED'));
    if (inc) await this.repo.setPrimary(siteId, inc.bindingId);
  }
  async suspend(actor: Actor, bindingId: string, reason: string): Promise<BindingRecord> {
    this.requireOps(actor);
    const { b } = await this.bindingFor(actor, bindingId);
    const nb = await this.step(actor, b, 'SUSPEND', { lastError: reason.slice(0, 120) }, { reason });
    await this.purge(b.siteId, 'domain-suspended');
    return nb;
  }
  /** Resume after suspension never returns to ACTIVE: it restarts at REQUESTED so fresh ownership proof is collected. */
  async resume(actor: Actor, bindingId: string): Promise<BindingRecord> {
    const { b } = await this.bindingFor(actor, bindingId);
    return this.step(actor, b, 'RESUME', { challenge: null, proofVerifiedAt: null, tls: { ...b.tls, lastProbeOk: null }, graceUntil: null, retryCount: 0, nextRetryAt: null, lastError: null });
  }
  async quarantine(actor: Actor, bindingId: string, reason: string): Promise<BindingRecord> {
    this.requireOps(actor);
    const { b } = await this.bindingFor(actor, bindingId);
    const nb = await this.step(actor, b, 'QUARANTINE', { lastError: `QUARANTINED:${reason}`.slice(0, 120) }, { reason });
    await this.purge(b.siteId, 'domain-quarantined');
    return nb;
  }
  async releaseQuarantine(actor: Actor, bindingId: string): Promise<BindingRecord> {
    this.requireOps(actor);
    const { b } = await this.bindingFor(actor, bindingId);
    return this.step(actor, b, 'RELEASE_QUARANTINE', { detachedAt: iso(this.clock()) });
  }
  /** Periodic recheck found the TXT or routing gone / changed (DNS drift). Moves ACTIVE to DEGRADED; recovery needs the same checks again. */
  async recheckActive(actor: Actor, bindingId: string): Promise<BindingRecord> {
    const { b } = await this.bindingFor(actor, bindingId);
    if (b.state !== 'ACTIVE' && b.state !== 'DEGRADED') throw new DomainError('ILLEGAL_TRANSITION', 'only active hosts are rechecked');
    const now = this.clock();
    const verdict = evaluateRouting(b.hostKind, this.expectation(), await this.dns.routing(b.host));
    if (verdict.ok && b.state === 'DEGRADED') return this.step(actor, b, 'RECOVERED', { lastCheckAt: iso(now), lastError: null, retryCount: 0, nextRetryAt: null });
    if (verdict.ok) return this.repo.updateBinding(b.bindingId, b.version, { lastCheckAt: iso(now), lastError: null });
    if (b.state === 'ACTIVE') return this.step(actor, b, 'DRIFT_DETECTED', { lastCheckAt: iso(now), lastError: verdict.issues.join(','), retryCount: 1, nextRetryAt: nextRetryAt(1, now) });
    const rc = b.retryCount + 1;
    if (rc > MAX_ROUTING_RETRIES) return this.step(actor, b, 'DEGRADE_TIMEOUT', { lastCheckAt: iso(now), lastError: verdict.issues.join(','), nextRetryAt: null });
    return this.repo.updateBinding(b.bindingId, b.version, { lastCheckAt: iso(now), lastError: verdict.issues.join(','), retryCount: rc, nextRetryAt: nextRetryAt(rc, now) });
  }

  /** Sweeper: detach custom hosts whose grace ended, restore the included primary, purge. Idempotent. */
  async sweep(limit = 200): Promise<{ detached: string[]; purgedSites: string[] }> {
    const actor: Actor = { sub: 'system:provider-domains-sweep', organizationIds: [], ops: true, system: true };
    const now = this.clock();
    const detached: string[] = []; const sites = new Set<string>();
    for (const b of await this.repo.listDue(now, limit)) {
      if (b.origin !== 'CUSTOM' || !b.graceUntil || Date.parse(b.graceUntil) > now.getTime()) continue;
      const site = await this.repo.getSite(b.siteId);
      if (site && site.entitlement.state !== 'LAPSED' && site.entitlement.customDomain !== 'NONE') continue; // entitlement came back: nothing to remove
      await this.detach(actor, b.bindingId, 'GRACE_ENDED');
      await this.notifier.notify(site?.organizationId ?? '', 'CUSTOM_DOMAIN_DETACHED', { siteId: b.siteId, host: b.host });
      detached.push(b.bindingId); sites.add(b.siteId);
    }
    return { detached, purgedSites: [...sites] };
  }

  // ───────────── resolve (renderer entry) ─────────────
  /** Trusted-ingress resolve. Headers other than the signed edge headers are never read. */
  async resolve(headers: Record<string, string | string[] | undefined>): Promise<Resolution> {
    const ing = verifyIngress(headers, this.cfg.ingressSecrets, this.clock());
    if (!ing.ok) return { kind: 'NOT_SERVED', reason: 'UNTRUSTED_INGRESS', host: null, httpStatus: 421 };
    return this.resolveTrustedHost(ing.host);
  }
  async resolveTrustedHost(host: string): Promise<Resolution> {
    const r = resolveHost(host, await this.repo.lookupHost(host), this.resolveOpts);
    if (r.kind === 'SERVE' || r.reason !== 'UNKNOWN_HOST') return r;
    // A renamed included slug redirects temporarily to the site's current primary while the slug is quarantined for it.
    const inc = parseIncludedHost(host, this.cfg.platformZones);
    if (inc) {
      const q = await this.repo.getSlugQuarantine(inc.slug);
      if (q && Date.parse(q.until) > this.clock().getTime() && (!q.redirectUntil || Date.parse(q.redirectUntil) > this.clock().getTime())) {
        const primary = (await this.repo.listBindings(q.siteId)).find((b) => b.isPrimary && b.state === 'ACTIVE');
        const site = await this.repo.getSite(q.siteId);
        if (primary && site?.publication === 'PUBLISHED') {
          return { kind: 'SERVE', host, canonicalHost: primary.host, isCanonical: false, action: 'REDIRECT_TEMPORARY', siteId: site.siteId, organizationId: site.organizationId, market: site.market, branchId: site.branchId, publicationVersion: site.publicationVersion, bindingId: primary.bindingId, degraded: false, indexable: false };
        }
      }
    }
    return r;
  }
  async listForSite(actor: Actor, siteId: string): Promise<{ site: SiteRecord; bindings: BindingRecord[] }> { const site = await this.siteFor(actor, siteId); return { site, bindings: await this.repo.listBindings(siteId) }; }
  async auditFor(actor: Actor, siteId: string, limit = 100) { await this.siteFor(actor, siteId); return this.repo.listAudit(siteId, Math.min(500, limit)); }
}

export interface ConnectInstructions {
  bindingId: string; host: string; hostKind: BindingRecord['hostKind']; state: BindingRecord['state']; registrable: string; suggestedPair: string[];
  challenge: { type: 'TXT'; name: string; value: string; expiresAt: string };
  routing: { type: 'CNAME' | 'ALIAS_OR_ADDRESS'; name: string; target: string | null; addresses: readonly string[]; note: string | null };
  doNotTouch: string[];
}
export { CHALLENGE_TTL_MS, INGRESS_HEADERS };

/** Transfer of a hostname between two sites: explicit platform review, old binding released (the old site keeps its included subdomain, so cutover is reversible), new site gets a FRESH challenge of kind TRANSFER. Nothing clinical moves. */
export async function approveTransfer(svc: ProviderDomainsService, repo: RegistryRepo, actor: Actor, fromBindingId: string, toSiteId: string, note: string): Promise<ConnectInstructions> {
  if (!actor.ops && !actor.system) throw new DomainError('FORBIDDEN', 'transfer needs platform review');
  if (!note.trim()) throw new DomainError('FORBIDDEN', 'a review note is required');
  const b = await repo.getBinding(fromBindingId);
  if (!b || b.origin !== 'CUSTOM') throw new DomainError('BINDING_NOT_FOUND', 'binding not found');
  await svc.detach(actor, fromBindingId, 'TRANSFER');
  await repo.addAudit({ siteId: b.siteId, bindingId: b.bindingId, host: b.host, event: 'TRANSFER_APPROVED', actor: actor.sub, detail: { toSiteId, note: note.slice(0, 300) } });
  return svc.connectHost(actor, toSiteId, b.host, 'TRANSFER');
}
