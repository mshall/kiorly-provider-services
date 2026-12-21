import { Module } from '@nestjs/common';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ProviderDomainsModule, ProviderDomainsRepoToken, ProviderDomainsService, type RegistryRepo } from '../provider-domains/provider-domains-public';
import { ProviderEntitlementsGuard, commercialEnv } from './entitlements.guard';
import { ProviderEntitlementsAdminController } from './entitlements.controller';
import { ProviderEntitlementsService } from './entitlements.service';
import { PrismaSiteDirectory } from './prisma-directory';

/** PROVIDER DOMAINS V5-E: plan matrix, entitlement application, cost sheet, operator view. No new tables: plan snapshots live in the V5-A append-only audit. */
@Module({
  imports: [PrismaModule, ProviderDomainsModule],
  controllers: [ProviderEntitlementsAdminController],
  providers: [
    ProviderEntitlementsGuard,
    { provide: ProviderEntitlementsService, inject: [ProviderDomainsService, ProviderDomainsRepoToken, PrismaService], useFactory: (d: ProviderDomainsService, repo: RegistryRepo, db: PrismaService) => new ProviderEntitlementsService(d, repo, new PrismaSiteDirectory(db), { env: commercialEnv() }) },
  ],
  exports: [ProviderEntitlementsService],
})
export class ProviderEntitlementsModule {}
