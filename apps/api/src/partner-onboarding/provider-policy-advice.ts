/**
 * E09 composition (ADR-109, OB-06): the platform's partner kinds mapped onto the shared engine helper `providerOnboarding.adviceFor` (engines 0.14.0), which
 * replaced the six copied adapters. Advice only: never approves credentials, never flips LIVE, never treats FIXTURE or SIMULATED as production.
 *
 * Trust (verification report 4 Dec 2026, OB-13): `readiness` is what the PARTNER said and only describes the organisation (type, operating mode, verticals);
 * everything about how a provider was verified comes from `verification`, the Kiorly-held record. A market with no policy pack yields CLOSED advice
 * (every gate shut, manual review) so existing connections still display; new provider applications refuse such a market (OB-09).
 */
import { providerOnboarding } from '@kiorly/engines';
import type { ConnKind } from './steps';

export type KiorlyVerification = providerOnboarding.KiorlyVerification;
export type ProviderPolicyAdvice = providerOnboarding.ProviderPolicyAdvice & { marketSupported: boolean };

const VERTICAL: Record<ConnKind, providerOnboarding.VerticalKind> = { CLINIC: 'CLINIC', NURSE: 'NURSE', PHARMACY: 'PHARMACY', LAB: 'LAB', RADIOLOGY: 'RADIOLOGY', DENTAL: 'DENTAL' };
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Organisation type the applicant declared; a multi-vertical declaration or Mode D without a type maps as before. Untrusted: the engine validates it. */
function declaredOrgType(readiness: Record<string, unknown> | null | undefined): string | null {
  const raw = str(readiness?.organizationType);
  if (raw) return raw;
  if (Array.isArray(readiness?.verticals) && (readiness!.verticals as unknown[]).length > 1) return 'MULTI_VERTICAL';
  if (readiness?.mode === 'D') return 'ENTERPRISE_GROUP';
  return null;
}

const isUnknownMarket = (e: unknown) => (e as { code?: string })?.code === 'UNKNOWN_MARKET';

/** The onboarding engine still spells the marketplace mode with the legacy name (needs an @kiorly/engines release): readiness may carry either spelling. */
const engineMode = (m: string | null): string | null => (m ? m : m);
function closedAdvice(verticals: providerOnboarding.VerticalKind[], market: string, organizationType: string | null, operatingMode: string | null): ProviderPolicyAdvice {
  const shut = { softwareSubscription: false, marketplaceParticipation: false, paymentAcceptance: false, payoutEligibility: false, regulatedClinical: false };
  const why: Array<{ code: providerOnboarding.GateReason }> = [{ code: 'UNKNOWN_MARKET' }];
  return {
    policyVersion: 'none', countryCode: market, vertical: verticals[0]!, verticals,
    operatingMode: (operatingMode ?? 'KIORLY_MARKETPLACE') as providerOnboarding.OperatingMode, organizationType: (organizationType ?? 'SINGLE_BRANCH') as providerOnboarding.OrganizationType,
    documents: [], credentials: [], risk: { tier: 'BLOCK', reasons: ['UNKNOWN_MARKET'], forceManualReview: true },
    activationGates: shut, gateReasons: { softwareSubscription: why, marketplaceParticipation: why, paymentAcceptance: why, payoutEligibility: why, regulatedClinical: why },
    unmetMandatory: [], straightThroughEligible: false, regulatoryReview: 'NEEDS_COUNSEL_REVIEW', provenance: [],
    productionVerificationRequired: true, decisionRequired: true, governmentRegistryIntegration: 'AWAITING_HUMAN_CONFIRMATION', marketSupported: false,
  };
}

/** Policy, risk and activation advice for one partner connection (ops and partner status views). */
export function adviceForConnection(input: {
  kind: ConnKind;
  market?: string | null;
  /** Partner-supplied: describes the organisation only. Any verification or activation field in it is ignored. */
  readiness?: Record<string, unknown> | null;
  /** Kiorly-held verification record (never partner input). */
  verification?: KiorlyVerification | null;
}): ProviderPolicyAdvice {
  const verticals = [VERTICAL[input.kind]];
  const market = (input.market ?? 'EG').toUpperCase().slice(0, 2) || 'EG';
  const organizationType = declaredOrgType(input.readiness);
  const operatingMode = engineMode(str(input.readiness?.operatingMode));
  try {
    return { ...providerOnboarding.adviceFor({ verticals, market, organizationType, operatingMode, defaultOperatingMode: 'KIORLY_MARKETPLACE' as providerOnboarding.OperatingMode, verification: input.verification ?? null }), marketSupported: true };
  } catch (e) {
    if (isUnknownMarket(e)) return closedAdvice(verticals, market, organizationType, operatingMode);
    throw e;
  }
}

/** Mode D: enterprise or multi-vertical advice across several kinds; still never production-approves. */
export function enterprisePolicyAdvice(input: { verticals: ConnKind[]; organizationType?: string; operatingMode?: string; market?: string }): ProviderPolicyAdvice & {
  kinds: ConnKind[]; mode: 'D'; providerPassportShare: ReturnType<typeof providerOnboarding.providerPassportShareEligibility>;
} {
  const kinds = (input.verticals?.length ? input.verticals : ['CLINIC']) as ConnKind[];
  const verticals = [...new Set(kinds.map((k) => VERTICAL[k]))];
  const organizationType = input.organizationType ?? (verticals.length > 1 ? 'MULTI_VERTICAL' : 'ENTERPRISE_GROUP');
  const market = (input.market ?? 'EG').toUpperCase();
  let advice: ProviderPolicyAdvice;
  try { advice = { ...providerOnboarding.adviceFor({ verticals, market, organizationType, operatingMode: engineMode(input.operatingMode ?? 'COMBINED') ?? 'COMBINED', defaultOperatingMode: 'COMBINED' }), marketSupported: true }; }
  catch (e) { if (!isUnknownMarket(e)) throw e; advice = closedAdvice(verticals, market, organizationType, input.operatingMode ?? 'COMBINED'); }
  return { ...advice, kinds, mode: 'D', providerPassportShare: providerOnboarding.providerPassportShareEligibility() };
}
