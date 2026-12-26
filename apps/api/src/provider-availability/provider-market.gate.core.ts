import type {
  ProviderAvailabilityProduct, ProviderAvailabilityReasonCode, ProviderAvailabilityResult, ProviderAvailabilitySnapshot,
  ProviderOperatingMode, ProviderOperationClass,
} from '@kiorly/contracts';
import { providerAvailability } from '@kiorly/platform/provider-availability/provider-availability-public';

/**
 * D-AR PMA (AH-C3 slice 2, U4): pure provider-market decision helpers. No I/O, no Marketplace client, no Nest import:
 * the evaluator is the shared pure package from @kiorly/platform and this file only derives contexts, maps the result
 * contract and applies the caller-side fail-closed table (8.2) that the evaluator itself cannot know about.
 */
export type ProviderAvailabilityEvaluation = ReturnType<typeof providerAvailability.evaluateProviderAvailability>;
export type ProviderAvailabilityFacts = NonNullable<Parameters<typeof providerAvailability.evaluateProviderAvailability>[2]>;

export const PMA_MARKETPLACE_MODES: readonly ProviderOperatingMode[] = ['MARKETPLACE_DISCOVERY', 'MARKETPLACE_BOOKING', 'COMMERCIALLY_LAUNCHED_MARKETPLACE'];
export const isMarketplaceMode = (mode: string): boolean => PMA_MARKETPLACE_MODES.includes(mode as ProviderOperatingMode);

/** Operation classes that stay available when the projection/policy is unknown (spec 8.2). C1 is the static-content fallback. */
export const PMA_SAFE_CLASSES_ON_UNKNOWN: readonly ProviderOperationClass[] = ['C0', 'C2', 'C5', 'C10'];
export const PMA_C1_STATIC_FALLBACK_CLASS: ProviderOperationClass = 'C1';

export const BOOKING_INTERNAL_CAPABILITY = 'booking.internal';
export const ONBOARDING_SUBMIT_CAPABILITY = 'onboarding.submit';

/** Restrictive dimensions win at any level (4.3 step 3). Used only to pick the public state CLOSED vs PRELAUNCH. */
const RESTRICTIVE_REASONS: ReadonlySet<ProviderAvailabilityReasonCode> = new Set([
  'OPERATIONAL_SUSPENSION', 'MAINTENANCE_MODE', 'EMERGENCY_DISABLED', 'COMPLIANCE_NOT_ELIGIBLE', 'LICENSE_NOT_VERIFIED',
]);
const PRELAUNCH_REASONS: ReadonlySet<ProviderAvailabilityReasonCode> = new Set(['COUNTRY_NOT_ENABLED', 'SUPPLY_BELOW_THRESHOLD']);

export interface ChannelDerivation {
  /** Normalised channel token; UNKNOWN when the caller did not state a recognised channel. */
  channel: string;
  recognized: boolean;
  standalone: boolean;
  mode: ProviderOperatingMode;
  operationClass: ProviderOperationClass;
}

/**
 * Channel derivation (spec 6.3): CLINIC_LINK is the direct/provider-owned channel; MARKETPLACE and WHATSAPP are
 * Marketplace-originated. Anything missing or unknown is treated as Marketplace mode (the more restrictive default).
 * A caller that wants PUBLIC_PROVIDER_WEBSITE for a provider-site surface passes `standaloneMode`; it is only honoured
 * for a recognised standalone channel.
 */
export function deriveChannelMode(
  channel: string | null | undefined,
  opts: { operationClass?: ProviderOperationClass; standaloneMode?: ProviderOperatingMode; marketplaceMode?: ProviderOperatingMode } = {},
): ChannelDerivation {
  const operationClass = opts.operationClass ?? 'C4';
  const raw = typeof channel === 'string' ? channel.trim().toUpperCase() : '';
  if (raw === 'CLINIC_LINK') {
    return { channel: raw, recognized: true, standalone: true, mode: opts.standaloneMode ?? 'STANDALONE_BUSINESS_OPERATION', operationClass };
  }
  return {
    channel: raw || 'UNKNOWN',
    recognized: raw === 'MARKETPLACE' || raw === 'WHATSAPP',
    standalone: false,
    mode: opts.marketplaceMode ?? 'MARKETPLACE_BOOKING',
    operationClass,
  };
}

/** Product axis for a provider listing. Provider.edition is CLINIC | NURSE (null = legacy clinic listing). */
export function productForProvider(p: { edition?: string | null; profession?: string | null }): ProviderAvailabilityProduct {
  const edition = (p.edition ?? '').toUpperCase();
  if (edition === 'NURSE') return 'NURSE';
  if ((p.profession ?? '').toUpperCase() === 'DENTIST') return 'DENTAL';
  return 'CLINIC';
}

/** Product axis for a partner-onboarding connection kind. */
export function productForConnKind(kind: string): ProviderAvailabilityProduct {
  const k = (kind ?? '').toUpperCase();
  return (['CLINIC', 'NURSE', 'PHARMACY', 'LAB', 'DENTAL', 'RADIOLOGY'] as const).includes(k as never) ? (k as ProviderAvailabilityProduct) : 'CLINIC';
}

export interface ProviderMarketEvaluationContext {
  country: string; region?: string; product: string; providerOrgId?: string; branchId?: string; capability?: string;
  mode: ProviderOperatingMode; operationClass: ProviderOperationClass; at: string;
}

export interface ProviderMarketEvaluationInput {
  market: string; product: string; mode?: ProviderOperatingMode; operationClass?: ProviderOperationClass;
  channel?: string | null; providerOrgId?: string; branchId?: string; capability?: string; region?: string;
  facts?: ProviderAvailabilityFacts; at?: string;
}

/** Deterministic context builder: the same inputs always give the same evaluator context. */
export function buildEvaluationContext(input: ProviderMarketEvaluationInput, fallbackMode: ProviderOperatingMode = 'STANDALONE_BUSINESS_OPERATION'): ProviderMarketEvaluationContext {
  const mode = input.mode ?? fallbackMode;
  const country = String(input.market ?? '').trim().toUpperCase();
  return {
    country, product: input.product || 'CLINIC',
    ...(input.region ? { region: input.region } : {}),
    ...(input.providerOrgId ? { providerOrgId: input.providerOrgId } : {}),
    ...(input.branchId ? { branchId: input.branchId } : {}),
    ...(input.capability ? { capability: input.capability } : {}),
    mode, operationClass: input.operationClass ?? 'C4',
    at: input.at ?? new Date().toISOString(),
  };
}

/** The policy schema says absent operationClasses = all classes; the evaluator expects undefined, not []. */
const policyOperationClasses = (p: ProviderAvailabilitySnapshot['policies'][number]): ProviderOperationClass[] | undefined =>
  p.operationClasses && p.operationClasses.length ? p.operationClasses : undefined;

const inEffectiveWindow = (p: ProviderAvailabilitySnapshot['policies'][number], atMs: number): boolean => {
  const from = Date.parse(p.effectiveFrom);
  const to = p.effectiveTo ? Date.parse(p.effectiveTo) : Number.POSITIVE_INFINITY;
  return Number.isFinite(from) && from <= atMs && atMs < to;
};

/**
 * True when at least one ACTIVE row is selected for this exact mode/class/context. Used only for the Marketplace-channel
 * narrowing rule: PMA adds provider-side eligibility to an already Marketplace-gated operation only when provider-side
 * policy actually addresses that mode; a standalone-only policy set never grants or silently blocks Marketplace flows.
 */
export function hasApplicableModePolicy(snapshot: ProviderAvailabilitySnapshot | null | undefined, c: ProviderMarketEvaluationContext): boolean {
  if (!snapshot || !Array.isArray(snapshot.policies)) return false;
  const at = Date.parse(c.at);
  if (!Number.isFinite(at)) return false;
  return snapshot.policies.some((p) => {
    if (p.status !== 'ACTIVE' || !inEffectiveWindow(p, at)) return false;
    if (!p.modes.includes(c.mode)) return false;
    const classes = policyOperationClasses(p);
    if (classes && !classes.includes(c.operationClass)) return false;
    const s = p.scope ?? {};
    return (!s.country || s.country === c.country) && (!s.region || s.region === c.region) && (!s.product || s.product === c.product)
      && (!s.providerOrgId || s.providerOrgId === c.providerOrgId) && (!s.branchId || s.branchId === c.branchId) && (!s.capability || s.capability === c.capability);
  });
}

export interface FailClosedOutcome { allowed: boolean; failClosed: boolean; safeClassException: boolean; staticOnly: boolean; }

/**
 * Caller-side handling of UNKNOWN_FAIL_CLOSED (spec 8.2, U2 FYI): the shared evaluator returns UNKNOWN_FAIL_CLOSED for
 * every class when the snapshot is absent/invalid; safe classes stay available, C1 serves static content only, every
 * restricted class denies. AVAILABLE_RESTRICTED and ELIGIBLE_PENDING are non-denials (pending the Marketplace's gate).
 */
export function applyFailClosedPolicy(e: Pick<ProviderAvailabilityEvaluation, 'effectiveAvailability'>, operationClass: ProviderOperationClass): FailClosedOutcome {
  if (e.effectiveAvailability === 'AVAILABLE' || e.effectiveAvailability === 'AVAILABLE_RESTRICTED' || e.effectiveAvailability === 'ELIGIBLE_PENDING_MARKETPLACE_AUTHORIZATION') {
    return { allowed: true, failClosed: false, safeClassException: false, staticOnly: false };
  }
  if (e.effectiveAvailability === 'UNKNOWN_FAIL_CLOSED') {
    if (PMA_SAFE_CLASSES_ON_UNKNOWN.includes(operationClass)) return { allowed: true, failClosed: true, safeClassException: true, staticOnly: false };
    if (operationClass === PMA_C1_STATIC_FALLBACK_CLASS) return { allowed: true, failClosed: true, safeClassException: true, staticOnly: true };
    return { allowed: false, failClosed: true, safeClassException: false, staticOnly: false };
  }
  return { allowed: false, failClosed: false, safeClassException: false, staticOnly: false };
}

export interface ProviderAvailabilityDecisionShape {
  state: 'OPEN' | 'PRELAUNCH' | 'CLOSED';
  bookingOpen: boolean;
  market: string;
  source: 'provider-policy';
  policyVersion: number;
  reasonCodes: ProviderAvailabilityReasonCode[];
  effectiveAvailability: ProviderAvailabilityResult;
  restrictions: { kind: string; params?: Record<string, unknown> }[];
  retryability: ProviderAvailabilityEvaluation['retryability'];
}

/**
 * Handle conversion (spec 6.1): OPEN for AVAILABLE; PRELAUNCH for a non-restrictive enablement gap
 * (COUNTRY_NOT_ENABLED / SUPPLY_BELOW_THRESHOLD); CLOSED otherwise (including pending Marketplace authorization,
 * unknown fail-closed and every restrictive row).
 */
export function decisionFromEvaluation(market: string, e: ProviderAvailabilityEvaluation): ProviderAvailabilityDecisionShape {
  const open = e.effectiveAvailability === 'AVAILABLE';
  const restrictive = e.reasonCodes.some((r) => RESTRICTIVE_REASONS.has(r));
  const prelaunch = !restrictive && e.reasonCodes.some((r) => PRELAUNCH_REASONS.has(r));
  const state: 'OPEN' | 'PRELAUNCH' | 'CLOSED' = open ? 'OPEN' : prelaunch ? 'PRELAUNCH' : 'CLOSED';
  return {
    state,
    bookingOpen: open,
    market,
    source: 'provider-policy',
    policyVersion: e.sourcePolicyVersion,
    reasonCodes: e.reasonCodes,
    effectiveAvailability: e.effectiveAvailability,
    restrictions: e.restrictions,
    retryability: e.retryability,
  };
}
