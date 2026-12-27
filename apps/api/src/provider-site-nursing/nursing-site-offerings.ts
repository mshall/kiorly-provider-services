import { offeringRef, sourceLabel, type Offering } from '../provider-sites/provider-sites-public';
import type { NursingSiteBackend, SiteScope } from './nursing-site.ports';

/**
 * What a Nursing site may list: the published (LIVE) home-nursing providers inside the site's organisation or branch and market that have a home visit to book.
 * The listing's own name only: never a price, a coverage list or a staff roster.
 */
export async function nursingOfferings(backend: Pick<NursingSiteBackend, 'scope' | 'listProviders'>, site: SiteScope & { market: string }): Promise<Offering[]> {
  const t = await backend.scope(site);
  if (!t.providerIds.length) return [];
  return (await backend.listProviders(t))
    .filter((p) => t.providerIds.includes(p.providerId) && p.status === 'LIVE' && p.market === site.market && p.services.length > 0)
    .flatMap((p) => {
      const label = sourceLabel({ en: p.nameEn, ar: p.nameAr });
      return Object.keys(label).length ? [{ ref: offeringRef('nu', 'PROVIDER', p.providerId), product: 'NURSING' as const, kind: 'SERVICE' as const, label }] : [];
    });
}
