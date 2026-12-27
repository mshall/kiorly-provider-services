import { Inject, Module, type OnModuleInit } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { ControlPlaneModule, FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { LabClient, LabModule, LabService } from '../lab/lab-public';
import { PartnerRegistry, PartnerRouting, PartnersModule } from '@kiorly/platform/partners/partners-public';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ProviderDomainsModule, ProviderDomainsRepoToken, SERVING_STATES, type RegistryRepo } from '../provider-domains/provider-domains-public';
import { ProviderSiteBookingModule, ProviderSiteBookingService } from '../provider-site-booking/provider-site-booking-public';
import { AdapterGateway, ProductBindingRegistry, ProviderSitesModule } from '../provider-sites/provider-sites-public';
import { MARKETPLACE_OWNED_ACCESS, type MarketplaceOwnedAccess } from '@kiorly/platform/common/ports/owner-reads.port';
import { SVC, type ServiceHandles } from '@kiorly/platform/common/ports/service-handles';
import { LabSiteAdapter } from './lab-site.adapter';
import { labOfferings } from './lab-site-offerings';
import type { LabSiteBackend, SiteFacts } from './lab-site.ports';
import { LabSiteService } from './lab-site.service';
import { MarketplaceLabBackend } from './marketplace-lab-backend';
import { PrismaLabSiteStore } from './prisma-store';

const LabSiteBackendToken = Symbol('LAB_SITE_BACKEND');

/**
 * V6-G Laboratory adapter of the provider-sites engine. No HTTP route and no job of its own: the engine's renderer and the V6-C workspace call the adapter through AdapterGateway.
 * It registers the LAB product binding (the booking module is entitled only while a laboratory is connected AND booking is switched on for it) and the adapter.
 * PROVIDER_SITES_ENABLED stays the master switch; lab.passport_portal and kiorly.lab_bookings are read, never changed.
 */
@Module({
  imports: [PrismaModule, ProviderSitesModule, ProviderSiteBookingModule, ProviderDomainsModule, LabModule, PartnersModule, ControlPlaneModule],
  providers: [
    { provide: LabSiteBackendToken, inject: [PrismaService, LabClient, LabService, SVC.records, FlagsService, PartnerRouting, PartnerRegistry, MARKETPLACE_OWNED_ACCESS], useFactory: (db: PrismaService, c: LabClient, l: LabService, r: ServiceHandles['records'], f: FlagsService, ro: PartnerRouting, reg: PartnerRegistry, ma: MarketplaceOwnedAccess): LabSiteBackend => new MarketplaceLabBackend(db, c, l, r, f, ro, reg, ma) },
    {
      provide: LabSiteService, inject: [PrismaService, LabSiteBackendToken, ProviderSiteBookingService, ProviderDomainsRepoToken],
      useFactory: (db: PrismaService, backend: LabSiteBackend, siteBooking: ProviderSiteBookingService, registry: RegistryRepo) => {
        const siteFacts = async (siteId: string): Promise<SiteFacts | null> => {
          const site = await registry.getSite(siteId); if (!site) return null;
          const hosts = (await registry.listBindings(siteId)).filter((b) => (SERVING_STATES as readonly string[]).includes(b.state));
          const primary = hosts.find((b) => b.isPrimary) ?? hosts[0] ?? null;
          return { siteServes: site.publication === 'PUBLISHED' && !!primary, canonicalHost: primary?.host ?? null, hostOrigin: primary?.origin ?? 'INCLUDED', slug: site.slug, locale: 'ar' };
        };
        return new LabSiteService({
          backend, store: new PrismaLabSiteStore(db), siteFacts, now: () => new Date(), newId: (p) => `${p}_${randomBytes(12).toString('base64url')}`, leadMinutes: 30,
          issueHandoff: async (i) => {
            const out = await siteBooking.issueHandoff(i);
            return out.ok ? { ok: true, url: out.url, expiresAt: out.record.expiresAt.toISOString() } : { ok: false, code: out.code };
          },
        });
      },
    },
  ],
  exports: [LabSiteService],
})
export class ProviderSiteLabModule implements OnModuleInit {
  constructor(private readonly svc: LabSiteService, private readonly gateway: AdapterGateway, private readonly bindings: ProductBindingRegistry, private readonly lab: LabService, @Inject(LabSiteBackendToken) private readonly backend: LabSiteBackend) {}
  onModuleInit(): void {
    this.gateway.register(new LabSiteAdapter(this.svc));
    // Lab order status changes (already verified and de-duplicated by the webhook layer) reach the site journey; a failure here never blocks the lab's own handling.
    this.lab.addStatusListener(async (e) => { await this.svc.applyLabEvent({ eventId: `${e.bookingId}:${e.nextStatus}`, bookingId: e.bookingId, type: 'STATUS', nextStatus: e.nextStatus }); });
    this.bindings.register({
      product: 'LAB',
      // Entitled only while a lab registration is mapped to the organisation (server truth). A published page whose booking is switched off therefore loses its booking module at render time.
      entitledModules: async (site) => {
        const t = await this.backend.scope({ siteId: site.siteId, organizationId: site.organizationId, branchId: site.branchId });
        if (!t.labIds.length) return [];
        return (await this.backend.availability(t)).active ? ['lab.booking'] : [];
      },
      offerings: (site) => labOfferings(this.backend, { siteId: site.siteId, organizationId: site.organizationId, branchId: site.branchId ?? null }),
    });
  }
}
