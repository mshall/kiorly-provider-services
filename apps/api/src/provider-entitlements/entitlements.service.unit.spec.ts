import { MemoryRegistry } from '../provider-domains/memory-registry';
import { ProviderDomainsService, DomainError, type Actor, type CachePurger, type DnsProbe, type OwnerNotifier, type ProviderDomainsConfig, type SiteRecord } from '../provider-domains/provider-domains-public';
import type { DnsObservation } from '../provider-domains/registry-core';
import { CommercialError, ProviderEntitlementsService, type SiteDirectory } from './entitlements.service';
import { PRICE_BOOK_V1, founderExample, money, scenario, scenarioTable, unknownPrices } from './cost-engine';
import { resolvePlan } from './plan-matrix';

const ZONE = 'test.kiorly.example';
let now = new Date('2026-12-20T10:00:00Z');
const cfg = (): ProviderDomainsConfig => ({ env: 'test', platformZones: ['kiorly.example', ZONE], includedZone: ZONE, routingTarget: 'sites.edge.example', routingAddresses: ['203.0.113.10'], platformAaaa: [], caaIssuers: ['letsencrypt.org'], challengeSecret: 'c', ingressSecrets: ['s'], reservedHosts: new Set([ZONE]), wildcardCertRef: 'wild' });
class FakeDns implements DnsProbe { txts = new Map<string, string[]>(); routes = new Map<string, DnsObservation>(); async txt(n: string) { return this.txts.get(n) ?? []; } async routing(h: string) { return this.routes.get(h) ?? { cname: [], a: [], aaaa: [], caa: [] }; } }
const A: Actor = { sub: 'u-a', organizationIds: ['orgA'], ops: false };
const B: Actor = { sub: 'u-b', organizationIds: ['orgB'], ops: false };
const OPS: Actor = { sub: 'ops1', organizationIds: [], ops: true };
const code = async (p: Promise<unknown>) => { try { await p; return 'OK'; } catch (e) { return e instanceof CommercialError || e instanceof DomainError ? e.code : `ERR:${(e as Error).message}`; } };

function setup(env = 'test') {
  now = new Date('2026-12-20T10:00:00Z');
  const repo = new MemoryRegistry(() => now); const dns = new FakeDns();
  const purged: string[][] = []; const notes: Array<[string, string]> = [];
  const purger: CachePurger = { purge: async (t) => { purged.push([...t]); } };
  const notifier: OwnerNotifier = { notify: async (o, e) => { notes.push([o, e]); } };
  const domains = new ProviderDomainsService(repo, cfg(), dns, purger, notifier, () => now);
  const dir: SiteDirectory = { listSites: async ({ organizationId, limit, afterSiteId }) => [...repo.sites.values()].filter((s) => (!organizationId || s.organizationId === organizationId) && (!afterSiteId || s.siteId > afterSiteId)).sort((a, b) => (a.siteId < b.siteId ? -1 : 1)).slice(0, limit) };
  const svc = new ProviderEntitlementsService(domains, repo, dir, { env }, PRICE_BOOK_V1, () => now);
  return { repo, dns, domains, svc, purged, notes };
}
async function site(s: ReturnType<typeof setup>, actor: Actor, org: string, slug: string): Promise<SiteRecord> {
  const { site: st } = await s.domains.provisionSite(actor, { organizationId: org, market: 'eg', slug }); await s.domains.setPublication(actor, st.siteId, 'PUBLISHED'); return st;
}
async function activateCustom(s: ReturnType<typeof setup>, actor: Actor, siteId: string, host: string) {
  const ins = await s.domains.connectHost(actor, siteId, host);
  s.dns.txts.set(ins.challenge.name, [ins.challenge.value]);
  await s.domains.checkProof(actor, ins.bindingId);
  s.dns.routes.set(host, { cname: ['sites.edge.example'], a: [], aaaa: [], caa: [] });
  await s.domains.checkRouting(actor, ins.bindingId);
  await s.domains.recordTlsIssued(OPS, ins.bindingId, { certRef: `c-${host}`, notAfter: '2027-01-05T00:00:00Z' });
  await s.domains.recordProbe(OPS, ins.bindingId, true);
  return s.domains.activate(actor, ins.bindingId);
}

describe('V5-E plan matrix (pure)', () => {
  it('Free: included website and subdomain, no custom domain; add-on refused', () => {
    const r = resolvePlan({ plan: 'FREE' }); expect(r.ok && r.value.entitlement).toEqual({ state: 'ACTIVE', customDomain: 'NONE', maxCustomHosts: 0 });
    expect(resolvePlan({ plan: 'FREE', addons: { customDomain: true } })).toEqual({ ok: false, refusals: ['ADDON_NOT_AVAILABLE_ON_PLAN'] });
  });
  it('Essential: none without the paid add-on, ADDON with it (apex + www = 2 hostnames)', () => {
    const none = resolvePlan({ plan: 'ESSENTIAL' }); expect(none.ok && none.value.entitlement).toMatchObject({ customDomain: 'NONE', maxCustomHosts: 0 });
    const add = resolvePlan({ plan: 'ESSENTIAL', addons: { customDomain: true } }); expect(add.ok && add.value.entitlement).toMatchObject({ customDomain: 'ADDON', maxCustomHosts: 2 });
    expect(resolvePlan({ plan: 'ESSENTIAL', addons: { customDomain: true, extraDomains: 1 } })).toEqual({ ok: false, refusals: ['EXTRA_DOMAINS_NOT_ALLOWED'] });
  });
  it('Professional includes one domain, extra domains are an add-on with a cap; Enterprise needs a contract term', () => {
    const p = resolvePlan({ plan: 'PROFESSIONAL' }); expect(p.ok && p.value.entitlement).toMatchObject({ customDomain: 'INCLUDED', maxCustomHosts: 2 });
    const p3 = resolvePlan({ plan: 'PROFESSIONAL', addons: { extraDomains: 2 } }); expect(p3.ok && p3.value.entitlement.maxCustomHosts).toBe(6);
    expect(resolvePlan({ plan: 'PROFESSIONAL', addons: { extraDomains: 6 } })).toEqual({ ok: false, refusals: ['EXTRA_DOMAINS_LIMIT'] });
    expect(resolvePlan({ plan: 'PROFESSIONAL', enterpriseTerm: { domains: 5, contractId: 'c1' } })).toEqual({ ok: false, refusals: ['TERM_ONLY_ENTERPRISE'] });
    const e = resolvePlan({ plan: 'ENTERPRISE', enterpriseTerm: { domains: 12, contractId: 'c-77' } }); expect(e.ok && e.value.entitlement.maxCustomHosts).toBe(24);
    expect(resolvePlan({ plan: 'ENTERPRISE', enterpriseTerm: { domains: 12, contractId: ' ' } })).toEqual({ ok: false, refusals: ['TERM_INVALID'] });
  });
  it('branding removal and Marketplace are independent of the plan', () => {
    for (const plan of ['FREE', 'ENTERPRISE'] as const) { const r = resolvePlan({ plan }); expect(r.ok && r.value.brandingRemoval).toBe(false); expect(r.ok && r.value.marketplace.allowed).toBe(false); }
    const f = resolvePlan({ plan: 'FREE', brandingRemovalContractId: 'ct-9', marketplaceEligible: true, marketplaceConsent: true }); expect(f.ok && f.value.brandingRemoval).toBe(true); expect(f.ok && f.value.marketplace).toEqual({ allowed: true, reason: 'OK' });
    const nc = resolvePlan({ plan: 'ENTERPRISE', marketplaceEligible: true }); expect(nc.ok && nc.value.marketplace).toEqual({ allowed: false, reason: 'NO_CONSENT' });
  });
  it('plan exceptions are kept but need a reason and approver; expired ones are ignored', () => {
    expect(resolvePlan({ plan: 'FREE', exception: { customDomain: 'INCLUDED', reason: '', approvedBy: 'x' } })).toEqual({ ok: false, refusals: ['EXCEPTION_INCOMPLETE'] });
    const ok = resolvePlan({ plan: 'FREE', exception: { customDomain: 'INCLUDED', maxCustomHosts: 4, reason: 'legacy contract', approvedBy: 'coo' } }, now); expect(ok.ok && ok.value.entitlement).toMatchObject({ customDomain: 'INCLUDED', maxCustomHosts: 4 });
    const old = resolvePlan({ plan: 'FREE', exception: { customDomain: 'INCLUDED', reason: 'r', approvedBy: 'a', expiresAt: '2026-01-01T00:00:00Z' } }, now); expect(old.ok && old.value.entitlement.customDomain).toBe('NONE');
  });
  it('unknown plan is refused', () => { expect(resolvePlan({ plan: 'GOLD' as never })).toEqual({ ok: false, refusals: ['PLAN_UNKNOWN'] }); });
});

describe('V5-E cost engine reproduces the V5-D sheet and the founder example', () => {
  it('360 x 20% = 72 domains, 144 hostnames; USD 0 / 4.40; 72 names = 850.32', () => {
    const f = founderExample(PRICE_BOOK_V1);
    expect(f).toMatchObject({ domains: 72, hostnamesWithWww: 144, extraHostnameFee72: 0, extraHostnameFee144: 4.4, registrationPerYear72IfKiorlyPays: 850.32 });
  });
  it('matches the generated scenario rows', () => {
    expect(money(scenario(PRICE_BOOK_V1, 360, 0.2, 1).total)).toBe(255.67);
    expect(money(scenario(PRICE_BOOK_V1, 100, 0, 1).total)).toBe(79);
    expect(money(scenario(PRICE_BOOK_V1, 10000, 1, 2).total)).toBe(24633.75);
    expect(money(scenario(PRICE_BOOK_V1, 10000, 1, 2).contribution)).toBe(2356.25);
    expect(scenarioTable(PRICE_BOOK_V1)).toHaveLength(20);
  });
  it('hosting is never free (0% adoption still costs) and unknowns are reported', () => {
    expect(scenario(PRICE_BOOK_V1, 100, 0, 1).total).toBeGreaterThan(0);
    expect(unknownPrices(PRICE_BOOK_V1)).toEqual(expect.arrayContaining(['cloudfrontManagedCertFee', 'taxRate', 'huaweiCairoDedicatedElbMonth']));
  });
});

describe('V5-E plan application: roles, tenants, environment', () => {
  it('only platform staff apply a plan; a tenant cannot, even for its own site', async () => {
    const s = setup(); const st = await site(s, A, 'orgA', 'clinic-demo');
    expect(await code(s.svc.applyPlan(A, st.siteId, { plan: 'PROFESSIONAL' }))).toBe('FORBIDDEN');
    expect((await s.repo.getSite(st.siteId))!.entitlement.customDomain).toBe('NONE');
    expect(await code(s.svc.applyPlan(OPS, st.siteId, { plan: 'PROFESSIONAL' }))).toBe('OK');
    expect((await s.repo.getSite(st.siteId))!.entitlement).toMatchObject({ customDomain: 'INCLUDED', maxCustomHosts: 2 });
  });
  it('cross-tenant reads answer exactly like "no such site"', async () => {
    const s = setup(); const st = await site(s, A, 'orgA', 'clinic-demo');
    expect(await code(s.svc.planFor(B, st.siteId))).toBe('SITE_NOT_FOUND');
    expect(await code(s.svc.planFor(B, 'does-not-exist'))).toBe('SITE_NOT_FOUND');
    expect(await code(s.svc.previewCustomDomain(B, st.siteId, 'clinic-demo.example.org', [ZONE]))).toBe('SITE_NOT_FOUND');
    expect(await code(s.svc.planFor(A, st.siteId))).toBe('OK');
  });
  it('tenant view carries no approver, exception reason or cost', async () => {
    const s = setup(); const st = await site(s, A, 'orgA', 'clinic-demo');
    await s.svc.applyPlan(OPS, st.siteId, { plan: 'FREE', exception: { customDomain: 'INCLUDED', reason: 'legacy deal 42', approvedBy: 'coo@x', maxCustomHosts: 2 } });
    const v = await s.svc.planFor(A, st.siteId);
    expect(JSON.stringify(v)).not.toMatch(/legacy deal|coo@x|cost|price/i);
    expect(v).toMatchObject({ plan: 'FREE', entitlement: { customDomain: 'INCLUDED' } });
  });
  it('the proposed matrix is refused outside TEST', async () => {
    const s = setup('prod'); const st = await site(s, A, 'orgA', 'clinic-demo');
    expect(await code(s.svc.applyPlan(OPS, st.siteId, { plan: 'PROFESSIONAL' }))).toBe('MATRIX_NOT_APPROVED_FOR_ENV');
    const p = setup('pilot'); const st2 = await site(p, A, 'orgA', 'clinic-demo');
    expect(await code(p.svc.applyPlan(OPS, st2.siteId, { plan: 'PROFESSIONAL' }))).toBe('MATRIX_NOT_APPROVED_FOR_ENV');
  });
  it('a refused plan input changes nothing', async () => {
    const s = setup(); const st = await site(s, A, 'orgA', 'clinic-demo');
    expect(await code(s.svc.applyPlan(OPS, st.siteId, { plan: 'FREE', addons: { customDomain: true } }))).toBe('PLAN_REFUSED');
    expect((await s.repo.getSite(st.siteId))!.entitlement).toMatchObject({ customDomain: 'NONE' });
    expect((await s.repo.listAudit(st.siteId, 50)).some((e) => e.event === 'COMMERCIAL_PLAN_SET')).toBe(false);
  });
  it('custom connect needs the entitlement: Free refused, Essential refused until the add-on, then allowed within the host limit', async () => {
    const s = setup(); const st = await site(s, A, 'orgA', 'clinic-demo');
    expect(await code(s.domains.connectHost(A, st.siteId, 'clinic-demo.org'))).toBe('ENTITLEMENT_REQUIRED');
    await s.svc.applyPlan(OPS, st.siteId, { plan: 'ESSENTIAL' });
    expect(await code(s.domains.connectHost(A, st.siteId, 'clinic-demo.org'))).toBe('ENTITLEMENT_REQUIRED');
    expect(await code(s.svc.previewCustomDomain(A, st.siteId, 'clinic-demo.org', [ZONE]))).toBe('ENTITLEMENT_REQUIRED');
    await s.svc.applyPlan(OPS, st.siteId, { plan: 'ESSENTIAL', addons: { customDomain: true } });
    const pv = await s.svc.previewCustomDomain(A, st.siteId, 'clinic-demo.org', [ZONE]);
    expect(pv).toMatchObject({ hostnames: ['clinic-demo.org', 'www.clinic-demo.org'], withinPlan: true, bothNotRequired: true, charges: { addOnMonthlyUsd: 5, status: 'PROPOSED_TEST_ONLY' } });
    expect(await code(s.domains.connectHost(A, st.siteId, 'clinic-demo.org'))).toBe('OK');
    expect(await code(s.domains.connectHost(A, st.siteId, 'www.clinic-demo.org'))).toBe('OK');
    expect(await code(s.domains.connectHost(A, st.siteId, 'other-demo.net'))).toBe('CUSTOM_HOST_LIMIT');
  });
  it('another tenant cannot take a hostname a site already holds (no owner revealed)', async () => {
    const s = setup(); const a = await site(s, A, 'orgA', 'clinic-demo'); const b = await site(s, B, 'orgB', 'dr-omar');
    await s.svc.applyPlan(OPS, a.siteId, { plan: 'PROFESSIONAL' }); await s.svc.applyPlan(OPS, b.siteId, { plan: 'PROFESSIONAL' });
    await s.domains.connectHost(A, a.siteId, 'clinic-demo.example.org');
    expect(await code(s.domains.connectHost(B, b.siteId, 'clinic-demo.example.org'))).toBe('HOST_TAKEN');
  });
  it('downgrade suspends custom bindings with grace, notifies the owner, purges, then rollback restores the entitlement (proof still required)', async () => {
    const s = setup(); const st = await site(s, A, 'orgA', 'clinic-demo');
    await s.svc.applyPlan(OPS, st.siteId, { plan: 'PROFESSIONAL' });
    const act = await activateCustom(s, A, st.siteId, 'clinic-demo.example.org');
    expect(act.binding.state).toBe('ACTIVE');
    const down = await s.svc.applyPlan(OPS, st.siteId, { plan: 'FREE' });
    expect(down.site.entitlement.graceUntil).not.toBeNull();
    expect((await s.repo.getBinding(act.binding.bindingId))!.state).toBe('SUSPENDED');
    expect(s.notes).toContainEqual(['orgA', 'CUSTOM_DOMAIN_ENTITLEMENT_LOST']);
    expect(s.purged.length).toBeGreaterThan(0);
    const back = await s.svc.rollbackPlan(OPS, st.siteId);
    expect(back.resolved.plan).toBe('PROFESSIONAL');
    expect((await s.repo.getSite(st.siteId))!.entitlement).toMatchObject({ customDomain: 'INCLUDED', graceUntil: null });
    expect((await s.repo.getBinding(act.binding.bindingId))!.state).toBe('SUSPENDED'); // never straight back to ACTIVE
    expect((await s.repo.listAudit(st.siteId, 50)).map((e) => e.event)).toContain('COMMERCIAL_PLAN_ROLLED_BACK');
  });
  it('rollback needs a previous plan and is ops only', async () => {
    const s = setup(); const st = await site(s, A, 'orgA', 'clinic-demo');
    expect(await code(s.svc.rollbackPlan(A, st.siteId))).toBe('FORBIDDEN');
    expect(await code(s.svc.rollbackPlan(OPS, st.siteId))).toBe('NO_PREVIOUS_PLAN');
    await s.svc.applyPlan(OPS, st.siteId, { plan: 'FREE' });
    expect(await code(s.svc.rollbackPlan(OPS, st.siteId))).toBe('NO_PREVIOUS_PLAN');
  });
  it('publication, Marketplace and entitlement stay independent: a plan change never edits publication or marketplace', async () => {
    const s = setup(); const st = await site(s, A, 'orgA', 'clinic-demo');
    await s.domains.setMarketplace(A, st.siteId, 'LISTED');
    await s.svc.applyPlan(OPS, st.siteId, { plan: 'ENTERPRISE', enterpriseTerm: { domains: 3, contractId: 'c-1' } });
    await s.svc.applyPlan(OPS, st.siteId, { plan: 'FREE' });
    expect(await s.repo.getSite(st.siteId)).toMatchObject({ publication: 'PUBLISHED', marketplace: 'LISTED' });
  });
});

describe('V5-E Control Center operator view and scoped actions', () => {
  it('is staff only', async () => {
    const s = setup(); await site(s, A, 'orgA', 'clinic-demo');
    expect(await code(s.svc.overview(A))).toBe('FORBIDDEN');
    expect(() => s.svc.costSheet(A)).toThrow(CommercialError);
    expect(await code(s.svc.operate(A, 'x', 'PAUSE'))).toBe('FORBIDDEN');
  });
  it('lists site, plan, DNS/TLS, expiring certificates, pending actions and cost without keys or nonces', async () => {
    const s = setup(); const st = await site(s, A, 'orgA', 'clinic-demo'); await site(s, B, 'orgB', 'dr-omar');
    await s.svc.applyPlan(OPS, st.siteId, { plan: 'ESSENTIAL', addons: { customDomain: true } });
    await activateCustom(s, A, st.siteId, 'clinic-demo.example.org');
    const pending = await s.domains.connectHost(A, st.siteId, 'www.clinic-demo.example.org');
    const o = await s.svc.overview(OPS);
    expect(o.sites).toHaveLength(2);
    const row = o.sites.find((x) => x.siteId === st.siteId)!;
    expect(row.effectivePlan).toBe('ESSENTIAL');
    expect(row.bindings.map((b) => b.host)).toEqual(expect.arrayContaining([`clinic-demo.${ZONE}`, 'clinic-demo.example.org', 'www.clinic-demo.example.org']));
    const cust = row.bindings.find((b) => b.host === 'clinic-demo.example.org')!;
    expect(cust).toMatchObject({ state: 'ACTIVE', certDaysLeft: 15, certWarn: 30, lastProbeOk: true });
    expect(o.expiringCertificates).toContainEqual({ siteId: st.siteId, host: 'clinic-demo.example.org', daysLeft: 15, warn: 30 });
    expect(row.pendingActions).toContain(`PENDING_PROOF:www.clinic-demo.example.org`);
    expect(row.cost).toMatchObject({ priceBookVersion: 'v1' }); expect(row.cost.marginalMonthly).toBeGreaterThan(0); expect(row.cost.addOnRevenueMonthly).toBe(5);
    const text = JSON.stringify(o);
    expect(text).not.toContain('certRef'); expect(text).not.toContain('c-clinic-demo'); expect(text).not.toContain(pending.challenge.value); expect(text).not.toContain('nonce'); expect(o.priceBook.unknown.length).toBeGreaterThan(0);
  });
  it('organisation filter and paging keep tenants apart', async () => {
    const s = setup(); await site(s, A, 'orgA', 'clinic-demo'); await site(s, B, 'orgB', 'dr-omar');
    expect((await s.svc.overview(OPS, { organizationId: 'orgB' })).sites.map((x) => x.organizationId)).toEqual(['orgB']);
    expect((await s.svc.overview(OPS, { limit: 1 })).next).not.toBeNull();
  });
  it('PAUSE suspends one binding only, RETRY re-checks, ESCALATE audits; unknown binding is not found', async () => {
    const s = setup(); const st = await site(s, A, 'orgA', 'clinic-demo');
    await s.svc.applyPlan(OPS, st.siteId, { plan: 'PROFESSIONAL' });
    const act = await activateCustom(s, A, st.siteId, 'clinic-demo.example.org');
    const inc = (await s.repo.listBindings(st.siteId)).find((b) => b.origin === 'INCLUDED')!;
    expect((await s.svc.operate(OPS, act.binding.bindingId, 'RETRY')).binding).toBe('ACTIVE');
    expect(await s.svc.operate(OPS, act.binding.bindingId, 'ESCALATE', 'looks odd')).toMatchObject({ action: 'ESCALATE' });
    expect((await s.repo.listAudit(st.siteId, 20)).some((e) => e.event === 'ESCALATED')).toBe(true);
    expect((await s.svc.operate(OPS, act.binding.bindingId, 'PAUSE', 'abuse report')).binding).toBe('SUSPENDED');
    expect((await s.repo.getBinding(inc.bindingId))!.state).toBe('ACTIVE');
    expect(await code(s.svc.operate(OPS, 'nope', 'PAUSE'))).toBe('BINDING_NOT_FOUND');
  });
  it('cost sheet carries the 20 scenarios, the founder example and the unknown flags', () => {
    const s = setup(); const c = s.svc.costSheet(OPS);
    expect(c.scenarios).toHaveLength(20); expect(c.founderExample.domains).toBe(72); expect(c.priceBook.unknown).toContain('taxRate');
  });
});

describe('V5-E flag off by default', () => {
  it('the commercial routes refuse while PROVIDER_DOMAINS_ENABLED is not true', async () => {
    const { ProviderEntitlementsGuard } = await import('./entitlements.guard');
    const prev = process.env.PROVIDER_DOMAINS_ENABLED;
    try {
      delete process.env.PROVIDER_DOMAINS_ENABLED; expect(() => new ProviderEntitlementsGuard().canActivate()).toThrow();
      process.env.PROVIDER_DOMAINS_ENABLED = 'false'; expect(() => new ProviderEntitlementsGuard().canActivate()).toThrow();
      process.env.PROVIDER_DOMAINS_ENABLED = 'true'; expect(new ProviderEntitlementsGuard().canActivate()).toBe(true);
    } finally { if (prev === undefined) delete process.env.PROVIDER_DOMAINS_ENABLED; else process.env.PROVIDER_DOMAINS_ENABLED = prev; }
  });
});
