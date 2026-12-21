/**
 * PROVIDER DOMAINS V5-E: cost sheet engine behind the operator view (V5 section 07). Pure. Port of the V5-D model (`_docs/provider-domains/cost-model/model.mjs`, prices v1)
 * so the numbers can be shown, per customer, in the Control Center. Prices are a versioned, editable PriceBook; UNKNOWN prices are modelled as 0 and reported, never hidden.
 * Hosting is never labelled free. Shared traffic is computed once for the fleet (no double counting); a custom domain adds only its marginal lines.
 */
export type PriceStatus = 'VERIFIED' | 'ASSUMPTION' | 'UNKNOWN';
export interface PriceBook {
  version: string; asOf: string; currency: 'USD';
  prices: Record<string, { value: number; status: PriceStatus; note?: string }>;
  traffic: { pageViewsPerProviderMonth: number; requestsPerPageView: number; mbPerPageView: number };
  addOns: { customDomainEssentialMonth: number; extraHostnameMonth: number; includedHostnames: number; tierMix: { essential: number; professional: number; enterprise: number } };
}
const v = (value: number, status: PriceStatus, note?: string) => ({ value, status, ...(note ? { note } : {}) });
export const PRICE_BOOK_V1: PriceBook = {
  version: 'v1', asOf: '2026-12-18', currency: 'USD',
  prices: {
    cloudfrontTenantsFree: v(10, 'VERIFIED'), cloudfrontTenants11to200Fee: v(20, 'VERIFIED'), cloudfrontTenantOver200: v(0.1, 'VERIFIED'), cloudfrontManagedCertFee: v(0, 'UNKNOWN', 'not published'),
    cloudfrontEgressFreeGbMonth: v(1024, 'VERIFIED'), cloudfrontEgressPerGbEgyptMiddleEast: v(0.11, 'VERIFIED'), cloudfrontHttpsPer10k: v(0.012, 'VERIFIED'), cloudfrontFreeRequestsMonth: v(10_000_000, 'VERIFIED'),
    cloudfrontFunctionPerMillion: v(0.1, 'VERIFIED'), route53HostedZoneMonth: v(0.5, 'ASSUMPTION'), route53PerMillionQueries: v(0.4, 'ASSUMPTION'), domainRegistrationYear: v(11.81, 'ASSUMPTION', 'only if Kiorly ever pays; providers buy their own names'),
    rendererBaseMonth: v(60, 'ASSUMPTION'), rendererPer1000ProvidersMonth: v(25, 'ASSUMPTION'), logsMonitoringBaseMonth: v(15, 'ASSUMPTION'), logsMonitoringPer1000ProvidersMonth: v(5, 'ASSUMPTION'),
    supportMinutesPerCustomDomainMonth: v(6, 'ASSUMPTION'), supportCostPerHour: v(20, 'ASSUMPTION'), taxRate: v(0, 'UNKNOWN', 'depends on the billing entity'), huaweiCairoDedicatedElbMonth: v(0, 'UNKNOWN', 'no published Cairo rate'),
  },
  traffic: { pageViewsPerProviderMonth: 3000, requestsPerPageView: 12, mbPerPageView: 0.9 },
  addOns: { customDomainEssentialMonth: 5, extraHostnameMonth: 0.1, includedHostnames: 100, tierMix: { essential: 0.3, professional: 0.25, enterprise: 0.05 } },
};

export const unknownPrices = (b: PriceBook): string[] => Object.entries(b.prices).filter(([, p]) => p.status === 'UNKNOWN').map(([k]) => k);
export const assumedPrices = (b: PriceBook): string[] => Object.entries(b.prices).filter(([, p]) => p.status === 'ASSUMPTION').map(([k]) => k);
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const money = round2;

function tenantFee(b: PriceBook, n: number): number {
  const p = (k: string) => b.prices[k]!.value;
  if (n <= p('cloudfrontTenantsFree')) return 0;
  if (n <= 200) return p('cloudfrontTenants11to200Fee');
  return p('cloudfrontTenants11to200Fee') + p('cloudfrontTenantOver200') * (n - 200);
}

export interface Scenario {
  providers: number; adoption: number; hostsPerDomain: number; adopters: number; hostnames: number; tenants: number; edgeGb: number;
  fees: Record<'tenants' | 'egress' | 'requests' | 'functions' | 'dns' | 'tls' | 'compute' | 'logsMonitoring' | 'support' | 'registration', number>;
  total: number; perProvider: number; addOnRevenue: number; contribution: number;
}
export function scenario(b: PriceBook, providers: number, adoption: number, hostsPerDomain: number, kiorlyPaysNames = false): Scenario {
  const p = (k: string) => b.prices[k]!.value;
  const adopters = Math.round(providers * adoption);
  const hostnames = adopters * hostsPerDomain;
  const tenants = 1 + adopters;
  const pv = providers * b.traffic.pageViewsPerProviderMonth;
  const gb = (pv * b.traffic.mbPerPageView) / 1024;
  const requests = pv * b.traffic.requestsPerPageView;
  const fees = {
    tenants: tenantFee(b, tenants),
    egress: Math.max(0, gb - p('cloudfrontEgressFreeGbMonth')) * p('cloudfrontEgressPerGbEgyptMiddleEast'),
    requests: (Math.max(0, requests - p('cloudfrontFreeRequestsMonth')) / 10000) * p('cloudfrontHttpsPer10k'),
    functions: (requests / 1e6) * p('cloudfrontFunctionPerMillion'),
    dns: p('route53HostedZoneMonth') + (requests / 1e6) * 0.1 * p('route53PerMillionQueries'),
    tls: p('cloudfrontManagedCertFee'),
    compute: p('rendererBaseMonth') + (providers / 1000) * p('rendererPer1000ProvidersMonth'),
    logsMonitoring: p('logsMonitoringBaseMonth') + (providers / 1000) * p('logsMonitoringPer1000ProvidersMonth'),
    support: adopters * (p('supportMinutesPerCustomDomainMonth') / 60) * p('supportCostPerHour'),
    registration: kiorlyPaysNames ? (adopters * p('domainRegistrationYear')) / 12 : 0,
  };
  const subtotal = Object.values(fees).reduce((x, y) => x + y, 0);
  const total = subtotal * (1 + p('taxRate'));
  const mix = b.addOns.tierMix; const eligible = mix.essential + mix.professional + mix.enterprise;
  const addOnRevenue = adopters * (mix.essential / eligible) * b.addOns.customDomainEssentialMonth + Math.max(0, hostnames - b.addOns.includedHostnames) * b.addOns.extraHostnameMonth;
  return { providers, adoption, hostsPerDomain, adopters, hostnames, tenants, edgeGb: Math.round(gb), fees, total, perProvider: total / providers, addOnRevenue, contribution: addOnRevenue - total };
}

export const SCENARIO_PROVIDERS = [100, 360, 1000, 10000] as const;
export const SCENARIO_ADOPTION = [0, 0.2, 1] as const;
export function scenarioTable(b: PriceBook): Scenario[] {
  const out: Scenario[] = [];
  for (const n of SCENARIO_PROVIDERS) for (const ad of SCENARIO_ADOPTION) for (const h of [1, 2]) { if (ad === 0 && h === 2) continue; out.push(scenario(b, n, ad, h)); }
  return out;
}

/** The founder's worked example, computed from the price book so a price edit shows up here. */
export function founderExample(b: PriceBook) {
  const s = scenario(b, 360, 0.2, 2);
  const extra = (hostnames: number) => round2(Math.max(0, hostnames - b.addOns.includedHostnames) * b.addOns.extraHostnameMonth);
  const reg = b.prices.domainRegistrationYear!.value;
  return { domains: s.adopters, hostnamesWithWww: s.hostnames, extraHostnameFee72: extra(72), extraHostnameFee144: extra(144), registrationPerYear72IfKiorlyPays: round2(72 * reg), registrationPerMonthIfKiorlyPays: round2((72 * reg) / 12), registrationPrice: reg };
}

/** What one extra custom-domain customer costs and earns, for break-even. Fleet traffic is NOT included (it exists with or without the add-on). */
export function perCustomerEconomics(b: PriceBook, opts: { tenantsNow: number; plan: 'ESSENTIAL' | 'PROFESSIONAL' | 'ENTERPRISE'; domains: number; hostnames: number; kiorlyPaysNames?: boolean }) {
  const p = (k: string) => b.prices[k]!.value;
  const support = opts.domains * (p('supportMinutesPerCustomDomainMonth') / 60) * p('supportCostPerHour');
  const tenant = tenantFee(b, opts.tenantsNow + 1) - tenantFee(b, opts.tenantsNow);
  const registration = opts.kiorlyPaysNames ? (opts.domains * p('domainRegistrationYear')) / 12 : 0;
  const marginal = (support + tenant + registration) * (1 + p('taxRate'));
  const revenue = (opts.plan === 'ESSENTIAL' ? opts.domains * b.addOns.customDomainEssentialMonth : 0) + Math.max(0, opts.hostnames - b.addOns.includedHostnames) * b.addOns.extraHostnameMonth;
  return { marginal: round2(marginal), revenue: round2(revenue), contribution: round2(revenue - marginal), breakEvenMonthlyPrice: round2(marginal), lines: { support: round2(support), tenant: round2(tenant), registration: round2(registration) } };
}
