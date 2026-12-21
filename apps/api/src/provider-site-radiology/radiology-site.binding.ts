import type { SiteRecord } from '../provider-domains/provider-domains-public';
import type { Offering, ProductBinding } from '../provider-sites/provider-sites-public';
import { eligibleExams } from './radiology-site-core';
import { CentreUnavailableError, type FlagPort, type RadiologyCentrePort, type RadiologySiteStore } from './radiology-site.ports';
import { RADIOLOGY_PORTAL_FLAG } from './radiology-site.service';

/**
 * Radiology ProductBinding for My Website. A site can publish `radiology.request` only while ALL hold, read fresh: the site is linked to a radiology centre, the centre is
 * reachable, and the launch-locked flag `radiology.passport_portal_v1` is ON for the organisation (gate evidence is the founder's; this code never sets it). Offerings are
 * opaque exam refs with a label: never prices, stock or availability.
 */
export class RadiologyBinding implements ProductBinding {
  readonly product = 'RADIOLOGY' as const;
  constructor(private readonly store: RadiologySiteStore, private readonly centre: RadiologyCentrePort, private readonly flags: FlagPort) {}
  async entitledModules(site: SiteRecord): Promise<readonly string[]> {
    const link = await this.store.centreLink(site.siteId);
    if (!link || !link.active || link.organizationId !== site.organizationId) return [];
    if (!(await this.flags.isOn(RADIOLOGY_PORTAL_FLAG, site.organizationId))) return [];
    return ['radiology.request'];
  }
  async offerings(site: SiteRecord): Promise<Offering[]> {
    const link = await this.store.centreLink(site.siteId);
    if (!link || !link.active || link.organizationId !== site.organizationId) return [];
    try {
      const exams = eligibleExams(await this.centre.exams({ siteId: site.siteId, organizationId: site.organizationId, branchId: link.branchId, facilityId: link.facilityId }), site.branchId ?? link.branchId);
      return exams.sort((a, b) => a.examRef.localeCompare(b.examRef)).map((e) => ({ ref: e.examRef, product: 'RADIOLOGY' as const, label: e.name }));
    } catch (e) { if (e instanceof CentreUnavailableError) return []; throw e; }
  }
}
