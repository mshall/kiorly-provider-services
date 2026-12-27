import net from 'node:net';
import type { ProviderAvailabilityFacts } from './provider-market.gate.core';
import type { ProviderAvailabilitySnapshot } from '@kiorly/contracts';
import { providerAvailability } from '@kiorly/platform/provider-availability/provider-availability-public';
import { ProviderMarketGate } from './provider-market.gate';
import {
  applyFailClosedPolicy, decisionFromEvaluation, deriveChannelMode, hasApplicableModePolicy, productForConnKind, productForProvider,
} from './provider-market.gate.core';
import { pmaShadowStats, PMA_SHADOW_DIVERGENCE_METRIC, resetPmaShadowStats } from './provider-market.shadow';
import { readProviderAvailabilitySnapshot, type AvailabilityPolicyPrisma, type AvailabilityPolicyRow } from './availability-snapshot.reader';
import { defaultPmaPolicies, pmaPolicy, pmaSnapshot } from '../../test/pma-fixtures';
import { providerAvailabilityHandle, type AvailabilityPrisma } from '../marketplace-bridge/provider-availability';

/**
 * D-AR PMA (AH-C3 slice 2, U4) unit acceptance: T1, T1b, T2, T6 runtime socket trap and the M4 shadow metric,
 * plus the handle conversion (6.1) and the caller-side fail-closed exceptions (8.2). Pure synthetic fixtures; no DB.
 */

const MODES = ['INTERNAL_TESTING', 'PROVIDER_ONBOARDING', 'STANDALONE_BUSINESS_OPERATION'] as const;
const baseEnable = (extra: ReturnType<typeof pmaPolicy>[] = []) => [
  pmaPolicy({ policyId: 'c-eg', level: 'COUNTRY', dimension: 'COUNTRY_ENABLEMENT', effect: 'ENABLE', reasonCode: 'COUNTRY_NOT_ENABLED', scope: { country: 'EG' }, modes: MODES }),
  pmaPolicy({ policyId: 'p-eg-clinic', level: 'PRODUCT', dimension: 'PRODUCT_AVAILABILITY', effect: 'ENABLE', reasonCode: 'PRODUCT_NOT_AVAILABLE', scope: { country: 'EG', product: 'CLINIC' }, modes: MODES }),
  ...extra,
];

type Harness = { gate: ProviderMarketGate; flags: { on: boolean; isEnabled: (...a: any[]) => Promise<boolean> }; markets: { assertLive: jest.Mock; isLive: jest.Mock }; setSupply: (n: number) => void; setSnapshot: (s: ProviderAvailabilitySnapshot | null) => void };

function harness(opts: { supply?: number; snapshot?: ProviderAvailabilitySnapshot | null; flag?: boolean } = {}): Harness {
  let supply = opts.supply ?? 1;
  let snapshot = opts.snapshot === undefined ? pmaSnapshot(baseEnable()) : opts.snapshot;
  const flags = { on: opts.flag ?? true, isEnabled: async () => flags.on };
  const markets = { assertLive: jest.fn(async () => undefined), isLive: jest.fn(async () => true) };
  const prisma = { provider: { count: async () => supply } };
  const gate = new ProviderMarketGate(prisma as never, flags as never, markets as never);
  gate.snapshotReader = async () => snapshot;
  return { gate, flags, markets, setSupply: (n) => { supply = n; }, setSnapshot: (s) => { snapshot = s; } };
}

beforeEach(() => resetPmaShadowStats());

// ───────────────────────── T1: standalone / Marketplace absent ─────────────────────────

describe('T1 standalone operates without the Marketplace', () => {
  it('channel derivation: CLINIC_LINK is standalone; MARKETPLACE/WHATSAPP/missing/unknown stay Marketplace mode', () => {
    expect(deriveChannelMode('CLINIC_LINK')).toMatchObject({ standalone: true, mode: 'STANDALONE_BUSINESS_OPERATION', operationClass: 'C4' });
    for (const ch of ['MARKETPLACE', 'WHATSAPP', undefined, null, '', 'SOMETHING_NEW', 'clinic_link_typo']) {
      expect(deriveChannelMode(ch)).toMatchObject({ standalone: false, mode: 'MARKETPLACE_BOOKING' });
    }
    expect(deriveChannelMode('CLINIC_LINK', { standaloneMode: 'PUBLIC_PROVIDER_WEBSITE', operationClass: 'C1' })).toMatchObject({ mode: 'PUBLIC_PROVIDER_WEBSITE', operationClass: 'C1' });
    expect(deriveChannelMode('WHATSAPP', { standaloneMode: 'PUBLIC_PROVIDER_WEBSITE' })).toMatchObject({ standalone: false, mode: 'MARKETPLACE_BOOKING' });
  });

  it('a CLINIC_LINK booking is decided by PMA AVAILABLE and never calls MarketService', async () => {
    const h = harness({ supply: 1 });
    const d = await h.gate.assertBookingChannel({ market: 'EG', product: 'CLINIC', channel: 'CLINIC_LINK', providerOrgId: 'org_1', branchId: 'cl_1', capability: 'booking.internal' });
    expect(d).toMatchObject({ allowed: true, effectiveAvailability: 'AVAILABLE', enforcement: 'provider-policy', mode: 'STANDALONE_BUSINESS_OPERATION', operationClass: 'C4', source: 'provider-policy', flagEnabled: true });
    expect(h.markets.assertLive).not.toHaveBeenCalled();
    expect(h.markets.isLive).not.toHaveBeenCalled();
  });

  it('a missing policy set fails closed for restricted C4 booking (UNKNOWN_FAIL_CLOSED, 503) with no Marketplace fallback', async () => {
    const h = harness({ snapshot: null });
    await expect(h.gate.assertBookingChannel({ market: 'EG', product: 'CLINIC', channel: 'CLINIC_LINK' })).rejects.toMatchObject({ status: 503, code: 'MARKET_NOT_OPEN', extra: { reasonCodes: ['POLICY_UNKNOWN_FAIL_CLOSED'] } });
    expect(h.markets.assertLive).not.toHaveBeenCalled();
  });

  it('onboarding market_pack reads PMA country enablement for PROVIDER_ONBOARDING/C3 and never calls MarketService when the flag is ON', async () => {
    const h = harness({ snapshot: pmaSnapshot(baseEnable()) });
    const d = await h.gate.onboardingMarket({ market: 'EG', product: 'CLINIC', providerOrgId: 'org_1', capability: 'onboarding.submit' });
    expect(d).toMatchObject({ allowed: true, effectiveAvailability: 'AVAILABLE', enforcement: 'provider-policy', mode: 'PROVIDER_ONBOARDING', operationClass: 'C3' });
    expect(h.markets.isLive).not.toHaveBeenCalled();
    expect(h.markets.assertLive).not.toHaveBeenCalled();
  });

  it('product mapping uses the provider edition/profession and the partner connection kind', () => {
    expect(productForProvider({ edition: null, profession: null })).toBe('CLINIC');
    expect(productForProvider({ edition: 'NURSE' })).toBe('NURSE');
    expect(productForProvider({ profession: 'DENTIST' })).toBe('DENTAL');
    expect(productForConnKind('PHARMACY')).toBe('PHARMACY');
    expect(productForConnKind('NOPE')).toBe('CLINIC');
  });
});

// ───────────────────────── T1b: standalone never activates Marketplace ─────────────────────────

describe('T1b standalone ENABLE rows never grant a Marketplace mode', () => {
  const standaloneOnly = [
    pmaPolicy({ policyId: 'standalone-country', level: 'COUNTRY', dimension: 'COUNTRY_ENABLEMENT', effect: 'ENABLE', reasonCode: 'COUNTRY_NOT_ENABLED', scope: { country: 'EG' }, modes: ['STANDALONE_BUSINESS_OPERATION'] }),
    pmaPolicy({ policyId: 'standalone-product', level: 'PRODUCT', dimension: 'PRODUCT_AVAILABILITY', effect: 'ENABLE', reasonCode: 'PRODUCT_NOT_AVAILABLE', scope: { country: 'EG', product: 'CLINIC' }, modes: ['STANDALONE_BUSINESS_OPERATION'] }),
  ];

  it('every MARKETPLACE_* evaluation with a standalone-only policy set is UNAVAILABLE or ELIGIBLE_PENDING, never AVAILABLE', async () => {
    const h = harness({ snapshot: pmaSnapshot(standaloneOnly), supply: 5 });
    for (const mode of ['MARKETPLACE_DISCOVERY', 'MARKETPLACE_BOOKING', 'COMMERCIALLY_LAUNCHED_MARKETPLACE'] as const) {
      const d = await h.gate.evaluate({ market: 'EG', product: 'CLINIC', mode, operationClass: mode === 'MARKETPLACE_DISCOVERY' ? 'C9' : 'C4', channel: 'MARKETPLACE' });
      expect(d.effectiveAvailability).not.toBe('AVAILABLE');
      expect(['ELIGIBLE_PENDING_MARKETPLACE_AUTHORIZATION', 'UNAVAILABLE']).toContain(d.effectiveAvailability);
      expect(d.reasonCodes).toContain('COUNTRY_NOT_ENABLED');
      expect(d.policyConfiguredForMode).toBe(false);
    }
  });

  it('with Marketplace-mode ENABLE rows the evaluator still answers ELIGIBLE_PENDING_MARKETPLACE_AUTHORIZATION, never AVAILABLE', async () => {
    const rows = ['MARKETPLACE_DISCOVERY', 'MARKETPLACE_BOOKING', 'COMMERCIALLY_LAUNCHED_MARKETPLACE'].flatMap((mode) => [
      pmaPolicy({ policyId: `c-${mode}`, level: 'COUNTRY', dimension: 'COUNTRY_ENABLEMENT', effect: 'ENABLE', reasonCode: 'COUNTRY_NOT_ENABLED', scope: { country: 'EG' }, modes: [mode as never] }),
      pmaPolicy({ policyId: `p-${mode}`, level: 'PRODUCT', dimension: 'PRODUCT_AVAILABILITY', effect: 'ENABLE', reasonCode: 'PRODUCT_NOT_AVAILABLE', scope: { country: 'EG', product: 'CLINIC' }, modes: [mode as never] }),
    ]);
    const h = harness({ snapshot: pmaSnapshot(rows) });
    for (const mode of ['MARKETPLACE_DISCOVERY', 'MARKETPLACE_BOOKING', 'COMMERCIALLY_LAUNCHED_MARKETPLACE'] as const) {
      const d = await h.gate.evaluate({ market: 'EG', product: 'CLINIC', mode, operationClass: 'C4' });
      expect(d.effectiveAvailability).toBe('ELIGIBLE_PENDING_MARKETPLACE_AUTHORIZATION');
      expect(d.allowed).toBe(true);
    }
  });

  it('Marketplace channel keeps MarketService.assertLive as its gate: an unreachable marketplace still refuses', async () => {
    const h = harness({ snapshot: pmaSnapshot(standaloneOnly), supply: 5 });
    const unavailable = Object.assign(new Error('PORT_NETWORK'), { status: 503, code: 'PORT_NETWORK' });
    h.markets.assertLive.mockRejectedValue(unavailable);
    await expect(h.gate.assertBookingChannel({ market: 'EG', product: 'CLINIC', channel: 'MARKETPLACE' })).rejects.toBe(unavailable);
    await expect(h.gate.assertBookingChannel({ market: 'EG', product: 'CLINIC', channel: undefined })).rejects.toMatchObject({ status: 503 });
  });

  it('the provider-owned handle in Marketplace mode answers not-bookable (503) from a standalone-only policy set', async () => {
    const snap = pmaSnapshot(standaloneOnly);
    const h = providerAvailabilityHandle({ provider: { count: async () => 5 } }, { flags: { isEnabled: async () => true }, snapshot: async () => snap });
    await expect(h.assertBookingOpen('EG', { mode: 'MARKETPLACE_BOOKING', operationClass: 'C4' })).rejects.toMatchObject({ status: 503, code: 'MARKET_NOT_OPEN' });
    const d = await h.publicDecision('EG', { mode: 'MARKETPLACE_DISCOVERY', operationClass: 'C9' });
    expect(d).toMatchObject({ bookingOpen: false, source: 'provider-policy' });
    expect(d.state).not.toBe('OPEN');
  });
});

// ───────────────────────── T2: supply alone cannot bypass restrictions ─────────────────────────

describe('T2 supply >= threshold crossed with each restrictive row stays UNAVAILABLE with the matching reason', () => {
  const supplyRow = pmaPolicy({ policyId: 'supply-min', level: 'COUNTRY', dimension: 'SUPPLY_THRESHOLD', effect: 'REQUIRE', reasonCode: 'SUPPLY_BELOW_THRESHOLD', scope: { country: 'EG' }, modes: MODES, params: { minSupply: 1 } });
  const evaluateWith = async (extra: ReturnType<typeof pmaPolicy>[], facts: ProviderAvailabilityFacts = {}, policies?: ReturnType<typeof pmaPolicy>[]) => {
    const h = harness({ snapshot: pmaSnapshot(policies ?? baseEnable([supplyRow, ...extra])), supply: 5 });
    return h.gate.evaluate({ market: 'EG', product: 'CLINIC', mode: 'STANDALONE_BUSINESS_OPERATION', operationClass: 'C4', providerOrgId: 'org_1', facts });
  };

  const cases: Array<{ name: string; row: ReturnType<typeof pmaPolicy>; facts?: ProviderAvailabilityFacts; reason: string }> = [
    { name: 'suspension', row: pmaPolicy({ policyId: 'r-susp', level: 'PROVIDER_ORG', dimension: 'SUSPENSION', effect: 'DENY', reasonCode: 'OPERATIONAL_SUSPENSION', scope: { country: 'EG', providerOrgId: 'org_1' }, modes: MODES }), reason: 'OPERATIONAL_SUSPENSION' },
    { name: 'maintenance', row: pmaPolicy({ policyId: 'r-maint', level: 'PRODUCT', dimension: 'MAINTENANCE', effect: 'DENY', reasonCode: 'MAINTENANCE_MODE', scope: { country: 'EG', product: 'CLINIC' }, modes: MODES }), reason: 'MAINTENANCE_MODE' },
    { name: 'emergency', row: pmaPolicy({ policyId: 'r-emerg', level: 'COUNTRY', dimension: 'EMERGENCY', effect: 'DENY', reasonCode: 'EMERGENCY_DISABLED', scope: { country: 'EG' }, modes: MODES }), reason: 'EMERGENCY_DISABLED' },
    { name: 'compliance', row: pmaPolicy({ policyId: 'r-comp', level: 'GLOBAL', dimension: 'COMPLIANCE_REQUIREMENT', effect: 'REQUIRE', reasonCode: 'COMPLIANCE_NOT_ELIGIBLE', modes: MODES }), facts: { complianceEligible: false }, reason: 'COMPLIANCE_NOT_ELIGIBLE' },
    { name: 'licence', row: pmaPolicy({ policyId: 'r-lic', level: 'GLOBAL', dimension: 'LICENSING_REQUIREMENT', effect: 'REQUIRE', reasonCode: 'LICENSE_NOT_VERIFIED', modes: MODES }), facts: { licenceValid: false }, reason: 'LICENSE_NOT_VERIFIED' },
    { name: 'commercial', row: pmaPolicy({ policyId: 'r-comm', level: 'GLOBAL', dimension: 'COMMERCIAL_REQUIREMENT', effect: 'REQUIRE', reasonCode: 'COMMERCIAL_NOT_AUTHORIZED', modes: MODES }), facts: { commercialAuthorized: false }, reason: 'COMMERCIAL_NOT_AUTHORIZED' },
  ];

  for (const c of cases) {
    it(`${c.name}: supply 5 >= threshold, restrictive row wins (${c.reason})`, async () => {
      const d = await evaluateWith([c.row], c.facts);
      expect(d.effectiveAvailability).toBe('UNAVAILABLE');
      expect(d.reasonCodes).toContain(c.reason);
      expect(d.allowed).toBe(false);
    });
  }

  it('no country row: supply 5 above the threshold still denies with COUNTRY_NOT_ENABLED', async () => {
    const rows = baseEnable([supplyRow]).filter((p) => p.dimension !== 'COUNTRY_ENABLEMENT');
    const d = await evaluateWith([], {}, rows);
    expect(d.effectiveAvailability).toBe('UNAVAILABLE');
    expect(d.reasonCodes).toContain('COUNTRY_NOT_ENABLED');
  });

  it('supply present with no policy rows at all can never produce AVAILABLE', async () => {
    const h = harness({ snapshot: pmaSnapshot([]), supply: 100 });
    const d = await h.gate.evaluate({ market: 'EG', product: 'CLINIC', mode: 'STANDALONE_BUSINESS_OPERATION', operationClass: 'C4' });
    expect(d.effectiveAvailability).toBe('UNAVAILABLE');
    expect(d.effectiveAvailability).not.toBe('AVAILABLE');
  });

  it('supply below the required threshold denies with SUPPLY_BELOW_THRESHOLD', async () => {
    const h = harness({ snapshot: pmaSnapshot(baseEnable([supplyRow])), supply: 0 });
    const d = await h.gate.evaluate({ market: 'EG', product: 'CLINIC', mode: 'STANDALONE_BUSINESS_OPERATION', operationClass: 'C4' });
    expect(d.effectiveAvailability).toBe('UNAVAILABLE');
    expect(d.reasonCodes).toContain('SUPPLY_BELOW_THRESHOLD');
  });

  it('a satisfied restrictive REQUIRE row does not deny (control)', async () => {
    const row = pmaPolicy({ policyId: 'r-lic', level: 'GLOBAL', dimension: 'LICENSING_REQUIREMENT', effect: 'REQUIRE', reasonCode: 'LICENSE_NOT_VERIFIED', modes: MODES });
    const d = await evaluateWith([row], { licenceValid: true, complianceEligible: true, commercialAuthorized: true });
    expect(d.effectiveAvailability).toBe('AVAILABLE');
  });
});

// ───────────────────────── T6 runtime socket trap ─────────────────────────

describe('T6 runtime socket trap: evaluation and the converted provider-owned handlers open zero sockets', () => {
  let originalConnect: typeof net.Socket.prototype.connect;
  let sockets = 0;
  beforeEach(() => { originalConnect = net.Socket.prototype.connect; sockets = 0; (net.Socket.prototype as any).connect = function () { sockets++; throw new Error('SOCKET_OPENED_DURING_PMA_EVALUATION'); }; });
  afterEach(() => { (net.Socket.prototype as any).connect = originalConnect; });

  it('the shared pure evaluator performs no socket I/O', () => {
    const r = providerAvailability.evaluateProviderAvailability(pmaSnapshot(baseEnable()), { country: 'EG', product: 'CLINIC', mode: 'STANDALONE_BUSINESS_OPERATION', operationClass: 'C4', at: '2026-12-26T12:00:00.000Z' }, { supply: 3 });
    expect(r.effectiveAvailability).toBe('AVAILABLE');
    expect(sockets).toBe(0);
  });

  it('the provider-side gate and the converted handle perform no socket I/O on their decision paths', async () => {
    const h = harness({ supply: 2 });
    const d = await h.gate.assertBookingChannel({ market: 'EG', product: 'CLINIC', channel: 'CLINIC_LINK' });
    expect(d.allowed).toBe(true);
    const handle = providerAvailabilityHandle({ provider: { count: async () => 2 } } as AvailabilityPrisma, { flags: { isEnabled: async () => true }, snapshot: async () => pmaSnapshot(baseEnable()), now: () => new Date('2026-12-26T12:00:00.000Z') });
    const pd = await handle.publicDecision('EG');
    expect(pd).toMatchObject({ state: 'OPEN', bookingOpen: true, source: 'provider-policy' });
    await expect(handle.assertBookingOpen('EG')).resolves.toBeUndefined();
    expect(sockets).toBe(0);
  });
});

// ───────────────────────── M4 shadow compare + M5 kill switch ─────────────────────────

describe('M4 shadow compare (pma_shadow_divergence_total) and M5 cutover behind provider.market_availability_policy', () => {
  it('the metric name and counter expose divergences between legacy and PMA', async () => {
    expect(PMA_SHADOW_DIVERGENCE_METRIC).toBe('pma_shadow_divergence_total');
    const h = harness({ flag: false, snapshot: pmaSnapshot([]) });
    const d = await h.gate.assertBookingChannel({ market: 'EG', product: 'CLINIC', channel: 'CLINIC_LINK' });
    expect(d.enforcement).toBe('slice-1');
    expect(d.allowed).toBe(true); // legacy direct-channel path had no market gate
    expect(pmaShadowStats.view()).toMatchObject({ metric: 'pma_shadow_divergence_total', compared: 1, agreed: 0, diverged: 1, pma_shadow_divergence_total: 1 });
    expect(pmaShadowStats.view().divergencesByReason['COUNTRY_NOT_ENABLED+PRODUCT_NOT_AVAILABLE']).toBe(1);
  });

  it('flag OFF returns slice-1 answers even when PMA would deny; flag ON enforces PMA and throws 503 MARKET_NOT_OPEN', async () => {
    const h = harness({ flag: false, snapshot: pmaSnapshot([]) });
    await expect(h.gate.assertBookingChannel({ market: 'EG', product: 'CLINIC', channel: 'CLINIC_LINK' })).resolves.toMatchObject({ allowed: true, enforcement: 'slice-1' });
    h.flags.on = true;
    await expect(h.gate.assertBookingChannel({ market: 'EG', product: 'CLINIC', channel: 'CLINIC_LINK' })).rejects.toMatchObject({ status: 503, code: 'MARKET_NOT_OPEN' });
  });

  it('flag ON with an allowing policy agrees (no divergence) and enforces provider-policy', async () => {
    const h = harness({ flag: true, supply: 3 });
    const d = await h.gate.assertBookingChannel({ market: 'EG', product: 'CLINIC', channel: 'CLINIC_LINK' });
    expect(d).toMatchObject({ allowed: true, enforcement: 'provider-policy' });
    expect(pmaShadowStats.view()).toMatchObject({ compared: 1, agreed: 1, diverged: 0, pma_shadow_divergence_total: 0 });
  });

  it('a Marketplace-channel gate with Marketplace-mode policy narrowing throws when PMA denies, but does not block when no Marketplace-mode row is configured', async () => {
    const standaloneOnly = harness({ snapshot: pmaSnapshot(baseEnable()) });
    const allowed = await standaloneOnly.gate.assertBookingChannel({ market: 'EG', product: 'CLINIC', channel: 'MARKETPLACE' });
    expect(allowed).toMatchObject({ allowed: true, enforcement: 'marketplace-gate', providerSideEligible: false });
    expect(standaloneOnly.markets.assertLive).toHaveBeenCalledTimes(1);

    const suspended = pmaPolicy({ policyId: 'm-susp', level: 'COUNTRY', dimension: 'SUSPENSION', effect: 'DENY', reasonCode: 'OPERATIONAL_SUSPENSION', scope: { country: 'EG' }, modes: ['MARKETPLACE_BOOKING'] });
    const narrow = harness({ snapshot: pmaSnapshot(baseEnable([suspended])) });
    await expect(narrow.gate.assertBookingChannel({ market: 'EG', product: 'CLINIC', channel: 'MARKETPLACE' })).rejects.toMatchObject({ status: 503, code: 'MARKET_NOT_OPEN', extra: { reasonCodes: ['OPERATIONAL_SUSPENSION'] } });
    expect(narrow.markets.assertLive).toHaveBeenCalled();
  });

  it('onboarding flag OFF uses legacy MarketService.isLive and still evaluates PMA in shadow; flag ON enforces PMA without calling MarketService', async () => {
    const h = harness({ flag: false, snapshot: pmaSnapshot([]) });
    h.markets.isLive.mockResolvedValue(true);
    const legacy = await h.gate.onboardingMarket({ market: 'EG', product: 'CLINIC' });
    expect(legacy).toMatchObject({ allowed: true, enforcement: 'slice-1', providerSideEligible: false });
    expect(h.markets.isLive).toHaveBeenCalledTimes(1);
    expect(pmaShadowStats.view().pma_shadow_divergence_total).toBe(1);
    resetPmaShadowStats();
    h.flags.on = true;
    h.markets.isLive.mockClear();
    const cut = await h.gate.onboardingMarket({ market: 'EG', product: 'CLINIC' });
    expect(cut).toMatchObject({ allowed: false, enforcement: 'provider-policy', effectiveAvailability: 'UNAVAILABLE' });
    expect(h.markets.isLive).not.toHaveBeenCalled();
  });
});

// ───────────────────────── handle conversion (6.1) + fail-closed table (8.2) ─────────────────────────

describe('providerAvailabilityHandle slice-2 body (6.1): supply is one input fact, additive fields, state mapping', () => {
  const fakePrisma = (n: number): AvailabilityPrisma => ({ provider: { count: async () => n } });
  const handleWith = (n: number, snapshot: ProviderAvailabilitySnapshot | null, on = true) => providerAvailabilityHandle(fakePrisma(n), {
    flags: { isEnabled: async () => on },
    snapshot: async () => snapshot,
    now: () => new Date('2026-12-26T12:00:00.000Z'),
  });

  it('maps AVAILABLE to OPEN and adds source provider-policy, policyVersion and reasonCodes', async () => {
    const h = handleWith(2, pmaSnapshot(baseEnable(), { setVersion: 7 }));
    const d = (await h.publicDecision('EG')) as any;
    expect(d).toMatchObject({ state: 'OPEN', bookingOpen: true, market: 'EG', source: 'provider-policy', policyVersion: 7, reasonCodes: [] });
    await expect(h.assertBookingOpen('EG')).resolves.toBeUndefined();
  });

  it('maps COUNTRY_NOT_ENABLED to PRELAUNCH and assertBookingOpen refuses with 503 MARKET_NOT_OPEN', async () => {
    const rows = baseEnable().filter((p) => p.dimension !== 'COUNTRY_ENABLEMENT');
    const h = handleWith(2, pmaSnapshot(rows));
    const d = (await h.publicDecision('EG')) as any;
    expect(d).toMatchObject({ state: 'PRELAUNCH', bookingOpen: false, source: 'provider-policy' });
    expect(d.reasonCodes).toContain('COUNTRY_NOT_ENABLED');
    await expect(h.assertBookingOpen('EG')).rejects.toMatchObject({ status: 503, code: 'MARKET_NOT_OPEN' });
  });

  it('maps supply below a threshold to PRELAUNCH without supply alone granting access', async () => {
    const supplyRow = pmaPolicy({ policyId: 'supply-min', level: 'COUNTRY', dimension: 'SUPPLY_THRESHOLD', effect: 'REQUIRE', reasonCode: 'SUPPLY_BELOW_THRESHOLD', scope: { country: 'EG' }, modes: MODES, params: { minSupply: 2 } });
    const h = handleWith(1, pmaSnapshot(baseEnable([supplyRow])));
    const d = (await h.publicDecision('EG')) as any;
    expect(d).toMatchObject({ state: 'PRELAUNCH', bookingOpen: false });
    expect(d.reasonCodes).toContain('SUPPLY_BELOW_THRESHOLD');
  });

  it('maps restrictive reasons to CLOSED (never OPEN) and keeps all reason codes', async () => {
    const susp = pmaPolicy({ policyId: 'susp', level: 'COUNTRY', dimension: 'SUSPENSION', effect: 'DENY', reasonCode: 'OPERATIONAL_SUSPENSION', scope: { country: 'EG' }, modes: MODES });
    const h = handleWith(5, pmaSnapshot(baseEnable([susp])));
    const d = (await h.publicDecision('EG')) as any;
    expect(d).toMatchObject({ state: 'CLOSED', bookingOpen: false, source: 'provider-policy' });
    expect(d.reasonCodes).toEqual(['OPERATIONAL_SUSPENSION']);
  });

  it('flag OFF restores exactly the slice-1 decision shape (source provider-owned)', async () => {
    const h = handleWith(3, pmaSnapshot([]), false);
    const d = await h.publicDecision('EG');
    expect(d).toEqual({ state: 'OPEN', bookingOpen: true, market: 'EG', source: 'provider-owned' });
    await expect(h.assertBookingOpen('EG')).resolves.toBeUndefined();
    const zero = handleWith(0, pmaSnapshot([]), false);
    await expect(zero.publicDecision('EG')).resolves.toEqual({ state: 'PRELAUNCH', bookingOpen: false, market: 'EG', source: 'provider-owned' });
  });

  it('no snapshot + flag ON fails closed (CLOSED, 503), not open', async () => {
    const h = handleWith(4, null);
    const d = (await h.publicDecision('EG')) as any;
    expect(d).toMatchObject({ state: 'CLOSED', bookingOpen: false, reasonCodes: ['POLICY_UNKNOWN_FAIL_CLOSED'] });
    await expect(h.assertBookingOpen('EG')).rejects.toMatchObject({ status: 503 });
  });

  it('decisionFromEvaluation never maps ELIGIBLE_PENDING_MARKETPLACE_AUTHORIZATION to OPEN', () => {
    const e = providerAvailability.evaluateProviderAvailability(
      pmaSnapshot(['MARKETPLACE_DISCOVERY', 'MARKETPLACE_BOOKING'].flatMap((mode) => [
        pmaPolicy({ policyId: `c-${mode}`, level: 'COUNTRY', dimension: 'COUNTRY_ENABLEMENT', effect: 'ENABLE', reasonCode: 'COUNTRY_NOT_ENABLED', scope: { country: 'EG' }, modes: [mode as never] }),
        pmaPolicy({ policyId: `p-${mode}`, level: 'PRODUCT', dimension: 'PRODUCT_AVAILABILITY', effect: 'ENABLE', reasonCode: 'PRODUCT_NOT_AVAILABLE', scope: { country: 'EG', product: 'CLINIC' }, modes: [mode as never] }),
      ])),
      { country: 'EG', product: 'CLINIC', mode: 'MARKETPLACE_BOOKING', operationClass: 'C4', at: '2026-12-26T12:00:00.000Z' },
    );
    expect(e.effectiveAvailability).toBe('ELIGIBLE_PENDING_MARKETPLACE_AUTHORIZATION');
    expect(decisionFromEvaluation('EG', e)).toMatchObject({ state: 'CLOSED', bookingOpen: false, reasonCodes: ['MARKETPLACE_AUTHORIZATION_PENDING'] });
  });
});

describe('8.2 caller-side fail-closed handling of UNKNOWN_FAIL_CLOSED', () => {
  it('safe classes stay available on unknown; C1 only as static content; restricted classes deny', async () => {
    const h = harness({ snapshot: null });
    for (const [cls, allowed, staticOnly] of [['C0', true, false], ['C2', true, false], ['C5', true, false], ['C10', true, false], ['C1', true, true], ['C3', false, false], ['C4', false, false], ['C6', false, false], ['C7', false, false], ['C8', false, false], ['C9', false, false]] as const) {
      const d = await h.gate.evaluate({ market: 'EG', product: 'CLINIC', mode: 'STANDALONE_BUSINESS_OPERATION', operationClass: cls });
      expect(d).toMatchObject({ effectiveAvailability: 'UNKNOWN_FAIL_CLOSED', allowed, failClosed: true, staticOnly });
    }
    expect(applyFailClosedPolicy({ effectiveAvailability: 'UNKNOWN_FAIL_CLOSED' }, 'C4')).toEqual({ allowed: false, failClosed: true, safeClassException: false, staticOnly: false });
  });

  it('hasApplicableModePolicy respects status, effective window, modes, classes and scope', () => {
    const snap = pmaSnapshot(baseEnable());
    expect(hasApplicableModePolicy(snap, { country: 'EG', product: 'CLINIC', mode: 'STANDALONE_BUSINESS_OPERATION', operationClass: 'C4', at: '2026-12-26T12:00:00.000Z' })).toBe(true);
    expect(hasApplicableModePolicy(snap, { country: 'EG', product: 'CLINIC', mode: 'MARKETPLACE_BOOKING', operationClass: 'C4', at: '2026-12-26T12:00:00.000Z' })).toBe(false);
    expect(hasApplicableModePolicy(snap, { country: 'EG', product: 'CLINIC', mode: 'STANDALONE_BUSINESS_OPERATION', operationClass: 'C4', at: '2025-01-01T00:00:00.000Z' })).toBe(false);
    expect(hasApplicableModePolicy(null, { country: 'EG', product: 'CLINIC', mode: 'STANDALONE_BUSINESS_OPERATION', operationClass: 'C4', at: '2026-12-26T12:00:00.000Z' })).toBe(false);
  });
});

describe('availability snapshot reader (provider-owned store → contracts snapshot)', () => {
  const row = (over: Partial<AvailabilityPolicyRow>): AvailabilityPolicyRow => ({
    policyId: 'p', version: 1, setVersion: 7, scope: { country: 'EG' }, level: 'COUNTRY', dimension: 'COUNTRY_ENABLEMENT', modes: [...MODES],
    operationClasses: [], effect: 'ENABLE', params: null, effectiveFrom: new Date('2026-01-01T00:00:00.000Z'), effectiveTo: null, status: 'ACTIVE',
    reasonCode: 'COUNTRY_NOT_ENABLED', authorRef: 'a', createdAt: new Date('2026-01-01T00:00:00.000Z'), ...over,
  });

  it('returns null when no policy set has been committed (COLD/unknown, never an invented allow)', async () => {
    const prisma: AvailabilityPolicyPrisma = { providerAvailabilityPolicySet: { findUnique: async () => null }, providerAvailabilityPolicy: { findMany: async () => [] } };
    await expect(readProviderAvailabilitySnapshot(prisma)).resolves.toBeNull();
  });

  it('normalises Prisma empty operationClasses [] to undefined so the evaluator selects the row as "all classes"', async () => {
    const prisma: AvailabilityPolicyPrisma = {
      providerAvailabilityPolicySet: { findUnique: async () => ({ setVersion: 7, emergencyEpoch: 2 }) },
      providerAvailabilityPolicy: { findMany: async () => [row({ policyId: 'c-eg' }), row({ policyId: 'p-clinic', dimension: 'PRODUCT_AVAILABILITY', level: 'PRODUCT', scope: { country: 'EG', product: 'CLINIC' }, reasonCode: 'PRODUCT_NOT_AVAILABLE' })] },
    };
    const snap = await readProviderAvailabilitySnapshot(prisma);
    expect(snap).toMatchObject({ contractId: 'provider.availability.v1', setVersion: 7, emergencyEpoch: 2 });
    expect(snap!.policies[0]!.operationClasses).toBeUndefined();
    const r = providerAvailability.evaluateProviderAvailability(snap, { country: 'EG', product: 'CLINIC', mode: 'STANDALONE_BUSINESS_OPERATION', operationClass: 'C4', at: '2026-12-26T12:00:00.000Z' }, { supply: 1 });
    expect(r.effectiveAvailability).toBe('AVAILABLE');
  });

  it('the default TEST fixture set allows the three standalone modes for EG/SA products and has no Marketplace-mode row', () => {
    const rows = defaultPmaPolicies();
    expect(rows.some((r) => r.modes.some((m) => m.startsWith('MARKETPLACE_') || m === 'COMMERCIALLY_LAUNCHED_MARKETPLACE'))).toBe(false);
    expect(rows.every((r) => r.modes.every((m) => ['INTERNAL_TESTING', 'PROVIDER_ONBOARDING', 'STANDALONE_BUSINESS_OPERATION'].includes(m)))).toBe(true);
  });
});
