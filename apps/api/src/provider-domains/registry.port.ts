import type { BindingRecord, SiteRecord } from './registry-core';
import type { HostLookup } from './resolver-core';

export class SlugTakenError extends Error { constructor(public readonly slug: string) { super(`slug taken: ${slug}`); } }
export class HostTakenError extends Error { constructor(public readonly host: string) { super(`host taken: ${host}`); } }
export class VersionConflictError extends Error { constructor(public readonly id: string) { super(`version conflict: ${id}`); } }

export interface AuditEntry { siteId: string; bindingId?: string | null; host?: string | null; event: string; fromState?: string | null; toState?: string | null; actor: string; detail?: Record<string, unknown> | null }
export interface SlugQuarantine { slug: string; siteId: string; until: string; reason: string; /** V7: a renamed slug redirects to the site's primary only until this time (default 30 days); the quarantine itself outlives it. Null = no redirect limit (V5-A rows). */ redirectUntil?: string | null }

/**
 * Storage port of the registry. Two guarantees every implementation MUST give (the Prisma one does it with unique indexes, the in-memory one with a synchronous check):
 *  1. insertBinding is atomic on `host` among holding bindings: concurrent claims for one host have exactly one winner, the others get HostTakenError.
 *  2. setPrimary leaves exactly one primary per site.
 * A binding in state DETACHED has released its host.
 */
export interface RegistryRepo {
  createSite(site: SiteRecord): Promise<SiteRecord>;
  getSite(siteId: string): Promise<SiteRecord | null>;
  getSiteBySlug(slug: string): Promise<SiteRecord | null>;
  listSitesByOrganization(organizationId: string): Promise<SiteRecord[]>;
  /** Optimistic: applies `patch` only if the stored publicationVersion/updatedAt token matches `expected`. */
  updateSite(siteId: string, patch: Partial<Omit<SiteRecord, 'siteId' | 'createdAt'>>): Promise<SiteRecord>;
  insertBinding(b: BindingRecord): Promise<BindingRecord>;
  getBinding(bindingId: string): Promise<BindingRecord | null>;
  listBindings(siteId: string): Promise<BindingRecord[]>;
  /** Applies `patch` if `expectedVersion` is current; bumps `version`. DETACHED releases the host key and primary flag. */
  updateBinding(bindingId: string, expectedVersion: number, patch: Partial<Omit<BindingRecord, 'bindingId' | 'siteId' | 'host' | 'createdAt' | 'version'>>): Promise<BindingRecord>;
  /** Make `bindingId` the only primary of its site (atomic). */
  setPrimary(siteId: string, bindingId: string): Promise<void>;
  /** Bindings of one host (holding and released), plus the owning site. Used by the resolver. */
  lookupHost(host: string): Promise<HostLookup | null>;
  /** Due retries and expired grace, for the sweeper. */
  listDue(now: Date, limit: number): Promise<BindingRecord[]>;
  addAudit(e: AuditEntry): Promise<void>;
  listAudit(siteId: string, limit: number): Promise<Array<AuditEntry & { createdAt: string }>>;
  quarantineSlug(q: SlugQuarantine): Promise<void>;
  getSlugQuarantine(slug: string): Promise<SlugQuarantine | null>;
  clearSlugQuarantine(slug: string): Promise<void>;
  /** Slugs in use or quarantined among the candidates (for deterministic alternates). */
  takenSlugs(candidates: readonly string[], now: Date): Promise<Set<string>>;
}
