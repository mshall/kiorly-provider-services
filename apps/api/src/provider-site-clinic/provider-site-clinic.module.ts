import { Inject, Module, type OnModuleInit } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { MARKETPLACE_OWNED_ACCESS, type MarketplaceOwnedAccess } from '@kiorly/platform/common/ports/owner-reads.port';
import { BookingService } from '../booking/booking-public';
import { CatalogService } from '../catalog/catalog-public';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { PayService } from '@kiorly/platform/pay/pay-public';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ProviderDomainsModule, ProviderDomainsRepoToken, SERVING_STATES, type RegistryRepo } from '../provider-domains/provider-domains-public';
import { ProviderSiteBookingModule, ProviderSiteBookingService } from '../provider-site-booking/provider-site-booking-public';
import { AdapterGateway, ProductBindingRegistry, ProviderSitesModule, PractitionerGateToken, type PractitionerGate } from '../provider-sites/provider-sites-public';
import { ClinicSiteAdapter } from './clinic-site.adapter';
import { clinicOfferings } from './clinic-site-offerings';
import type { ClinicSiteBackend, ClinicSiteDeps, SiteFacts } from './clinic-site.ports';
import { ClinicSiteService } from './clinic-site.service';
import { MarketplaceClinicBackend } from './marketplace-clinic-backend';
import { PrismaClinicSiteStore } from './prisma-store';

/** Direct bookings carry no commission unless an explicit agreement says so; none exists, so zero (D08). */
const DIRECT_AGREEMENT = { version: 'direct-none-v1', contracted: false, percentBps: 0 };
const ClinicSiteBackendToken = Symbol('CLINIC_SITE_BACKEND');

/**
 * V6-E Clinic adapter of the provider-sites engine. No HTTP route and no job of its own: the engine's renderer and the V6-C workspace call the adapter through AdapterGateway.
 * It registers the CLINIC product binding (modules entitled only while the organisation has a Clinic behind it) and the adapter. PROVIDER_SITES_ENABLED stays the master switch.
 */
@Module({
  imports: [PrismaModule, ProviderDomainsModule, ProviderSitesModule, ProviderSiteBookingModule],
  providers: [
    { provide: ClinicSiteBackendToken, inject: [PrismaService, BookingService, CatalogService, PayService, FlagsService, MARKETPLACE_OWNED_ACCESS], useFactory: (db: PrismaService, booking: BookingService, catalog: CatalogService, pay: PayService, flags: FlagsService, marketAccess: MarketplaceOwnedAccess) => new MarketplaceClinicBackend(db, booking, catalog, pay, flags, marketAccess) },
    {
      provide: ClinicSiteService, inject: [PrismaService, ClinicSiteBackendToken, ProviderSiteBookingService, ProviderDomainsRepoToken, PractitionerGateToken],
      useFactory: (db: PrismaService, backend: ClinicSiteBackend, siteBooking: ProviderSiteBookingService, registry: RegistryRepo, practitioners: PractitionerGate) => {
        const siteFacts = async (siteId: string): Promise<SiteFacts | null> => {
          const site = await registry.getSite(siteId); if (!site) return null;
          const hosts = (await registry.listBindings(siteId)).filter((b) => (SERVING_STATES as readonly string[]).includes(b.state));
          const primary = hosts.find((b) => b.isPrimary) ?? hosts[0] ?? null;
          return { siteServes: site.publication === 'PUBLISHED' && !!primary, canonicalHost: primary?.host ?? null, hostOrigin: primary?.origin ?? 'INCLUDED', slug: site.slug, locale: 'ar' };
        };
        const deps: ClinicSiteDeps = {
          backend, practitioners, store: new PrismaClinicSiteStore(db), siteFacts, directAgreement: async () => DIRECT_AGREEMENT,
          now: () => new Date(), newId: (p) => `${p}_${randomBytes(12).toString('base64url')}`, transferNoticeMinutes: 120, leadMinutes: 30,
        };
        return new ClinicSiteService(deps, siteBooking);
      },
    },
  ],
  exports: [ClinicSiteService],
})
export class ProviderSiteClinicModule implements OnModuleInit {
  constructor(private readonly svc: ClinicSiteService, private readonly gateway: AdapterGateway, private readonly bindings: ProductBindingRegistry, private readonly db: PrismaService, @Inject(ClinicSiteBackendToken) private readonly backend: ClinicSiteBackend, private readonly flags: FlagsService) {}
  onModuleInit(): void {
    this.gateway.register(new ClinicSiteAdapter(this.svc));
    this.bindings.register({
      product: 'CLINIC',
      // Entitled only while a Clinic is mapped to the organisation (server truth); the publish gate then lets the booking and practitioner modules go live.
      entitledModules: async (site) => ((await this.db.identityMapping.count({ where: { product: 'KIORLY_CLINIC', status: 'ACTIVE', entityType: 'ORGANIZATION', canonicalId: site.organizationId } })) > 0 ? ['clinic.booking', 'clinic.practitioners'] : []),
      offerings: (site) => clinicOfferings(
        { backend: this.backend, listingPaused: async (orgId, market) => (await this.flags.evaluate('clinic.kiorly_listing', { market, orgId })).reason === 'OFF_ORG' },
        { siteId: site.siteId, organizationId: site.organizationId, branchId: site.branchId ?? null, market: site.market },
      ),
    });
  }
}
