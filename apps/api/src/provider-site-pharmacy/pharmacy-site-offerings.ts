import { offeringRef, sourceLabel, type Offering } from '../provider-sites/provider-sites-public';
import type { PharmacyBackend, SiteScope } from './pharmacy-site.ports';

/** What a Pharmacy site may list: the branches inside the site, by their own names. No item, price or stock leaves here. */
export async function pharmacyOfferings(backend: Pick<PharmacyBackend, 'scope' | 'branches'>, site: SiteScope): Promise<Offering[]> {
  const t = await backend.scope(site);
  if (!t.branchIds.length) return [];
  return (await backend.branches(t)).filter((b) => t.branchIds.includes(b.branchId)).flatMap((b) => {
    const label = sourceLabel({ en: b.nameEn, ar: b.nameAr });
    return Object.keys(label).length ? [{ ref: offeringRef('ph', 'BRANCH', b.branchId), product: 'PHARMACY' as const, kind: 'BRANCH' as const, label }] : [];
  });
}
