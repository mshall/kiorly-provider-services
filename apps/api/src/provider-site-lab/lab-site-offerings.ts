import { offeringRef, sourceLabel, type Offering } from '../provider-sites/provider-sites-public';
import { panelsAt } from './lab-site-core';
import type { LabSiteBackend, SiteScope } from './lab-site.ports';

/**
 * What a Lab site may list: the tests the connected lab itself publishes for booking at the branches inside the site, the approved panels those branches can fill, and the
 * branches. Nothing while booking is not active for the lab. Labels are the source's own text (the lab catalogue has no Arabic branch name). No price or code leaves here.
 */
export async function labOfferings(backend: Pick<LabSiteBackend, 'scope' | 'availability' | 'tests'>, site: SiteScope): Promise<Offering[]> {
  const t = await backend.scope(site);
  if (!t.labIds.length || !(await backend.availability(t)).active) return [];
  let rows;
  try { rows = (await backend.tests(t, {})).filter((r) => t.labIds.includes(r.labId)); } catch { return []; }
  const groups = new Map<string, Array<Record<string, string | null | undefined>>>();
  const branchRefs = new Set<string>();
  const add = (ref: string, en: string | null | undefined, ar: string | null | undefined) => groups.set(ref, [...(groups.get(ref) ?? []), { en, ar }]);
  const sorted = [...rows].sort((a, b) => a.labId.localeCompare(b.labId) || a.code.localeCompare(b.code));
  for (const r of sorted) add(offeringRef('lb', 'TEST', site.organizationId, r.code), r.name, r.nameAr);
  const labs = [...new Set(sorted.map((r) => r.labId))];
  for (const labId of labs) for (const p of panelsAt(sorted, labId)) add(offeringRef('lb', 'PANEL', site.organizationId, p.def.code), p.def.nameEn, p.def.nameAr);
  for (const labId of labs) { const ref = offeringRef('lb', 'BRANCH', labId); branchRefs.add(ref); add(ref, t.labNames[labId]?.en, t.labNames[labId]?.ar); }
  return [...groups].flatMap(([ref, names]) => {
    const label = sourceLabel(...names);
    return Object.keys(label).length ? [{ ref, product: 'LAB' as const, kind: branchRefs.has(ref) ? ('BRANCH' as const) : ('SERVICE' as const), label }] : [];
  });
}
