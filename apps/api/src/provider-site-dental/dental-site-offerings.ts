import { offeringRef, sourceLabel, type Offering, type OfferingKind } from '../provider-sites/provider-sites-public';
import { DentalBackendError, type DentalBackend, type FacilityFacts, type SiteScope } from './dental-site.ports';

/**
 * What a Dental site may list, from the practice's own public facts: services published AND bookable online AND not paused, practitioners whose credential is verified AND who
 * agreed to be listed, and the branches where something is bookable. The service plane does not offer these facts yet (NOT_WIRED), so production answers with nothing: that is
 * the honest result, not an error. No price, deposit or internal id leaves here. The caller checks the Dental flags first.
 */
export async function dentalOfferings(backend: Pick<DentalBackend, 'scope' | 'facility'>, site: SiteScope): Promise<Offering[]> {
  const t = await backend.scope(site);
  if (!t || !t.branchIds.length) return [];
  let f: FacilityFacts;
  try { f = await backend.facility(t); } catch (e) { if (e instanceof DentalBackendError) return []; throw e; }
  const inSite = (ids: readonly string[]) => ids.some((b) => t.branchIds.includes(b));
  const services = f.services.filter((s) => s.publicListed && s.bookableOnline && !s.paused && s.kind !== 'TREATMENT_SESSION' && inSite(s.branchIds));
  const open = new Set(services.flatMap((s) => s.branchIds).filter((b) => t.branchIds.includes(b)));
  const all: Array<[string, OfferingKind, Readonly<Record<string, string | null | undefined>>]> = [
    ...services.map((s): [string, OfferingKind, typeof s.label] => [offeringRef('dn', 'SERVICE', t.orgRef, s.serviceRef), 'SERVICE', s.label]),
    ...f.team.filter((p) => p.credentialVerified && p.listedPublicly && p.branchIds.some((b) => open.has(b))).map((p): [string, OfferingKind, typeof p.name] => [offeringRef('dn', 'PRACTITIONER', t.orgRef, p.practitionerRef), 'PRACTITIONER', p.name]),
    ...f.branches.filter((b) => open.has(b.branchId)).map((b): [string, OfferingKind, typeof b.name] => [offeringRef('dn', 'BRANCH', t.orgRef, b.branchId), 'BRANCH', b.name]),
  ];
  return all.flatMap(([ref, kind, name]) => {
    const label = sourceLabel(name);
    return Object.keys(label).length ? [{ ref, product: 'DENTAL' as const, kind, label }] : [];
  });
}
