import { Module } from '@nestjs/common';
import { ProviderDomainsModule, ProviderDomainsRepoToken, ProviderDomainsService, type RegistryRepo } from '../provider-domains/provider-domains-public';
import { loadSeoServiceConfig } from '../provider-site-seo/provider-site-seo.config';
import { ProductBindingRegistry, ProviderSitesModule, ProviderSitesService } from '../provider-sites/provider-sites-public';
import { ProviderSitePageController, ProviderSitePageGuard } from './provider-site-page.controller';
import { ProviderSitePageService } from './provider-site-page.service';

/** V5-R: the public read behind the direct-site page renderer. No tables of its own. */
@Module({
  imports: [ProviderDomainsModule, ProviderSitesModule],
  controllers: [ProviderSitePageController],
  providers: [
    ProviderSitePageGuard,
    {
      provide: ProviderSitePageService, inject: [ProviderDomainsService, ProviderDomainsRepoToken, ProviderSitesService, ProductBindingRegistry],
      useFactory: (d: ProviderDomainsService, r: RegistryRepo, s: ProviderSitesService, b: ProductBindingRegistry) => new ProviderSitePageService(d, r, s, b, loadSeoServiceConfig()),
    },
  ],
})
export class ProviderSitePageModule {}
