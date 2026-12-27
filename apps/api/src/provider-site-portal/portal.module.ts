import { Module } from '@nestjs/common';
import { ipHashOf } from '@kiorly/platform/common/privacy-hash';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ProviderDomainsModule, ProviderDomainsRepoToken, type RegistryRepo } from '../provider-domains/provider-domains-public';
import { ProviderSiteBookingModule, ProviderSiteBookingService } from '../provider-site-booking/provider-site-booking-public';
import { ClinicSiteService, ProviderSiteClinicModule } from '../provider-site-clinic/provider-site-clinic-public';
import { JourneyLimiter } from '../provider-site-journey/provider-site-journey-public';
import { LabSiteService, ProviderSiteLabModule } from '../provider-site-lab/provider-site-lab-public';
import { AdapterGateway, ProviderSitesModule, type StatusView } from '../provider-sites/provider-sites-public';
import { ProviderSitePortalController, ProviderSitePortalGuard } from './portal.controller';
import { ProviderSitePortalService, type OwnedRequest } from './portal.service';

/** V6 B04: authenticated patient routes. No table of its own: the ticket is the V5-F handoff and ownership stays in the product tables. */
@Module({
  imports: [PrismaModule, ProviderDomainsModule, ProviderSitesModule, ProviderSiteBookingModule, ProviderSiteClinicModule, ProviderSiteLabModule],
  controllers: [ProviderSitePortalController],
  providers: [
    ProviderSitePortalGuard,
    JourneyLimiter,
    {
      provide: ProviderSitePortalService,
      inject: [PrismaService, ProviderSiteBookingService, ProviderDomainsRepoToken, ClinicSiteService, LabSiteService, AdapterGateway, JourneyLimiter],
      useFactory: (db: PrismaService, handoffs: ProviderSiteBookingService, registry: RegistryRepo, clinic: ClinicSiteService, lab: LabSiteService, gateway: AdapterGateway, l: JourneyLimiter) => new ProviderSitePortalService({
        // the patient keeps access to a request even when the site is later unpublished, and the return URL is never followed
        redeem: (ticket) => handoffs.redeemHandoff(ticket, { callerSub: null, siteServes: true, canonicalHost: 'ticket.invalid', expectedIntent: 'SIGN_IN' }),
        site: async (siteId) => { const s = await registry.getSite(siteId); return s ? { organizationId: s.organizationId, slug: s.slug } : null; },
        claim: (product, i) => (product === 'CLINIC' ? clinic.claimGuest(i) : lab.claimGuest({ siteId: i.siteId, organizationId: i.organizationId, orderId: i.requestId, claimant: i.claimant })),
        owned: async (product, sub, limit): Promise<OwnedRequest[]> => {
          const q = { where: { ownerSub: sub, ownerKind: 'PASSPORT' }, orderBy: { createdAt: 'desc' as const }, take: limit };
          if (product === 'CLINIC') return (await db.clinicSiteBooking.findMany(q)).map((r) => ({ siteId: r.siteId, organizationId: r.organizationId, branchId: r.branchId, requestId: r.requestId, createdAt: r.createdAt.toISOString() }));
          return (await db.labSiteOrder.findMany(q)).map((r) => ({ siteId: r.siteId, organizationId: r.organizationId, branchId: r.branchId, requestId: r.orderId, createdAt: r.createdAt.toISOString() }));
        },
        status: (product, r, sub) => gateway.call<StatusView | null>({ siteId: r.siteId, organizationId: r.organizationId, branchId: r.branchId, product, source: 'DIRECT' }, 'STATUS', { locale: 'ar', actor: { kind: 'PASSPORT', subjectId: sub } }, { requestId: r.requestId }),
        limiter: l.limiter, clientHash: (ip) => ipHashOf(ip),
      }),
    },
  ],
})
export class ProviderSitePortalModule {}
