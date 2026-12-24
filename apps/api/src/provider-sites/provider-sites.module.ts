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
import { SiteGovernanceController } from './governance/governance.controller';
import { SiteGovernanceService } from './governance/governance.service';
import { PractitionerGateToken, StorePractitionerGate, type PractitionerGate } from './governance/gate';
import { PrismaGovernanceStore } from './governance/prisma-store';
import { GovernanceStoreToken, type GovernanceStore } from './governance/store.port';

/**
 * V6-B engine plus the V6-C My Website workspace. Safe defaults: a product module is entitled only when its lane registers a binding (ProductBindingRegistry), media has no consent
 * until a media port says so, and a member is anyone holding the owner right or a role grant. Nothing publishes by accident, and the switch PROVIDER_SITES_ENABLED stays OFF by default.
 */
@Module({
  imports: [PrismaModule, ProviderDomainsModule, RelationshipsModule],
  controllers: [MyWebsiteController, SiteGovernanceController],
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
    { provide: GovernanceStoreToken, inject: [PrismaService], useFactory: (db: PrismaService) => new PrismaGovernanceStore(db) },
    { provide: PractitionerGateToken, inject: [GovernanceStoreToken], useFactory: (g: GovernanceStore) => new StorePractitionerGate(g) },
    { provide: SitesAccessToken, inject: [MyWebsiteStoreToken, OwnerToken, GovernanceStoreToken], useFactory: (store: MyWebsiteStore, owners: OwnerPort, g: GovernanceStore) => new MyWebsiteAccess(store, owners, g) },
    { provide: SitesContextToken, inject: [ProductBindingRegistry, MediaConsentToken, ProfileToken, PractitionerGateToken], useFactory: (b: ProductBindingRegistry, m: MediaConsentPort, p: ProfilePort, gate: PractitionerGate) => new CompositeContext(b, m, p, gate) },
    {
      provide: SiteGovernanceService, inject: [GovernanceStoreToken, SitesRepoToken, ProviderDomainsRepoToken, ProviderDomainsService, SitesAccessToken, OwnerToken, ProductBindingRegistry],
      useFactory: (g: GovernanceStore, sites: PrismaSitesRepo, registry: RegistryRepo, domains: ProviderDomainsService, access: AccessPort, owners: OwnerPort, bindings: ProductBindingRegistry) =>
        new SiteGovernanceService({ store: g, sites, registry, publisher: new ProviderDomainsRegistryGateway(domains, registry), access, owners, bindings }),
    },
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
  exports: [ProviderSitesService, AdapterGateway, SitesRepoToken, MyWebsiteService, ProductBindingRegistry, MediaConsentToken, MediaConsentRegistry, PractitionerGateToken],
})
export class ProviderSitesModule {}
