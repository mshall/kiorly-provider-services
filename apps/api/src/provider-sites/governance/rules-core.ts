import type { I18nText, ProductKey } from '../site-model';

/**
 * V6 B14 (per-product publishing rights) and B15 (practitioner affiliation approval). Pure.
 * Rights: the PUBLISHER role says WHETHER someone may publish; a rule narrows WHICH products. The most specific rule wins:
 * this branch + member, this branch, organisation + member, organisation. No rule at all = the role covers every product (small-practice default). Owners are never narrowed.
 * Affiliation: a practitioner-organisation link is public only while APPROVED. No record means not public.
 */
export interface RightRule { organizationId: string; /** null = organisation default. */ branchId: string | null; /** null = every member. */ sub: string | null; products: ProductKey[]; updatedBy: string }

export function effectiveProducts(rules: readonly RightRule[], sub: string, site: { organizationId: string; branchId: string | null }): ReadonlySet<ProductKey> | null {
  const own = rules.filter((r) => r.organizationId === site.organizationId);
  const at = (branchId: string | null, who: string | null) => own.find((r) => r.branchId === branchId && r.sub === who);
  const rule = (site.branchId ? at(site.branchId, sub) ?? at(site.branchId, null) : undefined) ?? at(null, sub) ?? at(null, null);
  return rule ? new Set(rule.products) : null;
}

export const AFFILIATION_STATES = ['PENDING', 'APPROVED', 'REJECTED', 'REVOKED'] as const;
export type AffiliationState = (typeof AFFILIATION_STATES)[number];
export interface Affiliation {
  organizationId: string; branchId: string | null;
  /** The practitioner's offering ref (opaque, stable per product). */
  ref: string; product: ProductKey; label: I18nText;
  status: AffiliationState; requestedBy: string; decidedBy: string | null; version: number; updatedAt: string;
}

/** The record that decides for this site: the branch's own record if there is one, else the organisation's. */
export function effectiveAffiliation(all: readonly Affiliation[], ref: string, site: { organizationId: string; branchId: string | null }): Affiliation | null {
  const own = all.filter((a) => a.organizationId === site.organizationId && a.ref === ref);
  return (site.branchId ? own.find((a) => a.branchId === site.branchId) : undefined) ?? own.find((a) => a.branchId === null) ?? null;
}
