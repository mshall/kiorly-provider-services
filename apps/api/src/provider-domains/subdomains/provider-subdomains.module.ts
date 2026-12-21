import { Module } from '@nestjs/common';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { RelationshipsModule } from '@kiorly/platform/relationships/relationships-public';
import { ProviderDomainsModule } from '../provider-domains.module';
import { loadProviderDomainsConfig } from '../provider-domains.config';
import { ProviderDomainsGuard } from '../provider-domains.config';
import { noopNotifier, ProviderDomainsService } from '../provider-domains.service';
import { ProviderDomainsRepoToken } from '../provider-domains.tokens';
import type { RegistryRepo } from '../registry.port';
import { PrismaRedirects, PrismaReservations, PrismaReviews } from './prisma-subdomain-repos';
import { ProviderSubdomainsAdminController, ProviderSubdomainsController, SiteRedirectController } from './provider-subdomains.controller';
import { loadReservationPolicy } from './reservation-core';
import { ReservedNameRegistry } from './slug-policy';
import { ConfigHostVerifier, SubdomainLifecycleService } from './subdomain-lifecycle.service';

/**
 * PROVIDER SUBDOMAIN LIFECYCLE V7 (sections 07-12) on top of the V5-A registry: availability, reservations, rename with a redirect period, release and reuse, stable QR redirect ids,
 * reserved-name and confusable checks. New tables only. Behind the same switch as the registry (PROVIDER_DOMAINS_ENABLED, code default OFF).
 */
@Module({
  imports: [PrismaModule, RelationshipsModule, ProviderDomainsModule],
  controllers: [ProviderSubdomainsController, SiteRedirectController, ProviderSubdomainsAdminController],
  providers: [
    ProviderDomainsGuard,
    {
      provide: SubdomainLifecycleService, inject: [PrismaService, ProviderDomainsService, ProviderDomainsRepoToken],
      useFactory: (db: PrismaService, domains: ProviderDomainsService, repo: RegistryRepo) => {
        const cfg = loadProviderDomainsConfig();
        return new SubdomainLifecycleService(domains, repo, new PrismaReservations(db), new PrismaRedirects(db), new PrismaReviews(db), ReservedNameRegistry.fromEnv(), cfg, loadReservationPolicy(), new ConfigHostVerifier(cfg), noopNotifier);
      },
    },
  ],
  exports: [SubdomainLifecycleService],
})
export class ProviderSubdomainsModule {}
