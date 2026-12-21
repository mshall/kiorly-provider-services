import { DomainError, ProviderDomainsService, normalizeCustomHost, type Actor, type BindingRecord, type DomainState, type RegistryRepo, type SiteRecord } from '../provider-domains/provider-domains-public';
import { PRICE_BOOK_V1, assumedPrices, founderExample, money, perCustomerEconomics, scenario, scenarioTable, unknownPrices, type PriceBook } from './cost-engine';
import { HOSTNAMES_PER_DOMAIN, MATRIX_VERSION, matrixMayBeApplied, resolvePlan, type PlanInput, type PlanRefusal, type ResolvedPlan } from './plan-matrix';

/** Read-only listing of all sites for the operator view (the V5-A registry port only lists per organisation). Implemented over Prisma in the module, in memory for tests. */
export interface SiteDirectory { listSites(opts: { organizationId?: string; limit: number; afterSiteId?: string }): Promise<SiteRecord[]> }

export type CommercialErrorCode = 'FORBIDDEN' | 'PLAN_REFUSED' | 'MATRIX_NOT_APPROVED_FOR_ENV' | 'NO_PREVIOUS_PLAN' | 'NO_PLAN_SET' | 'ENTITLEMENT_REQUIRED' | 'HOST_INVALID' | 'ACTION_UNKNOWN';
export class CommercialError extends Error { constructor(public readonly code: CommercialErrorCode, message: string, public readonly detail?: Record<string, unknown>) { super(message); } }

const PLAN_SET = 'COMMERCIAL_PLAN_SET';
const PLAN_ROLLED_BACK = 'COMMERCIAL_PLAN_ROLLED_BACK';
export const CERT_EXPIRY_WARN_DAYS = [30, 14, 7] as const;
const DAY = 86_400_000;

interface PlanSnapshot { matrixVersion: string; input: PlanInput; resolved: ResolvedPlan; at: string }
export type OperatorAction = 'PAUSE' | 'RETRY' | 'ESCALATE';

/** What a tenant may see about its own commercial position. No approver, no exception reason, no costs. */
export interface TenantPlanView { siteId: string; plan: string | null; entitlement: SiteRecord['entitlement']; brandingRemoval: boolean; marketplace: SiteRecord['marketplace']; includedWebsite: true; kiorlySubdomain: true; matrixVersion: string | null }

export interface BindingSummary {
  bindingId: string; host: string; origin: BindingRecord['origin']; isPrimary: boolean; state: DomainState; dnsStatus: 'OK' | 'PENDING' | 'ERROR'; tlsState: string; certNotAfter: string | null;
  certDaysLeft: number | null; certWarn: 30 | 14 | 7 | 0 | null; lastProbeAt: string | null; lastProbeOk: boolean | null; lastError: string | null; nextRetryAt: string | null; graceUntil: string | null;
}
export interface SiteSummary {
  siteId: string; organizationId: string; market: string; branchId: string | null; slug: string; publication: SiteRecord['publication']; marketplace: SiteRecord['marketplace'];
  effectivePlan: string | null; entitlement: SiteRecord['entitlement']; bindings: BindingSummary[]; conflicts: string[]; pendingActions: string[];
  cost: { allocatedMonthly: number; marginalMonthly: number; addOnRevenueMonthly: number; contributionMonthly: number; priceBookVersion: string };
}

export class ProviderEntitlementsService {
  constructor(
    private readonly domains: ProviderDomainsService, private readonly repo: RegistryRepo, private readonly dir: SiteDirectory,
    private readonly cfg: { env: string }, private readonly prices: PriceBook = PRICE_BOOK_V1, private readonly clock: () => Date = () => new Date(),
  ) {}

  private requireOps(a: Actor) { if (!a.ops && !a.system) throw new CommercialError('FORBIDDEN', 'platform staff only'); }
  /** Same answer for "no such site" and "someone else's site". */
  private async siteFor(a: Actor, siteId: string): Promise<SiteRecord> {
    const s = await this.repo.getSite(siteId);
    if (!s || !(a.ops || a.system || a.organizationIds.includes(s.organizationId))) throw new DomainError('SITE_NOT_FOUND', 'site not found');
    return s;
  }
  private async snapshots(siteId: string): Promise<Array<{ snap: PlanSnapshot; rolledBack: boolean }>> {
    const audit = await this.repo.listAudit(siteId, 500); // newest first
    const out: Array<{ snap: PlanSnapshot; rolledBack: boolean }> = [];
    for (const e of audit) if (e.event === PLAN_SET && e.detail) out.push({ snap: e.detail as unknown as PlanSnapshot, rolledBack: false });
    return out;
  }

  // ───────────── plan application (ops only) ─────────────
  /** Resolve a plan choice and apply it through the registry's one entitlement method (grace, suspension and purge rules stay there). */
  async applyPlan(actor: Actor, siteId: string, input: PlanInput): Promise<{ resolved: ResolvedPlan; site: SiteRecord; purged: string[] }> {
    this.requireOps(actor);
    if (!matrixMayBeApplied(this.cfg.env)) throw new CommercialError('MATRIX_NOT_APPROVED_FOR_ENV', 'the proposed plan matrix is applied in isolated TEST only', { env: this.cfg.env });
    await this.siteFor(actor, siteId);
    const r = resolvePlan(input, this.clock());
    if (!r.ok) throw new CommercialError('PLAN_REFUSED', 'plan input refused', { refusals: r.refusals as PlanRefusal[] });
    const { site, purged } = await this.domains.applyEntitlement(actor, siteId, r.value.entitlement);
    await this.repo.addAudit({ siteId, event: PLAN_SET, actor: actor.sub, detail: { matrixVersion: MATRIX_VERSION, input, resolved: r.value, at: this.clock().toISOString() } as unknown as Record<string, unknown> });
    return { resolved: r.value, site, purged };
  }

  /** Re-applies the plan before the current one. Never touches publication, bindings' proof or Marketplace; the registry handles grace on the entitlement change. */
  async rollbackPlan(actor: Actor, siteId: string): Promise<{ resolved: ResolvedPlan; site: SiteRecord }> {
    this.requireOps(actor);
    await this.siteFor(actor, siteId);
    const snaps = await this.snapshots(siteId);
    const previous = snaps[1];
    if (!previous) throw new CommercialError('NO_PREVIOUS_PLAN', 'there is no earlier plan to roll back to');
    const r = resolvePlan(previous.snap.input, this.clock());
    if (!r.ok) throw new CommercialError('PLAN_REFUSED', 'the earlier plan no longer resolves', { refusals: r.refusals });
    const { site } = await this.domains.applyEntitlement(actor, siteId, r.value.entitlement);
    await this.repo.addAudit({ siteId, event: PLAN_SET, actor: actor.sub, detail: { matrixVersion: MATRIX_VERSION, input: previous.snap.input, resolved: r.value, at: this.clock().toISOString() } as unknown as Record<string, unknown> });
    await this.repo.addAudit({ siteId, event: PLAN_ROLLED_BACK, actor: actor.sub, detail: { restoredPlan: previous.snap.input.plan } });
    return { resolved: r.value, site };
  }

  // ───────────── reads ─────────────
  async planFor(actor: Actor, siteId: string): Promise<TenantPlanView> {
    const site = await this.siteFor(actor, siteId);
    const last = (await this.snapshots(siteId))[0]?.snap;
    return { siteId, plan: last?.input.plan ?? null, entitlement: site.entitlement, brandingRemoval: last?.resolved.brandingRemoval ?? false, marketplace: site.marketplace, includedWebsite: true, kiorlySubdomain: true, matrixVersion: last?.matrixVersion ?? null };
  }

  /** "Show the exact hostnames and charge implications before enabling apex and www." Preview only; nothing is claimed or charged. */
  async previewCustomDomain(actor: Actor, siteId: string, domainInput: string, zones: readonly string[], env: 'local' | 'test' | 'pilot' | 'prod' = 'test') {
    const site = await this.siteFor(actor, siteId);
    const n = normalizeCustomHost(domainInput, { platformZones: zones, allowFixtureTlds: env === 'local' || env === 'test' });
    if (!n.ok) throw new CommercialError('HOST_INVALID', 'hostname refused', { reason: n.reason });
    if (site.entitlement.customDomain === 'NONE' || site.entitlement.state === 'LAPSED') throw new CommercialError('ENTITLEMENT_REQUIRED', 'custom domains are not part of this plan');
    const base = n.kind === 'WWW' ? n.registrable : n.host;
    const hostnames = n.kind === 'SUBDOMAIN' ? [n.host] : [base, `www.${base}`];
    const live = (await this.repo.listBindings(siteId)).filter((b) => b.origin === 'CUSTOM' && b.state !== 'DETACHED').length;
    const last = (await this.snapshots(siteId))[0]?.snap;
    const withinPlan = live + hostnames.length <= site.entitlement.maxCustomHosts;
    const addonMonthly = last?.input.plan === 'ESSENTIAL' ? this.prices.addOns.customDomainEssentialMonth : 0;
    return {
      hostnames, bothNotRequired: true, withinPlan, remainingHostnames: Math.max(0, site.entitlement.maxCustomHosts - live),
      charges: { addOnMonthlyUsd: addonMonthly, currency: 'USD', priceBookVersion: this.prices.version, status: 'PROPOSED_TEST_ONLY', note: 'the provider buys and renews the domain name at their registrar; Kiorly does not sell names here' },
    };
  }

  // ───────────── operator view ─────────────
  async overview(actor: Actor, opts: { organizationId?: string; limit?: number; afterSiteId?: string } = {}) {
    this.requireOps(actor);
    const sites = await this.dir.listSites({ organizationId: opts.organizationId, limit: Math.min(200, opts.limit ?? 50), afterSiteId: opts.afterSiteId });
    const now = this.clock();
    const totalProviders = Math.max(1, sites.length);
    const adopters = sites.filter((s) => s.entitlement.customDomain !== 'NONE' && s.entitlement.state !== 'LAPSED').length;
    const fleet = scenario(this.prices, totalProviders, adopters / totalProviders, HOSTNAMES_PER_DOMAIN);
    const summaries: SiteSummary[] = [];
    const hostOwners = new Map<string, Set<string>>();
    const perSite: Array<{ site: SiteRecord; bindings: BindingRecord[] }> = [];
    for (const site of sites) {
      const bindings = await this.repo.listBindings(site.siteId);
      perSite.push({ site, bindings });
      for (const b of bindings) if (b.state !== 'DETACHED') (hostOwners.get(b.host) ?? hostOwners.set(b.host, new Set()).get(b.host)!).add(site.siteId);
    }
    for (const { site, bindings } of perSite) {
      const last = (await this.snapshots(site.siteId))[0]?.snap;
      const customLive = bindings.filter((b) => b.origin === 'CUSTOM' && b.state !== 'DETACHED');
      const plan = last?.input.plan ?? null;
      const econ = customLive.length
        ? perCustomerEconomics(this.prices, { tenantsNow: adopters, plan: plan === 'ESSENTIAL' || plan === 'ENTERPRISE' ? plan : 'PROFESSIONAL', domains: Math.ceil(customLive.length / HOSTNAMES_PER_DOMAIN), hostnames: customLive.length })
        : { marginal: 0, revenue: 0, contribution: 0 };
      const bs: BindingSummary[] = bindings.filter((b) => b.state !== 'DETACHED').map((b) => {
        const daysLeft = b.tls.notAfter ? Math.floor((Date.parse(b.tls.notAfter) - now.getTime()) / DAY) : null;
        const warn = daysLeft === null ? null : daysLeft <= 7 ? 7 : daysLeft <= 14 ? 14 : daysLeft <= 30 ? 30 : 0;
        return {
          bindingId: b.bindingId, host: b.host, origin: b.origin, isPrimary: b.isPrimary, state: b.state,
          dnsStatus: b.lastError ? 'ERROR' : b.state === 'ACTIVE' || b.state === 'READY' || b.state === 'TLS_PENDING' ? 'OK' : 'PENDING',
          tlsState: b.tls.state, certNotAfter: b.tls.notAfter, certDaysLeft: daysLeft, certWarn: warn as BindingSummary['certWarn'], lastProbeAt: b.tls.lastProbeAt, lastProbeOk: b.tls.lastProbeOk,
          lastError: b.lastError, nextRetryAt: b.nextRetryAt, graceUntil: b.graceUntil,
        };
      });
      const conflicts = bindings.filter((b) => b.state !== 'DETACHED' && (hostOwners.get(b.host)?.size ?? 0) > 1).map((b) => `HOST_HELD_BY_SEVERAL_SITES:${b.host}`);
      const pending = [
        ...bindings.filter((b) => ['REQUESTED', 'PENDING_PROOF', 'PENDING_ROUTING', 'TLS_PENDING', 'READY'].includes(b.state)).map((b) => `${b.state}:${b.host}`),
        ...(site.entitlement.state === 'GRACE' || site.entitlement.graceUntil ? [`ENTITLEMENT_GRACE_UNTIL:${site.entitlement.graceUntil}`] : []),
      ];
      summaries.push({
        siteId: site.siteId, organizationId: site.organizationId, market: site.market, branchId: site.branchId, slug: site.slug, publication: site.publication, marketplace: site.marketplace,
        effectivePlan: plan, entitlement: site.entitlement, bindings: bs, conflicts, pendingActions: pending,
        cost: { allocatedMonthly: money(fleet.total / totalProviders), marginalMonthly: econ.marginal, addOnRevenueMonthly: econ.revenue, contributionMonthly: econ.contribution, priceBookVersion: this.prices.version },
      });
    }
    return {
      sites: summaries, next: sites.length === Math.min(200, opts.limit ?? 50) ? sites[sites.length - 1]?.siteId ?? null : null,
      expiringCertificates: summaries.flatMap((s) => s.bindings.filter((b) => b.certWarn).map((b) => ({ siteId: s.siteId, host: b.host, daysLeft: b.certDaysLeft, warn: b.certWarn }))),
      fleet: { providers: totalProviders, customAdopters: adopters, monthlyTotal: money(fleet.total), note: 'allocated cost is the shared fleet total divided by sites listed; shared traffic is counted once' },
      priceBook: { version: this.prices.version, asOf: this.prices.asOf, unknown: unknownPrices(this.prices), assumed: assumedPrices(this.prices) },
    };
  }

  /** Cost sheet: scenarios, the founder example and the flags. Hosting is never labelled free. */
  costSheet(actor: Actor) {
    this.requireOps(actor);
    return { priceBook: { version: this.prices.version, asOf: this.prices.asOf, currency: this.prices.currency, unknown: unknownPrices(this.prices), assumed: assumedPrices(this.prices) }, scenarios: scenarioTable(this.prices).map((s) => ({ ...s, total: money(s.total), perProvider: money(s.perProvider), addOnRevenue: money(s.addOnRevenue), contribution: money(s.contribution) })), founderExample: founderExample(this.prices) };
  }

  // ───────────── scoped operator actions (no patient data, no key material) ─────────────
  async operate(actor: Actor, bindingId: string, action: OperatorAction, note = ''): Promise<{ binding: BindingSummary['state']; action: OperatorAction }> {
    this.requireOps(actor);
    const b = await this.repo.getBinding(bindingId);
    if (!b) throw new DomainError('BINDING_NOT_FOUND', 'binding not found');
    if (action === 'PAUSE') { const r = await this.domains.suspend(actor, bindingId, note || 'OPS_PAUSE'); return { binding: r.state, action }; }
    if (action === 'RETRY') {
      if (b.state === 'PENDING_PROOF') { const r = await this.domains.checkProof(actor, bindingId); return { binding: r.binding.state, action }; }
      if ((b.state === 'ACTIVE' || b.state === 'DEGRADED') && b.origin === 'CUSTOM') return { binding: (await this.domains.recheckActive(actor, bindingId)).state, action };
      if (b.state === 'PENDING_ROUTING') return { binding: (await this.domains.checkRouting(actor, bindingId)).binding.state, action };
      return { binding: b.state, action }; // nothing to re-check in this state: reported, not an error
    }
    if (action === 'ESCALATE') { await this.repo.addAudit({ siteId: b.siteId, bindingId, host: b.host, event: 'ESCALATED', actor: actor.sub, detail: { note: note.slice(0, 500) } }); return { binding: b.state, action }; }
    throw new CommercialError('ACTION_UNKNOWN', 'unknown action');
  }
}
