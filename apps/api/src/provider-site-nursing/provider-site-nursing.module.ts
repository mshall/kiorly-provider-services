import { Module, type OnModuleInit } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { FamilyHubModule, FamilyHubService } from '@kiorly/platform/family-hub/family-hub-public';
import { PayModule, PayService } from '@kiorly/platform/pay/pay-public';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ProviderDomainsModule, ProviderDomainsRepoToken, SERVING_STATES, type RegistryRepo } from '../provider-domains/provider-domains-public';
import { ProviderSiteBookingModule, ProviderSiteBookingService } from '../provider-site-booking/provider-site-booking-public';
import { AdapterGateway, ProductBindingRegistry, ProviderSitesModule } from '../provider-sites/provider-sites-public';
import { MarketplaceNursingBackend } from './marketplace-nursing-backend';
import { NursingSiteAdapter } from './nursing-site.adapter';
import type { NursingSiteDeps, SiteFacts, StaffAuthPort } from './nursing-site.ports';
import { NursingSiteService } from './nursing-site.service';
import { PrismaNursingSiteStore } from './prisma-store';

/** Direct requests carry no commission unless an explicit agreement says so; none exists, so zero (D08). */
const DIRECT_AGREEMENT = { version: 'direct-none-v1', contracted: false, percentBps: 0 };

/**
 * Staff roles on the nursing worklist come from the platform's own role assignments (Clinic staff of the organisation). Until the Nurse edition worklist is wired to a role source,
 * nobody holds a role here, so every staff operation answers FORBIDDEN: the safe default, never an open door.
 */
const DENY_STAFF: StaffAuthPort = { rolesOf: async () => ({ roles: new Set<'DISPATCHER' | 'NURSE'>(), staffId: null, branchIds: null }) };
export const NursingStaffAuthToken = Symbol('NURSING_SITE_STAFF_AUTH');

/**
 * V6-L Nursing adapter of the provider-sites engine. No HTTP route and no job of its own: the engine's renderer and the V6-C workspace call the adapter through AdapterGateway.
 * It registers the NURSING product binding (modules entitled only while the organisation has a home-nursing service behind it) and the adapter. PROVIDER_SITES_ENABLED stays the master
 * switch and `nursing.passport_portal` stays launch-locked: this module never reads, writes or bypasses either.
 */
@Module({
  imports: [PrismaModule, ProviderDomainsModule, PayModule, FamilyHubModule, ProviderSitesModule, ProviderSiteBookingModule],
  providers: [
    { provide: NursingStaffAuthToken, useValue: DENY_STAFF },
    {
      provide: NursingSiteService, inject: [PrismaService, FamilyHubService, PayService, ProviderSiteBookingService, ProviderDomainsRepoToken, NursingStaffAuthToken],
      useFactory: (db: PrismaService, family: FamilyHubService, pay: PayService, siteBooking: ProviderSiteBookingService, registry: RegistryRepo, staffAuth: StaffAuthPort) => {
        const siteFacts = async (siteId: string): Promise<SiteFacts | null> => {
          const site = await registry.getSite(siteId); if (!site) return null;
          const hosts = (await registry.listBindings(siteId)).filter((b) => (SERVING_STATES as readonly string[]).includes(b.state));
          const primary = hosts.find((b) => b.isPrimary) ?? hosts[0] ?? null;
          return { siteServes: site.publication === 'PUBLISHED' && !!primary, canonicalHost: primary?.host ?? null, hostOrigin: primary?.origin ?? 'INCLUDED', slug: site.slug, locale: 'ar' };
        };
        const deps: NursingSiteDeps = {
          backend: new MarketplaceNursingBackend(db, family, pay), store: new PrismaNursingSiteStore(db), staffAuth, siteFacts, directAgreement: async () => DIRECT_AGREEMENT,
          now: () => new Date(), newId: (p) => `${p}_${randomBytes(12).toString('base64url')}`, requestExpiryHours: 48,
        };
        return new NursingSiteService(deps, siteBooking);
      },
    },
  ],
  exports: [NursingSiteService],
})
export class ProviderSiteNursingModule implements OnModuleInit {
  constructor(private readonly svc: NursingSiteService, private readonly gateway: AdapterGateway, private readonly bindings: ProductBindingRegistry, private readonly db: PrismaService) {}
  onModuleInit(): void {
    this.gateway.register(new NursingSiteAdapter(this.svc));
    this.bindings.register({
      product: 'NURSING',
      // Entitled only while a home-nursing provider of a mapped Clinic (Nurse edition or Clinic with home nurses) belongs to the organisation: server truth, never the stored model.
      entitledModules: async (site) => {
        const maps = await this.db.identityMapping.findMany({ where: { product: 'KIORLY_CLINIC', status: 'ACTIVE', entityType: 'ORGANIZATION', canonicalId: site.organizationId }, select: { localId: true }, take: 200 });
        if (!maps.length) return [];
        const n = await this.db.provider.count({ where: { clinicId: { in: maps.map((m) => m.localId) }, careType: 'HOME_NURSING', status: 'LIVE', serviceLocations: { has: 'HOME' } } });
        return n > 0 ? ['nursing.visit_request', 'nursing.coverage', 'nursing.packages', 'nursing.family_request'] : [];
      },
      offerings: async (site) => {
        const maps = await this.db.identityMapping.findMany({ where: { product: 'KIORLY_CLINIC', status: 'ACTIVE', entityType: 'ORGANIZATION', canonicalId: site.organizationId }, select: { localId: true }, take: 200 });
        if (!maps.length) return [];
        const rows = await this.db.provider.findMany({ where: { clinicId: { in: maps.map((m) => m.localId) }, careType: 'HOME_NURSING', status: 'LIVE', serviceLocations: { has: 'HOME' } }, select: { id: true, nameEn: true, nameAr: true }, take: 100 });
        // Opaque id plus a label; never a price, a coverage list or a staff name.
        return rows.map((r) => ({ ref: `nursing:${r.id}`, product: 'NURSING' as const, label: { ...(r.nameEn ? { en: r.nameEn } : {}), ...(r.nameAr ? { ar: r.nameAr } : {}) } }));
      },
    });
  }
}
