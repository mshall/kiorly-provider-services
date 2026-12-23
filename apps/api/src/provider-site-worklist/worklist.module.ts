import { Module } from '@nestjs/common';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { IdentitySupport, RelationshipsModule } from '@kiorly/platform/relationships/relationships-public';
import { ProviderDomainsModule, ProviderDomainsRepoToken, type RegistryRepo } from '../provider-domains/provider-domains-public';
import { ProviderSitesModule, SitesRepoToken, type SitesRepo } from '../provider-sites/provider-sites-public';
import { ClinicSiteService, ProviderSiteClinicModule } from '../provider-site-clinic/provider-site-clinic-public';
import { DentalSiteService, ProviderSiteDentalModule } from '../provider-site-dental/provider-site-dental-public';
import { LabSiteService, ProviderSiteLabModule } from '../provider-site-lab/provider-site-lab-public';
import { PharmacySiteService, ProviderSitePharmacyModule } from '../provider-site-pharmacy/provider-site-pharmacy-public';
import { ProviderSiteRadiologyModule, RadiologySiteService } from '../provider-site-radiology/provider-site-radiology-public';
import { PrismaActionLedger } from './ledger';
import { SiteWorklistController, SiteWorklistGuard } from './worklist.controller';
import { AUDIT_EVENT, SiteWorklistService } from './worklist.service';

/**
 * V6-B03. No tables of its own. NURSING is deliberately absent: its staff authorisation port denies everyone (item B05) and this list must not become a way around it.
 * Lab and Pharmacy are view only because their own systems accept and fulfil; Radiology can only decline here because confirmation needs the qualified checks.
 */
@Module({
  imports: [PrismaModule, RelationshipsModule, ProviderDomainsModule, ProviderSitesModule, ProviderSiteClinicModule, ProviderSiteDentalModule, ProviderSiteLabModule, ProviderSitePharmacyModule, ProviderSiteRadiologyModule],
  controllers: [SiteWorklistController],
  providers: [
    SiteWorklistGuard,
    {
      provide: SiteWorklistService,
      inject: [PrismaService, IdentitySupport, ProviderDomainsRepoToken, SitesRepoToken, ClinicSiteService, DentalSiteService, LabSiteService, PharmacySiteService, RadiologySiteService],
      useFactory: (db: PrismaService, identity: IdentitySupport, registry: RegistryRepo, sites: SitesRepo, clinic: ClinicSiteService, dental: DentalSiteService, lab: LabSiteService, pharmacy: PharmacySiteService, radiology: RadiologySiteService) => new SiteWorklistService({
        sitesOf: async (organizationId) => (await registry.listSitesByOrganization(organizationId)).map((s) => ({ siteId: s.siteId, organizationId: s.organizationId, branchId: s.branchId })),
        site: async (siteId) => { const s = await registry.getSite(siteId); return s ? { siteId: s.siteId, organizationId: s.organizationId, branchId: s.branchId } : null; },
        mayWork: async (sub, organizationId, branchId) => (await identity.authorize(db, sub, 'SCHEDULE', { organizationId, ...(branchId ? { branchId } : {}) })).allowed,
        sources: {
          CLINIC: { list: (s, o, n) => clinic.staffList(s, o, n), get: (s, o, id) => clinic.staffGet(s, o, id), act: (s, o, id, a) => clinic.staffAct(s, o, id, a) },
          DENTAL: { list: (s, o, n) => dental.staffList(s, o, n), get: (s, o, id) => dental.staffGet(s, o, id), act: (s, o, id, a) => dental.staffAct(s, o, id, a) },
          RADIOLOGY: {
            list: (s, o, n) => radiology.staffList(s, o, n), get: (s, o, id) => radiology.staffGet(s, o, id), branchOf: (s) => radiology.centreBranch(s),
            act: async (siteId, organizationId, requestId, _action, actorSub) => { // DECLINE is the only action a row offers
              const row = (await radiology.staffGet(siteId, organizationId, requestId))!;
              await radiology.decline({ sub: actorSub, organizationId, branchIds: [row.branchId!] }, siteId, requestId, 'STAFF_DECLINED');
            },
          },
          LAB: { list: (s, o, n) => lab.staffList(s, o, n) },
          PHARMACY: { list: (s, o, n) => pharmacy.staffList(s, o, n) },
        },
        ledger: new PrismaActionLedger(db),
        audit: (siteId, actor, detail) => sites.addEvent({ siteId, event: AUDIT_EVENT, actor, detail }),
      }),
    },
  ],
})
export class ProviderSiteWorklistModule {}
