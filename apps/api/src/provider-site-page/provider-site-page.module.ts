import { Module } from '@nestjs/common';
import { ProviderDomainsModule, ProviderDomainsRepoToken, ProviderDomainsService, type RegistryRepo } from '../provider-domains/provider-domains-public';
import { loadSeoServiceConfig } from '../provider-site-seo/provider-site-seo.config';
import { DiscoveryPageService } from '../provider-site-discovery/discovery-page.service';
import { LiveSiteReader, PrismaViewCounter, ProviderSiteDiscoveryModule } from '../provider-site-discovery/provider-site-discovery-public';
import { ProductBindingRegistry, ProviderSitesModule } from '../provider-sites/provider-sites-public';
import { ProviderSitePageController, ProviderSitePageGuard } from './provider-site-page.controller';
import { ProviderSitePageService } from './provider-site-page.service';

/** V5-R: the public read behind the direct-site page renderer. No tables of its own. */
@Module({
  imports: [ProviderDomainsModule, ProviderSitesModule, ProviderSiteDiscoveryModule],
  controllers: [ProviderSitePageController],
  providers: [
    ProviderSitePageGuard,
    {
      provide: ProviderSitePageService, inject: [ProviderDomainsService, ProviderDomainsRepoToken, LiveSiteReader, ProductBindingRegistry, PrismaViewCounter],
      useFactory: (d: ProviderDomainsService, r: RegistryRepo, live: LiveSiteReader, b: ProductBindingRegistry, views: PrismaViewCounter) => new DiscoveryPageService(d, r, live, b, loadSeoServiceConfig(), views),
    },
  ],
})
export class ProviderSitePageModule {}
