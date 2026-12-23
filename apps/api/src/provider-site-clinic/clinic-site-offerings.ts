import { offeringRef, sourceLabel, type Offering, type OfferingKind } from '../provider-sites/provider-sites-public';
import { refOf } from './clinic-site-core';
import type { ClinicSiteBackend, ProviderRow, SiteScope } from './clinic-site.ports';

export interface ClinicOfferingDeps {
  backend: Pick<ClinicSiteBackend, 'scope' | 'listProviders'>;
  /** True when the platform has paused this organisation's listing (the booking system then refuses new bookings). */
  listingPaused(tenantId: string, market: string): Promise<boolean>;
}

/**
 * What a Clinic site may list: from the published listings the booking system itself books (status LIVE, in the site's market, inside the site's organisation or branch),
 * only practitioners with at least one in-clinic visit type, their visit types and their clinics. Labels are the listing's own text. No price, deposit, id or slot leaves here.
 */
export async function clinicOfferings(d: ClinicOfferingDeps, site: SiteScope & { market: string }): Promise<Offering[]> {
  const t = await d.backend.scope(site);
  if (!t.clinicIds.length) return [];
  const paused = new Map<string, boolean>();
  const rows: ProviderRow[] = [];
  for (const p of await d.backend.listProviders(t, {})) {
    if (p.status !== 'LIVE' || p.market !== site.market || !t.clinicIds.includes(p.clinicId) || !p.fees.length) continue;
    if (p.tenantId) {
      if (!paused.has(p.tenantId)) paused.set(p.tenantId, await d.listingPaused(p.tenantId, p.market));
      if (paused.get(p.tenantId)) continue;
    }
    rows.push(p);
  }
  const groups = new Map<string, Array<Record<string, string | null>>>();
  const kinds = new Map<string, OfferingKind>();
  const add = (ref: string, kind: OfferingKind, en: string | null, ar: string | null) => { kinds.set(ref, kind); groups.set(ref, [...(groups.get(ref) ?? []), { en, ar }]); };
  const sorted = [...rows].sort((a, b) => a.providerId.localeCompare(b.providerId));
  // one line per visit type of a clinic, however many practitioners give it
  for (const p of sorted) for (const f of p.fees) add(offeringRef('cl', 'SERVICE', p.clinicId, f.typeId), 'SERVICE', f.nameEn, f.nameAr);
  for (const p of sorted) add(offeringRef('cl', refOf({ kind: 'PRACTITIONER', providerId: p.providerId })), 'PRACTITIONER', p.nameEn, p.nameAr);
  for (const p of sorted) add(offeringRef('cl', refOf({ kind: 'BRANCH', clinicId: p.clinicId })), 'BRANCH', p.clinicNameEn, p.clinicNameAr);
  return [...groups].flatMap(([ref, names]) => {
    const label = sourceLabel(...names);
    return Object.keys(label).length ? [{ ref, product: 'CLINIC' as const, kind: kinds.get(ref)!, label }] : [];
  });
}
