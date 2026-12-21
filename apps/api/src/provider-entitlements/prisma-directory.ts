import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { SiteRecord } from '../provider-domains/provider-domains-public';
import type { SiteDirectory } from './entitlements.service';

/** Read-only site listing for the operator view (additive: V5-A's own registry port is untouched). */
export class PrismaSiteDirectory implements SiteDirectory {
  constructor(private readonly db: PrismaService) {}
  async listSites(o: { organizationId?: string; limit: number; afterSiteId?: string }): Promise<SiteRecord[]> {
    const rows = await this.db.providerSite.findMany({ where: o.organizationId ? { organizationId: o.organizationId } : {}, orderBy: { id: 'asc' }, take: o.limit, ...(o.afterSiteId ? { cursor: { id: o.afterSiteId }, skip: 1 } : {}) });
    return rows.map((r) => ({
      siteId: r.id, organizationId: r.organizationId, market: r.market, branchId: r.branchId, slug: r.slug, publication: r.publication as SiteRecord['publication'], publicationVersion: r.publicationVersion,
      entitlement: { state: r.entState as SiteRecord['entitlement']['state'], customDomain: r.entCustomDomain as SiteRecord['entitlement']['customDomain'], maxCustomHosts: r.entMaxCustomHosts, graceUntil: r.entGraceUntil ? r.entGraceUntil.toISOString() : null },
      marketplace: r.marketplace as SiteRecord['marketplace'], createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
    }));
  }
}
