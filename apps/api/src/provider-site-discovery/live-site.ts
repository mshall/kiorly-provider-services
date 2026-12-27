import type { SiteRecord } from '../provider-domains/provider-domains-public';
import type { Offering, ProductBinding, ProfilePort, PublicProjection } from '../provider-sites/provider-sites-public';
import { composeRoutes } from './site-routes-core';

export interface LiveDeps {
  sites: { publicProjection(siteId: string): Promise<PublicProjection | null> };
  registry: { getSite(siteId: string): Promise<SiteRecord | null> };
  bindings: { list(): readonly ProductBinding[] };
  profile: ProfilePort;
}

/** The ONE composed view of a published site, shared by the page renderer and the sitemap so no listed route is orphaned. */
export class LiveSiteReader {
  constructor(private readonly d: LiveDeps) {}
  async publicProjection(siteId: string): Promise<PublicProjection | null> {
    const live = await this.d.sites.publicProjection(siteId);
    const site = live ? await this.d.registry.getSite(siteId) : null;
    if (!live || !site) return null;
    const shown = new Set(live.products.map((p) => p.product));
    const offerings: Offering[] = [];
    for (const b of this.d.bindings.list()) if (shown.has(b.product)) offerings.push(...(await b.offerings(site)).filter((o) => o.product === b.product));
    const profile = await this.d.profile.verifiedProfile(site.organizationId);
    return composeRoutes(live, offerings, profile?.verified ? profile.displayNameI18n : null);
  }
}
