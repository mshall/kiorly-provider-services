import { Module } from '@nestjs/common';
import { ProviderDomainsModule, ProviderDomainsService, ProviderDomainsRepoToken, type RegistryRepo } from '../provider-domains/provider-domains-public';
import { ProviderSiteSeoController } from './provider-site-seo.controller';
import { ProviderSiteSeoGuard, loadSeoServiceConfig } from './provider-site-seo.config';
import { MinimalProjectionPort, ProviderSiteSeoService } from './provider-site-seo.service';

/** PROVIDER SITE SEO V5-B: canonical, hreflang, sitemap, robots, structured data and safe redirects for provider direct sites. No tables of its own; reads the V5-A registry. */
@Module({
  imports: [ProviderDomainsModule],
  controllers: [ProviderSiteSeoController],
  providers: [
    ProviderSiteSeoGuard,
    {
      provide: ProviderSiteSeoService, inject: [ProviderDomainsService, ProviderDomainsRepoToken],
      useFactory: (domains: ProviderDomainsService, repo: RegistryRepo) => {
        const cfg = loadSeoServiceConfig();
        return new ProviderSiteSeoService(domains, repo, new MinimalProjectionPort(cfg.env.servedLocales, cfg.env.defaultLocale), cfg);
      },
    },
  ],
  exports: [ProviderSiteSeoService],
})
export class ProviderSiteSeoModule {}
