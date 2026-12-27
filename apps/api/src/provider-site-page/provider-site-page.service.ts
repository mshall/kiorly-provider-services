import type { ProviderDomainsService, RegistryRepo } from '../provider-domains/provider-domains-public';
import { ProviderSiteSeoService, type PageDecision } from '../provider-site-seo/provider-site-seo-public';
import type { Offering, ProductBinding, PublicProjection } from '../provider-sites/provider-sites-public';
import { toPageContent, toSeoProjection, type PageContent } from './page-content';

type SeoConfig = ConstructorParameters<typeof ProviderSiteSeoService>[3];
export type PageAnswer = PageDecision & { content?: PageContent };
type Headers = Record<string, string | string[] | undefined>;

export interface PublicSitesReader { publicProjection(siteId: string): Promise<PublicProjection | null> }
export interface BindingsReader { list(): readonly ProductBinding[] }

/**
 * One read for the public page renderer: the V5-B SEO decision (trusted-ingress resolve, redirects, canonical, hreflang) fed by the LIVE published revision,
 * plus the allowlisted content of that same revision. Anything that is not a RENDER carries no content.
 */
export class ProviderSitePageService {
  constructor(
    private readonly domains: ProviderDomainsService, private readonly repo: RegistryRepo, private readonly sites: PublicSitesReader,
    private readonly bindings: BindingsReader, private readonly cfg: SeoConfig,
  ) {}

  async page(headers: Headers, path: string, query: Record<string, string | string[] | undefined>): Promise<PageAnswer> {
    let live: PublicProjection | null = null;
    const seo = new ProviderSiteSeoService(this.domains, this.repo, {
      get: async (site) => { live = await this.sites.publicProjection(site.siteId); return live ? toSeoProjection(live) : null; },
    }, this.cfg);
    const decision = await seo.page(headers, path, query);
    if (decision.kind !== 'RENDER') return decision;
    const projection = live as PublicProjection | null;
    const site = await this.repo.getSite(decision.siteId);
    // unreachable unless the site changed between the two reads: fail closed
    if (!projection || !site) return { kind: 'NOT_FOUND', status: 404, reason: 'NO_PROJECTION', headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' } };
    const shown = new Set(projection.products.map((p) => p.product));
    const offerings: Offering[] = [];
    for (const b of this.bindings.list()) if (shown.has(b.product)) offerings.push(...(await b.offerings(site)));
    return { ...decision, content: toPageContent(projection, offerings) };
  }
}
