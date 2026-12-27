import { MemoryRegistry, ProviderDomainsService, type Actor, type ProviderDomainsConfig, type RegistryRepo, type SiteRecord } from '../provider-domains/provider-domains-public';
import { OPERATIONS, type Operation, type OperationMap, type Quote, type RequestAck, type StatusView, type VerticalAdapter } from './adapter-contract';
import { ProviderDomainsRegistryGateway } from './registry-gateway';
import { ProviderSitesService, type AccessPort, type ContextPort } from './provider-sites.service';
import { MemorySitesRepo } from './memory-sites-repo';
import { MODULE_REGISTRY, PRODUCTS, type ProductKey, type PublishContext, type SiteModel } from './site-model';
import type { SiteActor, SiteRole, SitePolicy } from './revision-core';
import type { SitesRepo } from './sites.port';

/** Synthetic fixtures for the engine and for lanes V6-C..I. Fictional providers only; no real data. */
/** Fixture-only key material, assembled at runtime so no secret-looking literal sits in the repo. */
const fx = (tag: string): string => ['fixture', tag, 'v1'].join('.');
export const FIXTURE_PREVIEW_KEY = fx('preview');
export const TEST_ZONE = 'test.kiorly.example';
export const domainsConfig = (o: Partial<ProviderDomainsConfig> = {}): ProviderDomainsConfig => ({
  env: 'test', platformZones: ['kiorly.example', TEST_ZONE], includedZone: TEST_ZONE, routingTarget: 'sites.edge.example', routingAddresses: ['203.0.113.10'], platformAaaa: [], caaIssuers: ['letsencrypt.org'],
  challengeSecret: fx('challenge'), ingressSecrets: [fx('ingress')], reservedHosts: new Set([TEST_ZONE]), wildcardCertRef: 'wildcard-test', ...o,
});
export const ALL_MODULES = new Set(Object.keys(MODULE_REGISTRY));

/** Mutable context/access doubles so tests can revoke entitlements, consent and roles mid-flight. */
export class FixtureWorld implements ContextPort, AccessPort {
  entitled = new Set<string>(ALL_MODULES);
  consented = new Set<string>(['media-logo-1', 'media-team-1']);
  prerequisites: Array<{ code: string; fixLink: string }> = [];
  roles = new Map<string, readonly SiteRole[] | null>();
  contextCalls = 0;
  /** V6 B15: nobody is approved until a test says so. */
  approvedPractitioners = new Set<string>();
  async publishContext(_s: SiteRecord, _m: SiteModel): Promise<PublishContext> { this.contextCalls++; return { entitledModules: new Set(this.entitled), consentedMedia: new Set(this.consented), prerequisites: [...this.prerequisites], approvedPractitioners: new Set(this.approvedPractitioners) }; }
  async currentRoles(sub: string): Promise<readonly SiteRole[] | null> { return this.roles.has(sub) ? this.roles.get(sub)! : []; }
  grant(sub: string, roles: readonly SiteRole[] | null) { this.roles.set(sub, roles); }
}
export const actorOf = (sub: string, orgs: string[], roles: SiteRole[], branchIds?: string[]): SiteActor => ({ sub, organizationIds: orgs, roles, ...(branchIds ? { branchIds } : {}) });

export async function buildEngine(o: { repo?: SitesRepo; registry?: RegistryRepo; policy?: SitePolicy; clock?: () => Date } = {}) {
  const clock = o.clock ?? (() => new Date('2026-12-21T10:00:00Z'));
  const registryRepo = o.registry ?? new MemoryRegistry(clock);
  const purged: string[][] = [];
  const domains = new ProviderDomainsService(registryRepo, domainsConfig(), { txt: async () => [], routing: async () => ({ cname: [], a: [], aaaa: [], caa: [] }) }, { purge: async (t) => { purged.push([...t]); } }, { notify: async () => undefined }, clock);
  const world = new FixtureWorld();
  const repo = o.repo ?? new MemorySitesRepo(clock);
  const svc = new ProviderSitesService(repo, new ProviderDomainsRegistryGateway(domains, registryRepo), world, world, { previewSecrets: [FIXTURE_PREVIEW_KEY], ...(o.policy ? { policyFor: () => o.policy! } : {}) }, clock);
  const OWNER: Actor = { sub: 'u-owner', organizationIds: ['orgA'], ops: false };
  const provision = async (slug = 'dr-sample', org = 'orgA', branchId: string | null = null) => (await domains.provisionSite({ sub: `u-${org}`, organizationIds: [org], ops: false }, { organizationId: org, market: 'EG', branchId, slug })).site;
  return { svc, domains, world, repo, registryRepo, purged, provision, OWNER };
}

// ───────────── fake adapters + conformance ─────────────
const quote = (q?: Partial<Quote>): Quote => ({ quoteId: 'q-1', total: { amountMinor: 50000, currency: 'EGP' }, mandatoryFees: [{ code: 'FEE', amount: { amountMinor: 2000, currency: 'EGP' } }], durationMinutes: 30, validUntil: '2026-12-21T11:00:00Z', estimate: false, cancellationTerms: 'free until 24h before', ...q });
export function fakeAdapter(product: ProductKey, unsupported: Partial<Record<Operation, string>> = {}): VerticalAdapter & { calls: string[] } {
  const calls: string[] = [];
  const ops = Object.fromEntries(OPERATIONS.map((op) => [op, unsupported[op] ? { support: 'UNSUPPORTED', reason: unsupported[op]! } : { support: 'SUPPORTED' }])) as OperationMap;
  const ack = (state: RequestAck['state'] = 'RECEIVED'): RequestAck => ({ requestId: `req-${product}-1`, correlationId: 'corr', state, expectedResponse: 'within 1 hour', paymentRequired: false, reservationExpiresAt: null });
  const status = (): StatusView => ({ requestId: `req-${product}-1`, request: 'RECEIVED', payment: 'NOT_REQUIRED', fulfillment: 'NOT_STARTED', release: 'NOT_RELEASED', updatedAt: '2026-12-21T10:00:00Z' });
  const a: VerticalAdapter & { calls: string[] } = {
    calls, product, contractVersion: 'v1', operations: ops,
    ...(!unsupported.PUBLIC_CATALOG && { catalog: async () => { calls.push('catalog'); return { items: [], nextCursor: null }; } }),
    ...(!unsupported.SERVICE_DETAIL && { serviceDetail: async () => { calls.push('serviceDetail'); return {}; } }),
    ...(!unsupported.AVAILABLE_RESOURCES && { resources: async () => { calls.push('resources'); return { options: [], emptyReason: 'NO_AVAILABILITY' as const }; } }),
    ...(!unsupported.QUOTE && { quote: async () => { calls.push('quote'); return quote(); } }),
    ...(!unsupported.REQUEST && { request: async () => { calls.push('request'); return ack(); } }),
    ...(!unsupported.CONFIRM && { confirm: async () => { calls.push('confirm'); return ack('CONFIRMED'); } }),
    ...(!unsupported.STATUS && { status: async () => { calls.push('status'); return status(); } }),
    ...(!unsupported.CANCEL && { cancel: async () => { calls.push('cancel'); return status(); } }),
    ...(!unsupported.FULFILLMENT && { fulfillment: async () => { calls.push('fulfillment'); return status(); } }),
    ...(!unsupported.PAYMENT_REFERENCE && { paymentReference: async () => { calls.push('paymentReference'); return { reference: 'pay-ref-1', expiresAt: '2026-12-21T11:00:00Z', provider: 'test-sink' }; } }),
    ...(!unsupported.PORTAL_HANDOFF && { portalHandoff: async (c) => { calls.push('portalHandoff'); return { url: 'https://app.test.kiorly.example/handoff/opaque', expiresAt: '2026-12-21T10:05:00Z', audience: { siteId: c.siteId, branchId: c.branchId } }; } }),
  };
  return a;
}
export const ALL_PRODUCTS = PRODUCTS;
