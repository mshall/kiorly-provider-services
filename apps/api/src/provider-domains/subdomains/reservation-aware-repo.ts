import type { BindingRecord, SiteRecord } from '../registry-core';
import type { HostLookup } from '../resolver-core';
import type { AuditEntry, RegistryRepo, SlugQuarantine } from '../registry.port';
import { isLive } from './reservation-core';
import type { ReservationRepo } from './subdomain.port';

/** `redirectUntil` in the past: a reservation is a hold, never a redirect (the V5-A resolver redirects only while `redirectUntil` is in the future). */
const NO_REDIRECT = new Date(0).toISOString();

/**
 * Decorator over the V5-A registry: a live reservation shows up as a quarantine held by the reserving site. Every existing V5-A path (provisionSite, renameSlug, alternates)
 * then refuses the slug for everybody else and accepts it for the holder, with no change to those paths. The reservation table stays the source of truth.
 */
export class ReservationAwareRegistry implements RegistryRepo {
  constructor(private readonly inner: RegistryRepo, private readonly reservations: ReservationRepo, private readonly clock: () => Date = () => new Date()) {}
  async getSlugQuarantine(slug: string): Promise<SlugQuarantine | null> {
    const q = await this.inner.getSlugQuarantine(slug);
    if (q && Date.parse(q.until) > this.clock().getTime()) return q;
    const r = await this.reservations.activeBySlug(slug);
    if (r && isLive(r, this.clock())) return { slug, siteId: r.siteId, until: r.expiresAt, reason: 'RESERVED', redirectUntil: NO_REDIRECT };
    return q;
  }
  async takenSlugs(candidates: readonly string[], now: Date) {
    const out = await this.inner.takenSlugs(candidates, now);
    for (const c of candidates) { const r = await this.reservations.activeBySlug(c); if (r && isLive(r, now)) out.add(c); }
    return out;
  }
  // everything else is a pass-through
  createSite(s: SiteRecord) { return this.inner.createSite(s); }
  getSite(id: string) { return this.inner.getSite(id); }
  getSiteBySlug(s: string) { return this.inner.getSiteBySlug(s); }
  listSitesByOrganization(o: string) { return this.inner.listSitesByOrganization(o); }
  updateSite(id: string, p: Parameters<RegistryRepo['updateSite']>[1]) { return this.inner.updateSite(id, p); }
  insertBinding(b: BindingRecord) { return this.inner.insertBinding(b); }
  getBinding(id: string) { return this.inner.getBinding(id); }
  listBindings(s: string) { return this.inner.listBindings(s); }
  updateBinding(id: string, v: number, p: Parameters<RegistryRepo['updateBinding']>[2]) { return this.inner.updateBinding(id, v, p); }
  setPrimary(s: string, b: string) { return this.inner.setPrimary(s, b); }
  lookupHost(h: string): Promise<HostLookup | null> { return this.inner.lookupHost(h); }
  listDue(now: Date, limit: number) { return this.inner.listDue(now, limit); }
  addAudit(e: AuditEntry) { return this.inner.addAudit(e); }
  listAudit(s: string, l: number) { return this.inner.listAudit(s, l); }
  quarantineSlug(q: SlugQuarantine) { return this.inner.quarantineSlug(q); }
  clearSlugQuarantine(s: string) { return this.inner.clearSlugQuarantine(s); }
}
