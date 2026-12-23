import { Inject, Module, type OnModuleInit } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { DentalCareService } from '../dental-care/dental-care-public';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { MARKETPLACE_OWNED_READS, type MarketplaceOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ProviderDomainsModule, ProviderDomainsRepoToken, SERVING_STATES, type RegistryRepo, type SiteRecord } from '../provider-domains/provider-domains-public';
import { ProviderSiteBookingModule, ProviderSiteBookingService } from '../provider-site-booking/provider-site-booking-public';
import { AdapterGateway, MediaConsentRegistry, ProductBindingRegistry, ProviderSitesModule } from '../provider-sites/provider-sites-public';
import { DentalPrivateService } from './dental-private.service';
import { DentalMediaConsentPort, DentalMediaService } from './dental-site-media';
import { DentalSiteAdapter } from './dental-site.adapter';
import { dentalOfferings } from './dental-site-offerings';
import type { DentalBackend, DentalSiteDeps, DentalSiteStore, MediaPurgePort, SiteFacts } from './dental-site.ports';
import { DentalSiteService } from './dental-site.service';
import { MarketplaceDentalBackend } from './marketplace-dental-backend';
import { PrismaDentalSiteStore } from './prisma-store';

/** Direct bookings carry no commission unless an explicit agreement says so; none exists, so zero. */
const DIRECT_AGREEMENT = { version: 'direct-none-v1', contracted: false, percentBps: 0 };
const StoreToken = Symbol('DENTAL_SITE_STORE');
const BackendToken = Symbol('DENTAL_SITE_BACKEND');
/** The CDN purge is not wired yet (V5-D edge): the job stays PENDING and is retried until a real purger confirms. The public projection already excludes a withdrawn image at the next read. */
const pendingPurger: MediaPurgePort = { purge: async () => ({ confirmed: false }) };

/** The modules a Dental practice may publish. All of them need the practice mapped to the organisation AND the founder-gated flags on for that organisation. */
export const DENTAL_MODULES = ['dental.request'] as const;

/**
 * V6-H Dental adapter of the provider-sites engine. No HTTP route and no job of its own: the engine's renderer and the V6-C workspace call the adapter through AdapterGateway.
 * It registers the DENTAL product binding and the adapter, and adds the dental image rights to the engine's consent registry.
 * Flag gates are never bypassed: with dental.enabled or dental.passport_portal OFF for the organisation, nothing of Dental is entitled, so nothing can be published.
 */
@Module({
  imports: [PrismaModule, ProviderDomainsModule, ProviderSitesModule, ProviderSiteBookingModule],
  providers: [
    { provide: StoreToken, inject: [PrismaService], useFactory: (db: PrismaService) => new PrismaDentalSiteStore(db) },
    { provide: BackendToken, inject: [PrismaService, DentalCareService, MARKETPLACE_OWNED_READS], useFactory: (db: PrismaService, care: DentalCareService, mr: MarketplaceOwnedReads) => new MarketplaceDentalBackend(db, care, mr) },
    {
      provide: DentalSiteService, inject: [BackendToken, StoreToken, ProviderSiteBookingService, ProviderDomainsRepoToken],
      useFactory: (backend: DentalBackend, store: DentalSiteStore, siteBooking: ProviderSiteBookingService, registry: RegistryRepo) => {
        const siteFacts = async (siteId: string): Promise<SiteFacts | null> => {
          const site = await registry.getSite(siteId); if (!site) return null;
          const hosts = (await registry.listBindings(siteId)).filter((b) => (SERVING_STATES as readonly string[]).includes(b.state));
          const primary = hosts.find((b) => b.isPrimary) ?? hosts[0] ?? null;
          return { siteServes: site.publication === 'PUBLISHED' && !!primary, canonicalHost: primary?.host ?? null, hostOrigin: primary?.origin === 'CUSTOM' ? 'CUSTOM' : 'INCLUDED' };
        };
        const deps: DentalSiteDeps = { backend, store, purger: pendingPurger, siteFacts, directAgreement: async () => DIRECT_AGREEMENT, now: () => new Date(), newId: (p) => `${p}_${randomBytes(12).toString('base64url')}`, leadMinutes: 30 };
        return new DentalSiteService(deps, siteBooking);
      },
    },
    { provide: DentalMediaService, inject: [StoreToken], useFactory: (store: DentalSiteStore) => new DentalMediaService(store, pendingPurger, () => new Date(), (p) => `${p}_${randomBytes(12).toString('base64url')}`) },
    { provide: DentalMediaConsentPort, inject: [StoreToken], useFactory: (store: DentalSiteStore) => new DentalMediaConsentPort(store, () => new Date()) },
    { provide: DentalPrivateService, inject: [PrismaService, DentalCareService, MARKETPLACE_OWNED_READS], useFactory: (db: PrismaService, care: DentalCareService, mr: MarketplaceOwnedReads) => new DentalPrivateService(new MarketplaceDentalBackend(db, care, mr), () => new Date()) },
  ],
  exports: [DentalSiteService, DentalMediaService, DentalPrivateService],
})
export class ProviderSiteDentalModule implements OnModuleInit {
  constructor(private readonly svc: DentalSiteService, private readonly gateway: AdapterGateway, private readonly bindings: ProductBindingRegistry, private readonly consents: MediaConsentRegistry, private readonly mediaPort: DentalMediaConsentPort, private readonly db: PrismaService, private readonly flags: FlagsService, @Inject(BackendToken) private readonly backend: DentalBackend) {}
  onModuleInit(): void {
    this.gateway.register(new DentalSiteAdapter(this.svc));
    this.consents.add(this.mediaPort);
    // Server truth right now: a Dental practice is mapped to the organisation AND the founder-gated flags are on for it (dental.enabled and the passport portal, GDN1). OFF means nothing is entitled.
    const entitled = async (site: SiteRecord): Promise<boolean> => {
      const mapped = (await this.db.identityMapping.count({ where: { product: 'KIORLY_DENTAL', status: 'ACTIVE', entityType: 'ORGANIZATION', canonicalId: site.organizationId } })) > 0;
      if (!mapped) return false;
      const ctx = { orgId: site.organizationId, market: site.market };
      const [enabled, portal] = await Promise.all([this.flags.isEnabled('dental.enabled', ctx), this.flags.isEnabled('dental.passport_portal', ctx)]);
      return enabled && portal;
    };
    this.bindings.register({
      product: 'DENTAL',
      entitledModules: async (site) => ((await entitled(site)) ? [...DENTAL_MODULES] : []),
      offerings: async (site) => ((await entitled(site)) ? dentalOfferings(this.backend, { siteId: site.siteId, organizationId: site.organizationId, branchId: site.branchId ?? null }) : []),
    });
  }
}
