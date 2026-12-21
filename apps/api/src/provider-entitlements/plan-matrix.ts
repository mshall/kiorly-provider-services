import type { CustomDomainEntitlement, EntitlementState } from '../provider-domains/provider-domains-public';

/**
 * PROVIDER DOMAINS V5-E: the proposed plan matrix (V5 section 07). Pure, no I/O. Seeded in isolated TEST only: no real billing, no real prices.
 * Included website and Kiorly subdomain on every plan. Custom domain: not on Free, optional paid add-on on Essential, included on Professional and Enterprise.
 * Multiple domains: add-on (Professional) or enterprise term. Branding removal is contractual and independent of the plan. Marketplace is eligibility plus consent, never a plan benefit.
 * Provider buys and renews the name; Kiorly-managed registration is a future quote and is not modelled as a purchase here.
 */
export const PLANS = ['FREE', 'ESSENTIAL', 'PROFESSIONAL', 'ENTERPRISE'] as const;
export type Plan = (typeof PLANS)[number];

export const MATRIX_VERSION = 'v1-proposed';
/** The matrix is a proposal until the founder approves it: only TEST (and local fixtures) may apply it. */
export const MATRIX_APPROVED_FOR_PRODUCTION = false;
export const HOSTNAMES_PER_DOMAIN = 2; // apex + www
export const MAX_EXTRA_DOMAINS_ADDON = 5;
export const MAX_ENTERPRISE_TERM_DOMAINS = 50;

export interface PlanRow {
  includedWebsite: true;
  kiorlySubdomain: true;
  customDomain: 'NONE' | 'ADDON' | 'INCLUDED';
  /** Domains covered by the base plan (the add-on itself for Essential). */
  baseDomains: number;
  multipleDomains: 'NO' | 'ADDON' | 'TERM';
}
export const PLAN_MATRIX: Readonly<Record<Plan, PlanRow>> = {
  FREE: { includedWebsite: true, kiorlySubdomain: true, customDomain: 'NONE', baseDomains: 0, multipleDomains: 'NO' },
  ESSENTIAL: { includedWebsite: true, kiorlySubdomain: true, customDomain: 'ADDON', baseDomains: 1, multipleDomains: 'NO' },
  PROFESSIONAL: { includedWebsite: true, kiorlySubdomain: true, customDomain: 'INCLUDED', baseDomains: 1, multipleDomains: 'ADDON' },
  ENTERPRISE: { includedWebsite: true, kiorlySubdomain: true, customDomain: 'INCLUDED', baseDomains: 1, multipleDomains: 'TERM' },
};

export interface PlanException {
  /** Existing contracts and negotiated exceptions are kept: they win over the matrix for the fields they set. */
  customDomain?: CustomDomainEntitlement;
  maxCustomHosts?: number;
  reason: string;
  approvedBy: string;
  expiresAt?: string | null;
}
export interface PlanInput {
  plan: Plan;
  addons?: { customDomain?: boolean; extraDomains?: number };
  enterpriseTerm?: { domains: number; contractId: string };
  exception?: PlanException;
  /** Branding removal is independent of the plan: only a contract reference grants it. */
  brandingRemovalContractId?: string | null;
  /** Marketplace eligibility decision (ops) and the provider's consent. Neither is derived from the plan. */
  marketplaceEligible?: boolean;
  marketplaceConsent?: boolean;
}

export type PlanRefusal =
  | 'PLAN_UNKNOWN' | 'ADDON_NOT_AVAILABLE_ON_PLAN' | 'ADDON_REQUIRES_CUSTOM_DOMAIN' | 'EXTRA_DOMAINS_NOT_ALLOWED' | 'EXTRA_DOMAINS_LIMIT'
  | 'TERM_ONLY_ENTERPRISE' | 'TERM_INVALID' | 'EXCEPTION_INCOMPLETE' | 'EXCEPTION_INVALID';

export interface ResolvedPlan {
  matrixVersion: string;
  plan: Plan;
  entitlement: { state: EntitlementState; customDomain: CustomDomainEntitlement; maxCustomHosts: number };
  includedWebsite: true;
  kiorlySubdomain: true;
  brandingRemoval: boolean;
  marketplace: { allowed: boolean; reason: 'OK' | 'NOT_ELIGIBLE' | 'NO_CONSENT' };
  /** Which rule produced each part, for the operator view. */
  sources: string[];
}
export type PlanResult = { ok: true; value: ResolvedPlan } | { ok: false; refusals: PlanRefusal[] };

const isPlan = (p: unknown): p is Plan => typeof p === 'string' && (PLANS as readonly string[]).includes(p);
const wholeNonNeg = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;

/** The one function turning a plan choice into an entitlement. Deterministic; refusals are explicit, nothing is silently clamped. */
export function resolvePlan(input: PlanInput, now: Date = new Date()): PlanResult {
  if (!isPlan(input.plan)) return { ok: false, refusals: ['PLAN_UNKNOWN'] };
  const row = PLAN_MATRIX[input.plan];
  const refusals: PlanRefusal[] = [];
  const sources: string[] = [`matrix:${MATRIX_VERSION}:${input.plan}`];
  const addons = input.addons ?? {};
  const extra = addons.extraDomains ?? 0;

  let customDomain: CustomDomainEntitlement = row.customDomain === 'ADDON' ? 'NONE' : row.customDomain;
  let domains = row.customDomain === 'INCLUDED' ? row.baseDomains : 0;

  if (addons.customDomain) {
    if (row.customDomain !== 'ADDON') refusals.push('ADDON_NOT_AVAILABLE_ON_PLAN');
    else { customDomain = 'ADDON'; domains = row.baseDomains; sources.push('addon:custom-domain'); }
  }
  if (extra !== 0) {
    if (!wholeNonNeg(extra)) refusals.push('EXTRA_DOMAINS_NOT_ALLOWED');
    else if (row.multipleDomains !== 'ADDON') refusals.push('EXTRA_DOMAINS_NOT_ALLOWED');
    else if (domains === 0) refusals.push('ADDON_REQUIRES_CUSTOM_DOMAIN');
    else if (extra > MAX_EXTRA_DOMAINS_ADDON) refusals.push('EXTRA_DOMAINS_LIMIT');
    else { domains += extra; sources.push(`addon:extra-domains:${extra}`); }
  }
  if (input.enterpriseTerm) {
    const t = input.enterpriseTerm;
    if (input.plan !== 'ENTERPRISE') refusals.push('TERM_ONLY_ENTERPRISE');
    else if (!wholeNonNeg(t.domains) || t.domains < 1 || t.domains > MAX_ENTERPRISE_TERM_DOMAINS || !t.contractId?.trim()) refusals.push('TERM_INVALID');
    else { domains = Math.max(domains, t.domains); sources.push(`term:${t.contractId.trim()}`); }
  }

  let maxCustomHosts = domains * HOSTNAMES_PER_DOMAIN;
  const ex = input.exception;
  if (ex) {
    if (!ex.reason?.trim() || !ex.approvedBy?.trim()) refusals.push('EXCEPTION_INCOMPLETE');
    else if ((ex.maxCustomHosts !== undefined && !wholeNonNeg(ex.maxCustomHosts)) || (ex.expiresAt && Number.isNaN(Date.parse(ex.expiresAt)))) refusals.push('EXCEPTION_INVALID');
    else if (!ex.expiresAt || Date.parse(ex.expiresAt) > now.getTime()) {
      if (ex.customDomain) customDomain = ex.customDomain;
      if (ex.maxCustomHosts !== undefined) maxCustomHosts = ex.maxCustomHosts;
      sources.push('exception');
    } else sources.push('exception:expired-ignored');
  }
  if (refusals.length) return { ok: false, refusals };
  if (customDomain === 'NONE') maxCustomHosts = 0;
  else if (maxCustomHosts === 0) maxCustomHosts = HOSTNAMES_PER_DOMAIN * Math.max(1, row.baseDomains);

  const marketplace = !input.marketplaceEligible ? { allowed: false, reason: 'NOT_ELIGIBLE' as const } : !input.marketplaceConsent ? { allowed: false, reason: 'NO_CONSENT' as const } : { allowed: true, reason: 'OK' as const };
  return {
    ok: true,
    value: {
      matrixVersion: MATRIX_VERSION, plan: input.plan, entitlement: { state: 'ACTIVE', customDomain, maxCustomHosts }, includedWebsite: true, kiorlySubdomain: true,
      brandingRemoval: !!input.brandingRemovalContractId?.trim(), marketplace, sources,
    },
  };
}

/** Proposed matrix and prices are seeded in isolated TEST only. */
export function matrixMayBeApplied(env: string): boolean { return env === 'test' || env === 'local' || MATRIX_APPROVED_FOR_PRODUCTION; }
