import { Module, type OnModuleInit } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { PayService } from '@kiorly/platform/pay/pay-public';
import { PharmacyService } from '../pharmacy/pharmacy-public';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ProviderDomainsModule, ProviderDomainsRepoToken, SERVING_STATES, type RegistryRepo } from '../provider-domains/provider-domains-public';
import { ProviderSiteBookingModule, ProviderSiteBookingService } from '../provider-site-booking/provider-site-booking-public';
import { AdapterGateway, ProductBindingRegistry, ProviderSitesModule, ProviderSitesService } from '../provider-sites/provider-sites-public';
import { MarketplacePharmacyBackend } from './marketplace-pharmacy-backend';
import { PharmacySiteAdapter } from './pharmacy-site.adapter';
import { refOf, type SiteControlsFacts } from './pharmacy-site-core';
import type { PharmacySiteDeps, SiteFacts } from './pharmacy-site.ports';
import { PharmacySiteService } from './pharmacy-site.service';
import { PrismaPharmacySiteStore } from './prisma-store';

/** Direct orders carry no commission unless an explicit agreement says so; none exists, so zero. */
const DIRECT_AGREEMENT = { version: 'direct-none-v1', contracted: false, percentBps: 0 };

/**
 * V6-F Pharmacy adapter of the provider-sites engine. No HTTP route and no job of its own: the engine's renderer and the V6-C workspace call the adapter through AdapterGateway, and a
 * scheduler (or the status read) calls `reconcile`. It registers the PHARMACY product binding and the adapter. PROVIDER_SITES_ENABLED stays the master switch; nothing here reads or bypasses
 * a launch-locked flag (the pharmacy passport portal flag gates the Passport side, not this adapter).
 */
@Module({
  imports: [PrismaModule, ProviderDomainsModule, ProviderSitesModule, ProviderSiteBookingModule],
  providers: [
    {
      provide: MarketplacePharmacyBackend, inject: [PrismaService, PharmacyService, PayService],
      useFactory: (db: PrismaService, pharmacy: PharmacyService, pay: PayService) => new MarketplacePharmacyBackend(db, pharmacy, pay),
    },
    {
      provide: PharmacySiteService, inject: [PrismaService, MarketplacePharmacyBackend, ProviderDomainsRepoToken, ProviderSitesService, ProviderSiteBookingService],
      useFactory: (db: PrismaService, backend: MarketplacePharmacyBackend, registry: RegistryRepo, sites: ProviderSitesService, siteBooking: ProviderSiteBookingService) => {
        const siteFacts = async (siteId: string): Promise<SiteFacts | null> => {
          const site = await registry.getSite(siteId); if (!site) return null;
          const hosts = (await registry.listBindings(siteId)).filter((b) => (SERVING_STATES as readonly string[]).includes(b.state));
          const primary = hosts.find((b) => b.isPrimary) ?? hosts[0] ?? null;
          const c = (await sites.publicProjection(siteId))?.controls.PHARMACY;
          const controls: SiteControlsFacts | null = c ? { leadTimeMinutes: c.leadTimeMinutes, maxAdvanceDays: c.maxAdvanceDays, pickup: c.pickup, delivery: c.delivery, deliveryAreaRefs: c.deliveryAreaRefs, paymentMethodRefs: c.paymentMethodRefs, promotionRefs: c.promotionRefs } : null;
          return { siteServes: site.publication === 'PUBLISHED' && !!primary, canonicalHost: primary?.host ?? null, slug: site.slug, locale: 'ar', controls };
        };
        const deps: PharmacySiteDeps = { backend, store: new PrismaPharmacySiteStore(db), siteFacts, directAgreement: async () => DIRECT_AGREEMENT, now: () => new Date(), newId: (p) => `${p}_${randomBytes(12).toString('base64url')}` };
        return new PharmacySiteService(deps, async (i) => {
          const out = await siteBooking.issueHandoff({ siteId: i.siteId, intent: i.intent, returnPath: i.returnPath, facts: i.facts });
          return out.ok ? { ok: true as const, url: out.url, expiresAt: out.record.expiresAt.toISOString() } : { ok: false as const, code: (out as { code: string }).code };
        });
      },
    },
  ],
  exports: [PharmacySiteService],
})
export class ProviderSitePharmacyModule implements OnModuleInit {
  constructor(private readonly svc: PharmacySiteService, private readonly gateway: AdapterGateway, private readonly bindings: ProductBindingRegistry, private readonly backend: MarketplacePharmacyBackend) {}
  onModuleInit(): void {
    this.gateway.register(new PharmacySiteAdapter(this.svc));
    this.bindings.register({
      product: 'PHARMACY',
      // Server truth, read fresh at every publish: a storefront is publishable only while a pharmacy with a live partner connection is mapped to the organisation AND online orders are allowed for it;
      // the prescription request module only where the pharmacy system has a real intake with pharmacist review. Otherwise the module is not entitled (no inactive storefront looks active).
      entitledModules: async (site) => {
        const t = await this.backend.scope({ siteId: site.siteId, organizationId: site.organizationId, branchId: site.branchId ?? null });
        if (!t.branchIds.length) return [];
        const mods: string[] = [];
        const branches = await this.backend.branches(t);
        if (branches.some((b) => b.onlineSale === 'ENABLED')) mods.push('pharmacy.storefront');
        if (this.backend.capabilities().rxIntake && branches.some((b) => b.onlineSale === 'ENABLED' || b.onlineSale === 'REVIEW_ONLY')) mods.push('pharmacy.prescription_request');
        return mods;
      },
      offerings: async (site) => {
        const t = await this.backend.scope({ siteId: site.siteId, organizationId: site.organizationId, branchId: site.branchId ?? null });
        return (await this.backend.branches(t)).map((b) => ({ ref: refOf({ kind: 'BRANCH', branchId: b.branchId }), product: 'PHARMACY' as const, label: { ...(b.nameEn ? { en: b.nameEn } : {}), ...(b.nameAr ? { ar: b.nameAr } : {}) } }));
      },
    });
  }
}
