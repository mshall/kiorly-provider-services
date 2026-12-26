import { Injectable, Logger } from '@nestjs/common';
import { PROVIDER_AVAILABILITY_FLAG, type ProviderAvailabilityReasonCode, type ProviderAvailabilityResult, type ProviderAvailabilitySnapshot, type ProviderOperatingMode, type ProviderOperationClass } from '@kiorly/contracts';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { MarketService } from '@kiorly/platform/market/market-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { PortError } from '@kiorly/platform/service-ports/service-ports-public';
import { providerAvailability } from '@kiorly/platform/provider-availability/provider-availability-public';
import { readProviderAvailabilitySnapshot, type AvailabilityPolicyPrisma } from './availability-snapshot.reader';
import {
  ONBOARDING_SUBMIT_CAPABILITY, applyFailClosedPolicy, buildEvaluationContext, deriveChannelMode, hasApplicableModePolicy,
  isMarketplaceMode, type ProviderAvailabilityEvaluation, type ProviderAvailabilityFacts, type ProviderMarketEvaluationInput,
} from './provider-market.gate.core';
import { pmaShadowStats, recordPmaShadow } from './provider-market.shadow';

export interface MarketGateInput extends ProviderMarketEvaluationInput {
  /** Explicit mode is honoured only for non-channel surfaces such as onboarding. Channel-derived calls use deriveChannelMode. */
  mode?: ProviderOperatingMode;
  operationClass?: ProviderOperationClass;
  standaloneMode?: ProviderOperatingMode;
  marketplaceMode?: ProviderOperatingMode;
}

export interface MarketChannelAccessInput extends MarketGateInput {
  channel?: string | null;
  standaloneMode?: ProviderOperatingMode;
  marketplaceMode?: ProviderOperatingMode;
}

export interface OnboardingMarketInput {
  market: string; product: string; providerOrgId?: string; branchId?: string; region?: string; capability?: string;
  facts?: ProviderAvailabilityFacts; at?: string;
}

export interface MarketGateDecision {
  allowed: boolean;
  /** Raw provider-side PMA answer (ELIGIBLE_PENDING counts as eligible; the Marketplace's own gate is applied separately). */
  providerSideEligible: boolean;
  effectiveAvailability: ProviderAvailabilityResult;
  reasonCodes: ProviderAvailabilityReasonCode[];
  policyVersion: number;
  restrictions: ProviderAvailabilityEvaluation['restrictions'];
  retryability: ProviderAvailabilityEvaluation['retryability'];
  source: 'provider-policy';
  enforcement: 'provider-policy' | 'slice-1' | 'marketplace-gate';
  market: string;
  product: string;
  mode: ProviderOperatingMode;
  operationClass: ProviderOperationClass;
  channel: string;
  channelRecognized: boolean;
  standaloneChannel: boolean;
  flagEnabled: boolean;
  snapshotPresent: boolean;
  policyConfiguredForMode: boolean;
  failClosed: boolean;
  safeClassException: boolean;
  staticOnly: boolean;
}

const marketNotOpen = (market: string, d: Pick<MarketGateDecision, 'mode' | 'operationClass' | 'reasonCodes' | 'policyVersion'>): PortError =>
  new PortError(503, 'MARKET_NOT_OPEN', `market ${market} is not available for ${d.mode}/${d.operationClass}: ${d.reasonCodes.join(',') || 'UNKNOWN'}`, {
    market, mode: d.mode, operationClass: d.operationClass, reasonCodes: d.reasonCodes, policyVersion: d.policyVersion, source: 'provider-policy',
  });

/**
 * D-AR PMA (AH-C3 slice 2, U4): provider-side market gate for the five converted MarketService call sites.
 *
 * - Standalone channels (CLINIC_LINK) evaluate PMA only; no Marketplace client is touched, with or without the flag.
 * - Marketplace channels keep the untouched MarketService gate first; PMA only narrows, and only when a policy row is
 *   actually configured for that Marketplace mode. A standalone-only policy set never grants Marketplace access.
 * - `provider.market_availability_policy` is the kill switch: OFF returns the converted call sites to their slice-1
 *   behaviour and still evaluates PMA in shadow to keep `pma_shadow_divergence_total` observable.
 *
 * Every decision path is local: the policy store is the provider's own database and the evaluator is pure/in-process.
 */
@Injectable()
export class ProviderMarketGate {
  private readonly log = new Logger('ProviderMarketGate');
  /** Overridable in unit tests; production reads the provider-owned policy store. */
  snapshotReader: (prisma: AvailabilityPolicyPrisma) => Promise<ProviderAvailabilitySnapshot | null> = readProviderAvailabilitySnapshot;

  constructor(private readonly prisma: PrismaService, private readonly flags: FlagsService, private readonly markets: MarketService) {}

  private async flagEnabled(market: string): Promise<boolean> {
    try { return await this.flags.isEnabled(PROVIDER_AVAILABILITY_FLAG, { market }); }
    catch { return true; } // unreadable kill switch = fail closed into PMA, never silently back to a permissive legacy path
  }

  private async snapshot(): Promise<ProviderAvailabilitySnapshot | null> {
    try { return await this.snapshotReader(this.prisma as unknown as AvailabilityPolicyPrisma); }
    catch { return null; }
  }

  private async supply(market: string): Promise<number> {
    try { return await this.prisma.provider.count({ where: { market, status: 'LIVE' } }); }
    catch { return 0; }
  }

  /** Pure PMA evaluation for a context (no flag/enforcement side effects). Always available for tests and explainers. */
  async evaluate(input: MarketGateInput): Promise<MarketGateDecision> {
    const operationClass = input.operationClass ?? 'C4';
    const derived = input.channel !== undefined ? deriveChannelMode(input.channel, { operationClass, standaloneMode: input.standaloneMode, marketplaceMode: input.marketplaceMode }) : null;
    const mode = input.mode ?? derived?.mode ?? 'STANDALONE_BUSINESS_OPERATION';
    const country = String(input.market ?? '').trim().toUpperCase();
    const context = buildEvaluationContext({ ...input, market: country, mode, operationClass });
    const snapshot = await this.snapshot();
    const supply = await this.supply(country);
    const facts: ProviderAvailabilityFacts = { supply, ...(input.facts ?? {}) };
    const evaluation = providerAvailability.evaluateProviderAvailability(snapshot, context, facts);
    const failClosed = applyFailClosedPolicy(evaluation, operationClass);
    const flagEnabled = await this.flagEnabled(country);
    const channel = derived?.channel ?? 'UNKNOWN';
    return {
      allowed: failClosed.allowed,
      providerSideEligible: failClosed.allowed,
      effectiveAvailability: evaluation.effectiveAvailability,
      reasonCodes: evaluation.reasonCodes,
      policyVersion: evaluation.sourcePolicyVersion,
      restrictions: evaluation.restrictions,
      retryability: evaluation.retryability,
      source: 'provider-policy',
      enforcement: 'provider-policy',
      market: country, product: context.product, mode, operationClass,
      channel, channelRecognized: derived?.recognized ?? false, standaloneChannel: derived?.standalone ?? false,
      flagEnabled, snapshotPresent: snapshot !== null,
      policyConfiguredForMode: hasApplicableModePolicy(snapshot, context),
      failClosed: failClosed.failClosed, safeClassException: failClosed.safeClassException, staticOnly: failClosed.staticOnly,
    };
  }

  /**
   * Channel-aware call-site gate for booking / catalog detail / waitlist. Throws PortError 503 MARKET_NOT_OPEN on denial.
   * Unknown or missing channel = Marketplace mode.
   */
  async assertChannelAccess(input: MarketChannelAccessInput): Promise<MarketGateDecision> {
    const operationClass = input.operationClass ?? 'C4';
    const derived = deriveChannelMode(input.channel, { operationClass, standaloneMode: input.standaloneMode, marketplaceMode: input.marketplaceMode });
    const country = String(input.market ?? '').trim().toUpperCase();
    // Unknown/non-standalone channels can never select a standalone mode through input.mode.
    const mode = derived.standalone ? (input.mode ?? derived.mode) : derived.mode;
    const decision = await this.evaluate({ ...input, market: country, channel: derived.channel, mode, operationClass });
    const flag = decision.flagEnabled;

    let legacyAllowed = true;
    let legacyError: unknown;
    if (!derived.standalone) {
      try { await this.markets.assertLive(country); }
      catch (e) { legacyAllowed = false; legacyError = e; }
    }
    recordPmaShadow({
      legacyAllowed, pmaAllowed: decision.allowed, mode, operationClass, market: country,
      result: decision.effectiveAvailability, reasonCodes: decision.reasonCodes, flagEnabled: flag,
    }, (m) => this.log.warn(m), pmaShadowStats);

    if (derived.standalone) {
      if (!flag) return { ...decision, allowed: true, providerSideEligible: decision.allowed, enforcement: 'slice-1' };
      if (!decision.allowed) throw marketNotOpen(country, decision);
      return { ...decision, enforcement: 'provider-policy' };
    }

    // Marketplace channel: the Marketplace gate is unchanged and always wins first. PMA only narrows when configured.
    if (!legacyAllowed) throw legacyError;
    if (flag && decision.policyConfiguredForMode && !decision.allowed) throw marketNotOpen(country, decision);
    return {
      ...decision,
      allowed: true,
      providerSideEligible: decision.allowed,
      enforcement: flag && decision.policyConfiguredForMode ? 'provider-policy' : 'marketplace-gate',
    };
  }

  /** Booking create/confirm channel gate (C4). */
  assertBookingChannel(input: MarketChannelAccessInput): Promise<MarketGateDecision> {
    return this.assertChannelAccess({ ...input, operationClass: 'C4' });
  }

  /**
   * Onboarding `market_pack` (C3, PROVIDER_ONBOARDING): PMA country enablement when the flag is ON; the legacy
   * MarketService.isLive answer when OFF, with PMA evaluated in parallel for the shadow metric. Never throws on a
   * policy denial: the caller maps `allowed` to the check item.
   */
  async onboardingMarket(input: OnboardingMarketInput): Promise<MarketGateDecision> {
    const country = String(input.market ?? '').trim().toUpperCase();
    const base: MarketGateInput = {
      ...input, market: country, mode: 'PROVIDER_ONBOARDING', operationClass: 'C3',
      capability: input.capability ?? ONBOARDING_SUBMIT_CAPABILITY,
    };
    const decision = await this.evaluate(base);
    const flag = decision.flagEnabled;
    if (flag) {
      // No Marketplace call on the cut-over path (no synchronous Marketplace request decides onboarding availability).
      recordPmaShadow({
        legacyAllowed: decision.allowed, pmaAllowed: decision.allowed, mode: 'PROVIDER_ONBOARDING', operationClass: 'C3',
        market: country, result: decision.effectiveAvailability, reasonCodes: decision.reasonCodes, flagEnabled: flag,
      }, (m) => this.log.warn(m), pmaShadowStats);
      return { ...decision, enforcement: 'provider-policy' };
    }
    const legacyAllowed = await this.markets.isLive(country);
    recordPmaShadow({
      legacyAllowed, pmaAllowed: decision.allowed, mode: 'PROVIDER_ONBOARDING', operationClass: 'C3',
      market: country, result: decision.effectiveAvailability, reasonCodes: decision.reasonCodes, flagEnabled: flag,
    }, (m) => this.log.warn(m), pmaShadowStats);
    return { ...decision, allowed: legacyAllowed, providerSideEligible: decision.allowed, enforcement: 'slice-1' };
  }
}

/** Re-exported for tests/explainers that inspect whether a mode is Marketplace-owned (never AVAILABLE). */
export { isMarketplaceMode };
