import { Module } from '@nestjs/common';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { RelationshipsModule } from '@kiorly/platform/relationships/relationships-public';
import { IdentitySupport } from '@kiorly/platform/relationships/relationships-public';
import { ProviderDomainsModule, ProviderDomainsRepoToken, ProviderDomainsService, type RegistryRepo } from '../provider-domains/provider-domains-public';
import { ProviderSitesService, type AccessPort, type ContextPort } from './provider-sites.service';
import { PrismaSitesRepo } from './prisma-sites-repo';
import { ProviderDomainsRegistryGateway } from './registry-gateway';
import { previewSecrets } from './provider-sites.config';
import { SitesAccessToken, SitesContextToken, SitesRepoToken } from './provider-sites.tokens';
import { AdapterGateway } from './adapter-contract';
import { MyWebsiteController, MyWebsiteGuard } from './my-website/my-website.controller';
import { MyWebsiteService } from './my-website/my-website.service';
import { CompositeContext, MediaConsentRegistry, MediaConsentToken, MyWebsiteAccess, MyWebsiteStoreToken, OwnerToken, ProductBindingRegistry, ProfileToken, type MediaConsentPort, type OwnerPort, type ProfilePort } from './my-website/ports';
import { IdentityOwnerPort, MasterOrganizationProfilePort } from './my-website/prisma-ports';
import { PrismaMyWebsiteStore } from './my-website/prisma-store';
import type { MyWebsiteStore } from './my-website/store.port';

/**
 * V6-B engine plus the V6-C My Website workspace. Safe defaults: a product module is entitled only when its lane registers a binding (ProductBindingRegistry), media has no consent
 * until a media port says so, and a member is anyone holding the owner right or a role grant. Nothing publishes by accident, and the switch PROVIDER_SITES_ENABLED stays OFF by default.
 */
@Module({
  imports: [PrismaModule, ProviderDomainsModule, RelationshipsModule],
  controllers: [MyWebsiteController],
  providers: [
    MyWebsiteGuard,
    ProductBindingRegistry,
    { provide: SitesRepoToken, inject: [PrismaService], useFactory: (db: PrismaService) => new PrismaSitesRepo(db) },
    { provide: MyWebsiteStoreToken, inject: [PrismaService], useFactory: (db: PrismaService) => new PrismaMyWebsiteStore(db) },
    { provide: OwnerToken, inject: [PrismaService, IdentitySupport], useFactory: (db: PrismaService, id: IdentitySupport) => new IdentityOwnerPort(db, id) },
    { provide: ProfileToken, inject: [PrismaService], useFactory: (db: PrismaService) => new MasterOrganizationProfilePort(db) },
    // Product lanes add their own media port to the registry; nothing is consented until one does.
    MediaConsentRegistry,
    { provide: MediaConsentToken, useExisting: MediaConsentRegistry },
    { provide: SitesAccessToken, inject: [MyWebsiteStoreToken, OwnerToken], useFactory: (store: MyWebsiteStore, owners: OwnerPort) => new MyWebsiteAccess(store, owners) },
    { provide: SitesContextToken, inject: [ProductBindingRegistry, MediaConsentToken, ProfileToken], useFactory: (b: ProductBindingRegistry, m: MediaConsentPort, p: ProfilePort) => new CompositeContext(b, m, p) },
    { provide: AdapterGateway, useFactory: () => new AdapterGateway() },
    {
      provide: ProviderSitesService, inject: [SitesRepoToken, ProviderDomainsService, ProviderDomainsRepoToken, SitesContextToken, SitesAccessToken, MyWebsiteStoreToken],
      useFactory: (repo: PrismaSitesRepo, domains: ProviderDomainsService, reg: RegistryRepo, ctx: ContextPort, access: AccessPort, store: MyWebsiteStore) =>
        new ProviderSitesService(repo, new ProviderDomainsRegistryGateway(domains, reg), ctx, access, { previewSecrets: previewSecrets(), policyFor: async (site) => ({ separationOfDuties: (await store.getSettings(site.siteId)).separationOfDuties }) }),
    },
    {
      provide: MyWebsiteService, inject: [ProviderSitesService, SitesRepoToken, ProviderDomainsRepoToken, MyWebsiteStoreToken, SitesAccessToken, OwnerToken, ProductBindingRegistry, ProfileToken, MediaConsentToken],
      useFactory: (engine: ProviderSitesService, sites: PrismaSitesRepo, registry: RegistryRepo, store: MyWebsiteStore, access: AccessPort, owners: OwnerPort, bindings: ProductBindingRegistry, profile: ProfilePort, media: MediaConsentPort) =>
        new MyWebsiteService({ engine, sites, registry, store, access, owners, bindings, profile, media }),
    },
  ],
  exports: [ProviderSitesService, AdapterGateway, SitesRepoToken, MyWebsiteService, ProductBindingRegistry, MediaConsentToken, MediaConsentRegistry],
})
export class ProviderSitesModule {}
