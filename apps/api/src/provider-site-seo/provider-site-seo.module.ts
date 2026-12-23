import { Module } from '@nestjs/common';
import { ProviderDomainsModule, ProviderDomainsService, ProviderDomainsRepoToken, type RegistryRepo } from '../provider-domains/provider-domains-public';
import { ProviderSiteSeoController } from './provider-site-seo.controller';
import { ProviderSiteSeoGuard, loadSeoServiceConfig } from './provider-site-seo.config';
import { ProviderSiteSeoService } from './provider-site-seo.service';
import { toSeoProjection } from '../provider-site-page/page-content';
import { LiveSiteReader, ProviderSiteDiscoveryModule } from '../provider-site-discovery/provider-site-discovery-public';
import { providerSitesOn } from '../provider-sites/provider-sites-public';

/** PROVIDER SITE SEO V5-B: canonical, hreflang, sitemap, robots, structured data and safe redirects for provider direct sites. No tables of its own; reads the V5-A registry. */
@Module({
  imports: [ProviderDomainsModule, ProviderSiteDiscoveryModule],
  controllers: [ProviderSiteSeoController],
  providers: [
    ProviderSiteSeoGuard,
    {
      provide: ProviderSiteSeoService, inject: [ProviderDomainsService, ProviderDomainsRepoToken, LiveSiteReader],
      useFactory: (domains: ProviderDomainsService, repo: RegistryRepo, live: LiveSiteReader) => {
        const cfg = loadSeoServiceConfig();
        // the sitemap lists exactly the published pages the renderer serves; while provider sites are off there is nothing to list
        const published = { get: async (site: { siteId: string }) => { const p = providerSitesOn() ? await live.publicProjection(site.siteId) : null; return p ? toSeoProjection(p) : null; } };
        return new ProviderSiteSeoService(domains, repo, published, cfg);
      },
    },
  ],
  exports: [ProviderSiteSeoService],
})
export class ProviderSiteSeoModule {}
