import { Logger } from '@nestjs/common';
import { PROVIDER_AVAILABILITY_FLAG, type ProviderAvailabilitySnapshot, type ProviderOperatingMode, type ProviderOperationClass } from '@kiorly/contracts';
import { PortError } from '@kiorly/platform/service-ports/service-ports-public';
import { providerAvailability } from '@kiorly/platform/provider-availability/provider-availability-public';
import { buildEvaluationContext, decisionFromEvaluation, type ProviderAvailabilityFacts } from '../provider-availability/provider-market.gate.core';
import { pmaShadowStats, recordPmaShadow } from '../provider-availability/provider-market.shadow';

/** The one Prisma call the provider-owned availability needs (kept structural so the unit test can pass a fake). */
export type AvailabilityPrisma = { provider: { count(args: { where: { market: string; status: string } }): Promise<number> } };

export interface AvailabilityDecisionOptions {
  /** Mode implied by the caller port. Default STANDALONE_BUSINESS_OPERATION; availabilitySummary uses MARKETPLACE_DISCOVERY. */
  mode?: ProviderOperatingMode;
  operationClass?: ProviderOperationClass;
  product?: string;
  providerOrgId?: string;
  branchId?: string;
  capability?: string;
  region?: string;
  facts?: ProviderAvailabilityFacts;
}

/**
 * Optional wiring for the AH-C3 slice 2 body. The exported signature stays `providerAvailabilityHandle(prisma)`; without
 * deps (the slice-1 unit spec and any direct caller) it answers exactly the slice-1 supply decision.
 */
export interface ProviderAvailabilityDeps {
  flags?: { isEnabled(key: string, ctx?: { market?: string }): Promise<boolean> };
  snapshot?: () => Promise<ProviderAvailabilitySnapshot | null>;
  now?: () => Date;
  log?: (message: string) => void;
}

/**
 * AH-C3 slice 1 — provider-owned availability for standalone Business.
 *
 * Slice 2 (D-AR PMA): the body evaluates the provider-owned policy set instead of deriving availability from LIVE supply
 * alone. Supply becomes one input fact (`facts.supply`); the shared pure evaluator owns precedence and fail-closed
 * reasons; the kill switch `provider.market_availability_policy` (=false) restores the slice-1 answer while PMA is
 * still evaluated in parallel for the `pma_shadow_divergence_total` metric (M4). PUBLIC_DECISION output keeps its old
 * shape and adds `source:'provider-policy'`, `policyVersion` and `reasonCodes` (spec 6.1). No Marketplace client exists
 * on this path.
 */
export function providerAvailabilityHandle(prisma: AvailabilityPrisma, deps?: ProviderAvailabilityDeps) {
  const log = new Logger('ProviderAvailability');
  const live = (market: string) => prisma.provider.count({ where: { market, status: 'LIVE' } });
  const legacyDecision = (market: string, n: number) => ({ state: n > 0 ? 'OPEN' : 'PRELAUNCH', bookingOpen: n > 0, market, source: 'provider-owned' as const });
  const logLine = deps?.log ?? ((m: string) => log.warn(m));

  const pma = async (market: string, n: number, o: AvailabilityDecisionOptions = {}) => {
    const country = String(market ?? '').trim().toUpperCase();
    const mode = o.mode ?? 'STANDALONE_BUSINESS_OPERATION';
    const operationClass = o.operationClass ?? 'C4';
    let flagEnabled = true;
    try { if (deps?.flags) flagEnabled = await deps.flags.isEnabled(PROVIDER_AVAILABILITY_FLAG, { market: country }); }
    catch { flagEnabled = true; }
    let snapshot: ProviderAvailabilitySnapshot | null = null;
    try { if (deps?.snapshot) snapshot = await deps.snapshot(); } catch { snapshot = null; }
    const at = (deps?.now ?? (() => new Date()))().toISOString();
    const context = buildEvaluationContext({
      market: country, product: o.product ?? 'CLINIC', mode, operationClass,
      ...(o.region ? { region: o.region } : {}), ...(o.providerOrgId ? { providerOrgId: o.providerOrgId } : {}),
      ...(o.branchId ? { branchId: o.branchId } : {}), ...(o.capability ? { capability: o.capability } : {}), at,
    }, mode);
    const evaluation = providerAvailability.evaluateProviderAvailability(snapshot, context, { supply: n, ...(o.facts ?? {}) });
    recordPmaShadow({
      legacyAllowed: n > 0, pmaAllowed: evaluation.effectiveAvailability === 'AVAILABLE', mode, operationClass, market: country,
      result: evaluation.effectiveAvailability, reasonCodes: evaluation.reasonCodes, flagEnabled,
    }, logLine, pmaShadowStats);
    return { evaluation, flagEnabled, mode, operationClass, country };
  };

  return {
    async publicDecision(market: string, o?: Record<string, unknown>) {
      if (!deps) {
        const n = await live(market);
        return legacyDecision(market, n);
      }
      const n = await live(market);
      const { evaluation, flagEnabled, country } = await pma(market, n, (o ?? {}) as AvailabilityDecisionOptions);
      if (!flagEnabled) return legacyDecision(market, n);
      const d = decisionFromEvaluation(market, evaluation);
      // Contract country is upper-case; keep the caller's market string in the existing `market` field for wire compatibility.
      return d.market === market ? d : { ...d, market };
    },
    async assertBookingOpen(market: string, o?: Record<string, unknown>) {
      if (!deps) {
        if ((await live(market)) === 0) throw new PortError(503, 'MARKET_NOT_OPEN', `no live provider in market ${market}`);
        return;
      }
      const n = await live(market);
      const { evaluation, flagEnabled, mode, operationClass } = await pma(market, n, (o ?? {}) as AvailabilityDecisionOptions);
      if (!flagEnabled) {
        if (n === 0) throw new PortError(503, 'MARKET_NOT_OPEN', `no live provider in market ${market}`);
        return;
      }
      if (evaluation.effectiveAvailability !== 'AVAILABLE') {
        throw new PortError(503, 'MARKET_NOT_OPEN', `market ${market} is not bookable for ${mode}/${operationClass}: ${evaluation.reasonCodes.join(',') || evaluation.effectiveAvailability}`, {
          market, mode, operationClass, reasonCodes: evaluation.reasonCodes, policyVersion: evaluation.sourcePolicyVersion, source: 'provider-policy',
        });
      }
    },
  };
}
