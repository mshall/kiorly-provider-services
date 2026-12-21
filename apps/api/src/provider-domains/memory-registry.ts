import { randomUUID } from 'node:crypto';
import { HOLDING_STATES, type BindingRecord, type SiteRecord } from './registry-core';
import type { HostLookup } from './resolver-core';
import { HostTakenError, SlugTakenError, VersionConflictError, type AuditEntry, type RegistryRepo, type SlugQuarantine } from './registry.port';

/** In-memory registry with the same atomicity guarantees as the SQL one. Used by unit tests and local fixtures; never wired in a deployed environment. */
export class MemoryRegistry implements RegistryRepo {
  readonly sites = new Map<string, SiteRecord>();
  readonly bindings = new Map<string, BindingRecord>();
  readonly audit: Array<AuditEntry & { createdAt: string }> = [];
  readonly quarantine = new Map<string, SlugQuarantine>();
  constructor(private readonly clock: () => Date = () => new Date()) {}
  private clone<T>(v: T): T { return structuredClone(v); }

  async createSite(site: SiteRecord) {
    for (const s of this.sites.values()) if (s.slug === site.slug) throw new SlugTakenError(site.slug);
    const rec = this.clone({ ...site, siteId: site.siteId || randomUUID() });
    this.sites.set(rec.siteId, rec);
    return this.clone(rec);
  }
  async getSite(id: string) { const s = this.sites.get(id); return s ? this.clone(s) : null; }
  async getSiteBySlug(slug: string) { for (const s of this.sites.values()) if (s.slug === slug) return this.clone(s); return null; }
  async listSitesByOrganization(org: string) { return [...this.sites.values()].filter((s) => s.organizationId === org).map((s) => this.clone(s)); }
  async updateSite(id: string, patch: Partial<SiteRecord>) {
    const cur = this.sites.get(id); if (!cur) throw new Error('site not found');
    if (patch.slug && patch.slug !== cur.slug) for (const s of this.sites.values()) if (s.slug === patch.slug) throw new SlugTakenError(patch.slug);
    const next = { ...cur, ...this.clone(patch), siteId: cur.siteId, updatedAt: this.clock().toISOString() } as SiteRecord;
    this.sites.set(id, next); return this.clone(next);
  }
  async insertBinding(b: BindingRecord) {
    for (const x of this.bindings.values()) if (x.host === b.host && HOLDING_STATES.includes(x.state) && HOLDING_STATES.includes(b.state)) throw new HostTakenError(b.host);
    const rec = this.clone({ ...b, bindingId: b.bindingId || randomUUID(), isPrimary: false });
    this.bindings.set(rec.bindingId, rec);
    return this.clone(rec);
  }
  async getBinding(id: string) { const b = this.bindings.get(id); return b ? this.clone(b) : null; }
  async listBindings(siteId: string) { return [...this.bindings.values()].filter((b) => b.siteId === siteId).map((b) => this.clone(b)); }
  async updateBinding(id: string, expectedVersion: number, patch: Partial<BindingRecord>) {
    const cur = this.bindings.get(id); if (!cur) throw new Error('binding not found');
    if (cur.version !== expectedVersion) throw new VersionConflictError(id);
    const next = { ...cur, ...this.clone(patch), version: cur.version + 1, updatedAt: this.clock().toISOString() } as BindingRecord;
    if (next.state === 'DETACHED') next.isPrimary = false;
    this.bindings.set(id, next); return this.clone(next);
  }
  async setPrimary(siteId: string, bindingId: string) {
    const target = this.bindings.get(bindingId);
    if (!target || target.siteId !== siteId || target.state === 'DETACHED') throw new Error('primary must be a holding binding of the site');
    for (const b of this.bindings.values()) if (b.siteId === siteId) b.isPrimary = b.bindingId === bindingId;
  }
  async lookupHost(host: string): Promise<HostLookup | null> {
    const rows = [...this.bindings.values()].filter((b) => b.host === host);
    if (rows.length === 0) return null;
    const holding = rows.filter((b) => HOLDING_STATES.includes(b.state));
    const siteId = (holding[0] ?? rows[0]).siteId;
    const site = this.sites.get(siteId) ?? null;
    const primary = site ? [...this.bindings.values()].find((b) => b.siteId === siteId && b.isPrimary && b.state !== 'DETACHED') : undefined;
    return { bindings: rows.map((b) => this.clone(b)), site: site ? this.clone(site) : null, primaryHost: primary?.host ?? null };
  }
  async listDue(now: Date, limit: number) {
    return [...this.bindings.values()].filter((b) => (b.nextRetryAt && Date.parse(b.nextRetryAt) <= now.getTime() && b.state !== 'DETACHED') || (b.graceUntil && Date.parse(b.graceUntil) <= now.getTime() && b.state !== 'DETACHED')).slice(0, limit).map((b) => this.clone(b));
  }
  async addAudit(e: AuditEntry) { this.audit.push({ ...this.clone(e), createdAt: this.clock().toISOString() }); }
  async listAudit(siteId: string, limit: number) { return this.audit.filter((a) => a.siteId === siteId).slice(-limit).reverse(); }
  async quarantineSlug(q: SlugQuarantine) { this.quarantine.set(q.slug, this.clone(q)); }
  async getSlugQuarantine(slug: string) { const q = this.quarantine.get(slug); return q ? this.clone(q) : null; }
  async clearSlugQuarantine(slug: string) { this.quarantine.delete(slug); }
  async takenSlugs(candidates: readonly string[], now: Date) {
    const out = new Set<string>();
    for (const c of candidates) {
      if ([...this.sites.values()].some((s) => s.slug === c)) out.add(c);
      const q = this.quarantine.get(c); if (q && Date.parse(q.until) > now.getTime()) out.add(c);
    }
    return out;
  }
}
