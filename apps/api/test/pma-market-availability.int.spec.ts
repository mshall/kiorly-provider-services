import 'reflect-metadata';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { MarketService } from '@kiorly/platform/market/market-public';
import { PortError } from '@kiorly/platform/service-ports/service-ports-public';
import { createCtx, futureSlot, seedProvider, TestCtx } from './harness';
import { PartnerOnboardingService } from '../src/partner-onboarding/partner-onboarding-public';
import { ProviderMarketGate } from '../src/provider-availability/provider-market.gate';
import { pmaShadowStats, resetPmaShadowStats } from '../src/provider-availability/provider-market.shadow';
import { pmaPolicy, writePmaSnapshot } from './pma-fixtures';

/**
 * D-AR PMA (AH-C3 slice 2, U4) integration acceptance: T1 and T1b.
 *
 * T1 extends the W454 "Business without Marketplace" harness (the provider-services side of journeys S10/S11, same
 * shape as w140-clinic-link-marketplace-down): the Marketplace-owned handles are refused (port remote / handles throw)
 * AND the case "Marketplace up but no launch state" (market.eg.live without gate evidence) are both exercised against
 * the real HTTP routes: direct booking hold+confirm, partner-onboarding market_pack, and the public provider site read
 * succeed in STANDALONE_BUSINESS_OPERATION / PROVIDER_ONBOARDING with zero calls to Marketplace ports or MarketService.
 *
 * T1b: a policy set with only standalone ENABLE rows never grants a Marketplace_* mode; every MARKETPLACE_* evaluation
 * answers ELIGIBLE_PENDING_MARKETPLACE_AUTHORIZATION or UNAVAILABLE; the Marketplace booking path still fails closed
 * without its own gate.
 *
 * Synthetic data only; private integration database only.
 */

type Journey = { pid: string; auth: { Authorization: string }; slot: { startsAt: string; endsAt: string } };

async function prepareJourney(c: TestCtx): Promise<Journey> {
  await c.reset();
  resetPmaShadowStats();
  c.kiorly.slots = [futureSlot(48), futureSlot(49)];
  const pid = await seedProvider(c, {});
  const auth = await c.as('sub_amira');
  await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy', nationalId: '29004020101234' }).expect(200);
  return { pid, auth, slot: c.kiorly.slots[0]! };
}

/** Runs the W454 business-without-Marketplace journey: internal/direct booking, onboarding pack, site read. */
async function runStandaloneJourney(c: TestCtx, j: Journey): Promise<{ bookingId: string; checks: any }> {
  const held = await c.http().post('/api/v1/bookings').set(j.auth).send({ providerId: j.pid, typeId: 'typ_1', ...j.slot, channel: 'CLINIC_LINK' }).expect(201);
  expect(held.body).toMatchObject({ status: 'HELD', channel: 'CLINIC_LINK' });
  const done = await c.http().post(`/api/v1/bookings/${held.body.id}/confirm`).set(j.auth).send({ marketplaceConsent: true, remindersConsent: true }).expect(200);
  expect(done.body.status).toBe('CONFIRMED');

  // Partner onboarding: DENTAL uses the fixture handshake (no external partner call); market_pack must come from PMA.
  const connId = `pc_pma_${Date.now().toString(36)}`;
  await c.prisma.partnerConnection.create({ data: { id: connId, kind: 'DENTAL', orgRef: 'den_pma_t1', name: 'Synthetic Dental', statusTokenHash: 'x', status: 'IN_REVIEW', readiness: { counts: { facilities: 1, services: 4 } } } });
  await c.get(PartnerOnboardingService).runChecks('test_actor', connId);
  const row = await c.prisma.partnerConnection.findUniqueOrThrow({ where: { id: connId } });
  const checks = (row.checks ?? {}) as any;
  expect(checks.items.market_pack).toMatchObject({ status: 'PASSED', code: 'MARKET_LIVE', detail: { source: 'provider-policy', market: 'EG', mode: 'PROVIDER_ONBOARDING', operationClass: 'C3' } });
  expect(checks.items.market_pack.detail.reasonCodes).toEqual([]);
  expect(checks.items.marketplace_exposure?.status).not.toBe('FAILED'); // informational only, never blocks onboarding

  // Public provider site read: a direct (CLINIC_LINK) channel is provider-owned, not Marketplace-gated.
  const profile = await c.http().get(`/api/v1/providers/${j.pid}?channel=CLINIC_LINK`).expect(200);
  expect(profile.body).toMatchObject({ id: j.pid, status: 'LIVE' });

  return { bookingId: held.body.id, checks };
}

describe('T1 Business without Marketplace (W454 provider-services harness): Marketplace absent / socket denied', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  afterEach(() => { jest.restoreAllMocks(); const old = process.env.PROVIDER_SITES_ENABLED; if (old === undefined) delete process.env.PROVIDER_SITES_ENABLED; });

  it('internal booking (CLINIC_LINK hold + confirm), onboarding market_pack and the site read succeed with every Marketplace handle refusing; zero Marketplace calls', async () => {
    process.env.PROVIDER_SITES_ENABLED = 'true';
    const j = await prepareJourney(c);
    c.kiorly.calls.length = 0; // ignore the catalogue sync that seeded the provider; count only the journey

    const markets = c.get(MarketService);
    const marketCalls: string[] = [];
    for (const m of ['assertLive', 'isLive', 'liveMarkets'] as const) {
      jest.spyOn(markets as any, m).mockImplementation(async () => { marketCalls.push(m); throw new PortError(503, 'PORT_NETWORK', 'Marketplace unavailable in the T1 socket-denied run'); });
    }
    const marketplace = c.get<any>(SVC.availability as never);
    const availabilityCalls: string[] = [];
    for (const m of ['publicDecision', 'assertBookingOpen'] as const) {
      jest.spyOn(marketplace, m).mockImplementation(async () => { availabilityCalls.push(m); throw new PortError(503, 'PORT_NETWORK', 'Marketplace availability handle unavailable in the T1 socket-denied run'); });
    }

    const out = await runStandaloneJourney(c, j);
    expect(marketCalls).toEqual([]);
    expect(availabilityCalls).toEqual([]);
    expect(out.bookingId).toBeTruthy();
    // The only outbound HTTP the direct journey makes is to the Clinic partner API for the hold/confirm, never a marketplace state/availability path.
    expect(c.kiorly.calls.map((x) => x.path).filter((p) => !/^\/(holds|bookings)(\/|$)/.test(p))).toEqual([]);
    // M4: comparisons were counted and reasons attached; no PHI in the metric view.
    expect(pmaShadowStats.view().compared).toBeGreaterThan(0);
    expect(JSON.stringify(pmaShadowStats.view())).not.toContain(j.pid);
  });
});

describe('T1 Business without Marketplace: Marketplace up but no launch state (market.eg.live gate evidence absent)', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx({ devMarketGate: false }); });
  afterAll(async () => { await c.close(); });
  afterEach(() => { jest.restoreAllMocks(); const old = process.env.PROVIDER_SITES_ENABLED; if (old === undefined) delete process.env.PROVIDER_SITES_ENABLED; });

  it('the same standalone journey succeeds while market.eg.live is not launched and the Marketplace availability handle is up', async () => {
    process.env.PROVIDER_SITES_ENABLED = 'true';
    const j = await prepareJourney(c);

    // Marketplace is UP (its flag/handle answer) but EG has no launch state: market.eg.live has no gate evidence.
    expect(await c.flags.isEnabled('kiorly.marketplace', { market: 'EG' })).toBe(true);
    const markets = c.get(MarketService);
    expect(await markets.isLive('EG')).toBe(false);
    expect(await markets.liveMarkets()).toEqual([]);
    const marketplace = c.get<any>(SVC.availability as never);
    expect(await marketplace.publicDecision('EG')).toMatchObject({ state: 'OPEN', bookingOpen: true });

    const marketCalls: string[] = [];
    for (const m of ['assertLive', 'isLive', 'liveMarkets'] as const) {
      const orig = (markets as any)[m].bind(markets);
      jest.spyOn(markets as any, m).mockImplementation(async (...args: any[]) => { marketCalls.push(m); return orig(...args); });
    }
    const availabilityCalls: string[] = [];
    for (const m of ['publicDecision', 'assertBookingOpen'] as const) {
      const orig = marketplace[m].bind(marketplace);
      jest.spyOn(marketplace, m).mockImplementation(async (...args: any[]) => { availabilityCalls.push(m); return orig(...args); });
    }

    await runStandaloneJourney(c, j);
    expect(marketCalls).toEqual([]);
    expect(availabilityCalls).toEqual([]);
  });
});

describe('T1b standalone policy rows never activate Marketplace; the Marketplace booking path still requires its own gate', () => {
  let c: TestCtx;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  afterEach(() => { jest.restoreAllMocks(); const old = process.env.PROVIDER_SITES_ENABLED; if (old === undefined) delete process.env.PROVIDER_SITES_ENABLED; });

  const standaloneOnly = () => [
    pmaPolicy({ policyId: 't1b-country', level: 'COUNTRY', dimension: 'COUNTRY_ENABLEMENT', effect: 'ENABLE', reasonCode: 'COUNTRY_NOT_ENABLED', scope: { country: 'EG' }, modes: ['STANDALONE_BUSINESS_OPERATION'] }),
    pmaPolicy({ policyId: 't1b-product', level: 'PRODUCT', dimension: 'PRODUCT_AVAILABILITY', effect: 'ENABLE', reasonCode: 'PRODUCT_NOT_AVAILABLE', scope: { country: 'EG', product: 'CLINIC' }, modes: ['STANDALONE_BUSINESS_OPERATION'] }),
  ];

  it('the operator flag provider.market_availability_policy exists, is class MODULE and defaults ON (not launch-locked)', async () => {
    await c.reset();
    expect(await c.flags.evaluate('provider.market_availability_policy', { market: 'EG' })).toMatchObject({ effective: true, reason: 'ON' });
    const def = await c.prisma.flagDefinition.findUniqueOrThrow({ where: { key: 'provider.market_availability_policy' } });
    expect(def).toMatchObject({ class: 'MODULE', launchLocked: false });
    expect(def.gateIds ?? []).toEqual([]);
  });

  it('with only standalone ENABLE rows every MARKETPLACE_* evaluation is ELIGIBLE_PENDING or UNAVAILABLE, never AVAILABLE; Marketplace booking stays refused', async () => {
    process.env.PROVIDER_SITES_ENABLED = 'true';
    const j = await prepareJourney(c);
    await writePmaSnapshot(c.prisma, standaloneOnly(), { setVersion: 2 });

    const gate = c.get(ProviderMarketGate);
    for (const mode of ['MARKETPLACE_DISCOVERY', 'MARKETPLACE_BOOKING', 'COMMERCIALLY_LAUNCHED_MARKETPLACE'] as const) {
      const d = await gate.evaluate({ market: 'EG', product: 'CLINIC', mode, operationClass: mode === 'MARKETPLACE_DISCOVERY' ? 'C9' : 'C4' });
      expect(d.effectiveAvailability).not.toBe('AVAILABLE');
      expect(['ELIGIBLE_PENDING_MARKETPLACE_AUTHORIZATION', 'UNAVAILABLE']).toContain(d.effectiveAvailability);
      expect(d.reasonCodes).toContain('COUNTRY_NOT_ENABLED');
    }

    // Marketplace booking path without its own gate: market.eg.live has no gate evidence -> refused by MarketService, no booking row.
    await c.flags.revokeGate('test', 'market.eg.live', 'T1b');
    const refused = await c.http().post('/api/v1/bookings').set(j.auth).send({ providerId: j.pid, typeId: 'typ_1', ...j.slot, channel: 'MARKETPLACE' });
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: 'FEATURE_DISABLED', key: 'market.eg.live' });
    expect(await c.prisma.bookingIntent.count()).toBe(0);

    // The same policy set still lets the direct/standalone channel work (standalone rows apply to the standalone mode only).
    const held = await c.http().post('/api/v1/bookings').set(j.auth).send({ providerId: j.pid, typeId: 'typ_1', ...j.slot, channel: 'CLINIC_LINK' }).expect(201);
    expect(held.body).toMatchObject({ status: 'HELD', channel: 'CLINIC_LINK' });
  });
});
