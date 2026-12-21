import { MemoryRegistry } from './memory-registry';
import { INGRESS_HEADERS, cacheKey, safeRedirectQuery, signIngress, verifyIngress } from './resolver-core';
import { DomainError, ProviderDomainsService, approveTransfer, type Actor, type CachePurger, type DnsProbe, type OwnerNotifier, type ProviderDomainsConfig } from './provider-domains.service';
import type { DnsObservation } from './registry-core';

const SECRET = 'ingress-secret-1';
const ZONE = 'test.kiorly.example';
let clockNow = new Date('2026-12-20T10:00:00Z');
const cfg = (o: Partial<ProviderDomainsConfig> = {}): ProviderDomainsConfig => ({
  env: 'test', platformZones: ['kiorly.example', ZONE], includedZone: ZONE, routingTarget: 'sites.edge.example', routingAddresses: ['203.0.113.10'], platformAaaa: [], caaIssuers: ['letsencrypt.org'],
  challengeSecret: 'challenge-secret', ingressSecrets: [SECRET], reservedHosts: new Set(['api.test.kiorly.example', 'kiorly.example', ZONE]), wildcardCertRef: 'wildcard-test', ...o,
});
class FakeDns implements DnsProbe {
  txts = new Map<string, string[]>(); routes = new Map<string, DnsObservation>();
  async txt(n: string) { return this.txts.get(n) ?? []; }
  async routing(h: string) { return this.routes.get(h) ?? { cname: [], a: [], aaaa: [], caa: [] }; }
}
const A: Actor = { sub: 'u-a', organizationIds: ['orgA'], ops: false };
const B: Actor = { sub: 'u-b', organizationIds: ['orgB'], ops: false };
const OPS: Actor = { sub: 'ops1', organizationIds: [], ops: true };

function setup(c: Partial<ProviderDomainsConfig> = {}) {
  clockNow = new Date('2026-12-20T10:00:00Z');
  const repo = new MemoryRegistry(() => clockNow); const dns = new FakeDns();
  const purged: string[][] = []; const notes: Array<[string, string]> = [];
  const purger: CachePurger = { purge: async (t) => { purged.push([...t]); } };
  const notifier: OwnerNotifier = { notify: async (o, e) => { notes.push([o, e]); } };
  const svc = new ProviderDomainsService(repo, cfg(c), dns, purger, notifier, () => clockNow);
  return { repo, dns, svc, purged, notes };
}
const headersFor = (host: string, secret = SECRET, ts = Math.floor(clockNow.getTime() / 1000)) => ({ [INGRESS_HEADERS.host]: host, [INGRESS_HEADERS.id]: 'edge-1', [INGRESS_HEADERS.ts]: String(ts), [INGRESS_HEADERS.sig]: signIngress(secret, host, 'edge-1', ts) });
const code = async (p: Promise<unknown>) => { try { await p; return 'OK'; } catch (e) { return e instanceof DomainError ? e.code : `ERR:${(e as Error).message}`; } };

/** Full wizard for one custom host on one site, ending ACTIVE. */
async function activateCustom(s: ReturnType<typeof setup>, actor: Actor, siteId: string, host: string, observed: DnsObservation) {
  const ins = await s.svc.connectHost(actor, siteId, host);
  s.dns.txts.set(ins.challenge.name, ['v=spf1 -all', ins.challenge.value]);
  expect((await s.svc.checkProof(actor, ins.bindingId)).proof).toBe('VERIFIED');
  s.dns.routes.set(host, observed);
  expect((await s.svc.checkRouting(actor, ins.bindingId)).verdict.ok).toBe(true);
  await s.svc.recordTlsIssued(OPS, ins.bindingId, { certRef: `cert-${host}`, notAfter: '2027-03-01T00:00:00Z' });
  await s.svc.recordProbe(OPS, ins.bindingId, true);
  return { ins, act: await s.svc.activate(actor, ins.bindingId) };
}

describe('D01 / D02 tenant resolution and claims', () => {
  it('provisions an unpublished site: resolves nowhere until published, then to exactly that tenant', async () => {
    const s = setup();
    const { site } = await s.svc.provisionSite(A, { organizationId: 'orgA', market: 'eg', slug: 'clinic-demo' });
    const host = `clinic-demo.${ZONE}`;
    expect(await s.svc.resolve(headersFor(host))).toMatchObject({ kind: 'NOT_SERVED', reason: 'SITE_UNPUBLISHED', httpStatus: 404 });
    await s.svc.setPublication(A, site.siteId, 'PUBLISHED');
    expect(await s.svc.resolve(headersFor(host.toUpperCase() + '.'))).toMatchObject({ kind: 'SERVE', siteId: site.siteId, organizationId: 'orgA', market: 'EG', isCanonical: true, action: 'RENDER', publicationVersion: 2 });
  });
  it('unknown, reserved and untrusted hosts never resolve to anyone', async () => {
    const s = setup();
    const { site } = await s.svc.provisionSite(A, { organizationId: 'orgA', market: 'EG', slug: 'clinic-demo' }); await s.svc.setPublication(A, site.siteId, 'PUBLISHED');
    expect(await s.svc.resolve(headersFor(`nobody.${ZONE}`))).toMatchObject({ kind: 'NOT_SERVED', reason: 'UNKNOWN_HOST' });
    expect(await s.svc.resolve(headersFor(`api.${ZONE}`))).toMatchObject({ kind: 'NOT_SERVED', reason: 'RESERVED_HOST' });
    expect(await s.svc.resolve({ host: `clinic-demo.${ZONE}`, 'x-forwarded-host': `clinic-demo.${ZONE}` })).toMatchObject({ kind: 'NOT_SERVED', reason: 'UNTRUSTED_INGRESS', httpStatus: 421 });
    expect(await s.svc.resolve(headersFor(`clinic-demo.${ZONE}`, 'wrong-secret'))).toMatchObject({ kind: 'NOT_SERVED', reason: 'UNTRUSTED_INGRESS' });
    expect(await s.svc.resolve(headersFor(`clinic-demo.${ZONE}`, SECRET, Math.floor(clockNow.getTime() / 1000) - 600))).toMatchObject({ kind: 'NOT_SERVED', reason: 'UNTRUSTED_INGRESS' });
  });
  it('ingress verification accepts the previous secret during rotation and rejects duplicates of a header', () => {
    const h = headersFor('a.example', 'old-secret');
    expect(verifyIngress(h, ['new-secret', 'old-secret'], clockNow).ok).toBe(true);
    expect(verifyIngress(h, ['new-secret'], clockNow).ok).toBe(false);
    expect(verifyIngress({ ...h, [INGRESS_HEADERS.host]: ['a.example', 'b.example'] }, ['old-secret'], clockNow).ok).toBe(false);
  });
  it('slug conflicts: one winner, deterministic alternates, reserved names, and a repeat provision is idempotent', async () => {
    const s = setup();
    const r = await Promise.allSettled([s.svc.provisionSite(A, { organizationId: 'orgA', market: 'EG', slug: 'clinic-demo' }), s.svc.provisionSite(B, { organizationId: 'orgB', market: 'EG', slug: 'clinic-demo' })]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    const lost = r.find((x) => x.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason).toMatchObject({ code: 'SLUG_TAKEN' }); expect((lost.reason as DomainError).detail?.alternates).toEqual(['clinic-demo-eg', 'clinic-demo-2', 'clinic-demo-3']);
    expect(await code(s.svc.provisionSite(A, { organizationId: 'orgA', market: 'EG', slug: 'admin' }))).toBe('SLUG_INVALID');
    const again = await s.svc.provisionSite(A, { organizationId: 'orgA', market: 'EG', slug: 'clinic-demo' }).catch(() => null);
    const winnerOrg = (r.find((x) => x.status === 'fulfilled') as PromiseFulfilledResult<{ site: { organizationId: string } }>).value.site.organizationId;
    expect(winnerOrg === 'orgA' ? again !== null : again === null).toBe(true);
  });
  it('a tenant cannot provision for, read or modify another tenant: same answer as "does not exist"', async () => {
    const s = setup();
    const { site, binding } = await s.svc.provisionSite(A, { organizationId: 'orgA', market: 'EG', slug: 'clinic-demo' });
    expect(await code(s.svc.provisionSite(B, { organizationId: 'orgA', market: 'EG', slug: 'other-one' }))).toBe('FORBIDDEN');
    expect(await code(s.svc.setPublication(B, site.siteId, 'PUBLISHED'))).toBe('SITE_NOT_FOUND');
    expect(await code(s.svc.connectHost(B, site.siteId, 'clinic-a.example'))).toBe('SITE_NOT_FOUND');
    expect(await code(s.svc.renameSlug(B, site.siteId, 'hijack'))).toBe('SITE_NOT_FOUND');
    expect(await code(s.svc.detach(B, binding.bindingId))).toBe('BINDING_NOT_FOUND');
    expect(await code(s.svc.setPublication(B, 'no-such-site', 'PUBLISHED'))).toBe('SITE_NOT_FOUND');
    expect(await code(s.svc.suspend(A, binding.bindingId, 'x'))).toBe('FORBIDDEN');
    const revoked: Actor = { sub: 'u-gone', organizationIds: [], ops: false };
    expect(await code(s.svc.setPublication(revoked, site.siteId, 'PUBLISHED'))).toBe('SITE_NOT_FOUND');
  });
  it('two tenants claim one custom hostname at once: exactly one holds it', async () => {
    const s = setup();
    const a = await s.svc.provisionSite(A, { organizationId: 'orgA', market: 'EG', slug: 'clinic-a', entitlement: { customDomain: 'ADDON', maxCustomHosts: 2 } });
    const b = await s.svc.provisionSite(B, { organizationId: 'orgB', market: 'EG', slug: 'clinic-b', entitlement: { customDomain: 'ADDON', maxCustomHosts: 2 } });
    const res = await Promise.allSettled([s.svc.connectHost(A, a.site.siteId, 'shared-name.example'), s.svc.connectHost(B, b.site.siteId, 'Shared-Name.Example.')]);
    expect(res.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect((res.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: 'HOST_TAKEN' });
    expect([...s.repo.bindings.values()].filter((x) => x.host === 'shared-name.example')).toHaveLength(1);
  });
});

describe('D03 / D04 custom domain wizard', () => {
  const entitled = { customDomain: 'ADDON' as const, maxCustomHosts: 2 };
  it('walks proof, routing, TLS, probe and explicit activation; the site then serves on the custom host and redirects the alias', async () => {
    const s = setup();
    const { site } = await s.svc.provisionSite(A, { organizationId: 'orgA', market: 'EG', slug: 'clinic-demo', entitlement: entitled });
    await s.svc.setPublication(A, site.siteId, 'PUBLISHED');
    const { act, ins } = await activateCustom(s, A, site.siteId, 'clinic-demo.example', { cname: [], a: ['203.0.113.10'], aaaa: [], caa: [] });
    expect(act.binding.state).toBe('ACTIVE');
    expect(ins.suggestedPair).toEqual(['clinic-demo.example', 'www.clinic-demo.example']); expect(ins.doNotTouch).toContain('MX');
    expect(ins.routing).toMatchObject({ type: 'ALIAS_OR_ADDRESS', note: 'APEX_NEEDS_ALIAS_OR_FLATTENING' });
    // included host is still primary: the custom alias redirects temporarily until switched
    expect(await s.svc.resolve(headersFor('clinic-demo.example'))).toMatchObject({ kind: 'SERVE', action: 'REDIRECT_TEMPORARY', canonicalHost: `clinic-demo.${ZONE}`, indexable: false });
    await s.svc.setPrimary(A, site.siteId, ins.bindingId);
    expect(await s.svc.resolve(headersFor('clinic-demo.example'))).toMatchObject({ kind: 'SERVE', action: 'RENDER', isCanonical: true, siteId: site.siteId });
    expect(await s.svc.resolve(headersFor(`clinic-demo.${ZONE}`))).toMatchObject({ kind: 'SERVE', action: 'REDIRECT_TEMPORARY', canonicalHost: 'clinic-demo.example' });
    expect(s.purged.length).toBeGreaterThan(0); expect(s.purged[s.purged.length - 1]).toEqual(expect.arrayContaining([`site:${site.siteId}`, 'host:clinic-demo.example', `host:clinic-demo.${ZONE}`]));
  });
  it('refuses invalid names, platform names, free plan, host limit and an unconfigured environment', async () => {
    const s = setup();
    const { site } = await s.svc.provisionSite(A, { organizationId: 'orgA', market: 'EG', slug: 'clinic-demo', entitlement: { customDomain: 'ADDON', maxCustomHosts: 1 } });
    for (const h of ['*.example.com', 'http://x.example', '10.0.0.1', 'kiorly.example', 'evil.test.kiorly.example', 'pаypal.example']) expect(await code(s.svc.connectHost(A, site.siteId, h))).toBe('HOST_INVALID');
    await s.svc.connectHost(A, site.siteId, 'one.example');
    expect(await code(s.svc.connectHost(A, site.siteId, 'two.example'))).toBe('CUSTOM_HOST_LIMIT');
    const free = await s.svc.provisionSite(B, { organizationId: 'orgB', market: 'EG', slug: 'free-clinic' });
    expect(await code(s.svc.connectHost(B, free.site.siteId, 'free.example'))).toBe('ENTITLEMENT_REQUIRED');
    const s2 = setup({ routingTarget: null });
    const p = await s2.svc.provisionSite(A, { organizationId: 'orgA', market: 'EG', slug: 'clinic-demo', entitlement: entitled });
    expect(await code(s2.svc.connectHost(A, p.site.siteId, 'x.example'))).toBe('ROUTING_NOT_CONFIGURED');
  });
  it('missing or unrelated TXT keeps it pending with a bounded retry; routing alone never advances; wrong proof of another host fails', async () => {
    const s = setup();
    const { site } = await s.svc.provisionSite(A, { organizationId: 'orgA', market: 'EG', slug: 'clinic-demo', entitlement: entitled });
    const ins = await s.svc.connectHost(A, site.siteId, 'clinic-demo.example');
    s.dns.routes.set('clinic-demo.example', { cname: [], a: ['203.0.113.10'], aaaa: [], caa: [] });
    expect(await code(s.svc.checkRouting(A, ins.bindingId))).toBe('ILLEGAL_TRANSITION');
    s.dns.txts.set(ins.challenge.name, ['v=spf1 include:_spf.example ~all', 'google-site-verification=zzz']);
    const r = await s.svc.checkProof(A, ins.bindingId);
    expect(r.proof).toBe('NOT_FOUND'); expect(r.binding).toMatchObject({ state: 'PENDING_PROOF', lastError: 'TXT_NOT_FOUND', retryCount: 1 }); expect(r.binding.nextRetryAt).not.toBeNull();
    const other = await s.svc.connectHost(A, site.siteId, 'www.clinic-demo.example');
    s.dns.txts.set(ins.challenge.name, [other.challenge.value]);
    expect((await s.svc.checkProof(A, ins.bindingId)).proof).toBe('NOT_FOUND');
  });
  it('an expired challenge returns to REQUESTED and instructions reissue a fresh one', async () => {
    const s = setup();
    const { site } = await s.svc.provisionSite(A, { organizationId: 'orgA', market: 'EG', slug: 'clinic-demo', entitlement: entitled });
    const ins = await s.svc.connectHost(A, site.siteId, 'clinic-demo.example');
    clockNow = new Date(clockNow.getTime() + 80 * 3600e3);
    s.dns.txts.set(ins.challenge.name, [ins.challenge.value]);
    expect((await s.svc.checkProof(A, ins.bindingId)).proof).toBe('EXPIRED');
    const again = await s.svc.instructionsFor(A, ins.bindingId);
    expect(again.challenge.value).not.toBe(ins.challenge.value); expect(again.state).toBe('PENDING_PROOF');
  });
  it('conflicting DNS, apex CNAME, stale AAAA and CAA are reported; the binding stays put with a bounded retry; delayed propagation then succeeds', async () => {
    const s = setup();
    const { site } = await s.svc.provisionSite(A, { organizationId: 'orgA', market: 'EG', slug: 'clinic-demo', entitlement: entitled });
    const ins = await s.svc.connectHost(A, site.siteId, 'clinic-demo.example');
    s.dns.txts.set(ins.challenge.name, [ins.challenge.value]); await s.svc.checkProof(A, ins.bindingId);
    s.dns.routes.set('clinic-demo.example', { cname: ['sites.edge.example'], a: ['198.51.100.7'], aaaa: ['2001:db8::9'], caa: ['issue "other-ca.example"'] });
    const bad = await s.svc.checkRouting(A, ins.bindingId);
    expect(bad.verdict.issues).toEqual(expect.arrayContaining(['CNAME_AT_APEX', 'CONFLICTING_CNAME_AND_ADDRESS', 'CAA_BLOCKS_ISSUER'])); expect(bad.binding.state).toBe('PENDING_ROUTING');
    s.dns.routes.set('clinic-demo.example', { cname: [], a: ['203.0.113.10'], aaaa: ['2001:db8::9'], caa: [] });
    expect((await s.svc.checkRouting(A, ins.bindingId)).verdict.issues).toEqual(['STALE_AAAA']);
    s.dns.routes.set('clinic-demo.example', { cname: [], a: ['203.0.113.10'], aaaa: [], caa: [] });
    expect((await s.svc.checkRouting(A, ins.bindingId)).binding.state).toBe('TLS_PENDING');
  });
  it('activation is refused without a certificate, without a successful probe, and with a stale proof; there is no HTTP fallback state', async () => {
    const s = setup();
    const { site } = await s.svc.provisionSite(A, { organizationId: 'orgA', market: 'EG', slug: 'clinic-demo', entitlement: entitled });
    const ins = await s.svc.connectHost(A, site.siteId, 'www.clinic-demo.example');
    s.dns.txts.set(ins.challenge.name, [ins.challenge.value]); await s.svc.checkProof(A, ins.bindingId);
    s.dns.routes.set('www.clinic-demo.example', { cname: ['sites.edge.example'], a: [], aaaa: [], caa: [] }); await s.svc.checkRouting(A, ins.bindingId);
    expect(await code(s.svc.activate(A, ins.bindingId))).toBe('ACTIVATION_REFUSED');
    expect(await code(s.svc.recordTlsIssued(A, ins.bindingId, { certRef: 'c', notAfter: '2027-03-01T00:00:00Z' }))).toBe('FORBIDDEN');
    await s.svc.recordTlsIssued(OPS, ins.bindingId, { certRef: 'c', notAfter: '2027-03-01T00:00:00Z' });
    await expect(s.svc.activate(A, ins.bindingId)).rejects.toMatchObject({ detail: { reason: 'TLS_PROBE_FAILED' } });
    await s.svc.recordProbe(OPS, ins.bindingId, true);
    clockNow = new Date(clockNow.getTime() + 30 * 3600e3);
    await expect(s.svc.activate(A, ins.bindingId)).rejects.toMatchObject({ detail: { reason: 'PROOF_STALE' } });
    expect((await s.repo.getBinding(ins.bindingId))!.state).toBe('READY');
    expect(await s.svc.resolve(headersFor('www.clinic-demo.example'))).toMatchObject({ kind: 'NOT_SERVED', reason: 'BINDING_NOT_ACTIVE' });
  });
  it('DNS drift degrades an active host, recovery restores it, and a long degradation suspends it', async () => {
    const s = setup();
    const { site } = await s.svc.provisionSite(A, { organizationId: 'orgA', market: 'EG', slug: 'clinic-demo', entitlement: entitled }); await s.svc.setPublication(A, site.siteId, 'PUBLISHED');
    const good = { cname: [], a: ['203.0.113.10'], aaaa: [], caa: [] };
    const { ins } = await activateCustom(s, A, site.siteId, 'clinic-demo.example', good);
    s.dns.routes.set('clinic-demo.example', { cname: [], a: ['198.51.100.7'], aaaa: [], caa: [] });
    expect((await s.svc.recheckActive(OPS, ins.bindingId)).state).toBe('DEGRADED');
    expect(await s.svc.resolve(headersFor('clinic-demo.example'))).toMatchObject({ kind: 'SERVE', degraded: true, indexable: false });
    s.dns.routes.set('clinic-demo.example', good);
    expect((await s.svc.recheckActive(OPS, ins.bindingId)).state).toBe('ACTIVE');
    s.dns.routes.set('clinic-demo.example', { cname: [], a: [], aaaa: [], caa: [] });
    await s.svc.recheckActive(OPS, ins.bindingId);
    let st = 'DEGRADED'; for (let i = 0; i < 14 && st === 'DEGRADED'; i++) st = (await s.svc.recheckActive(OPS, ins.bindingId)).state;
    expect(st).toBe('SUSPENDED');
  });
});

describe('D05 caches, D06 rename and redirects', () => {
  it('cache keys differ for every tenant, host, version, locale and path; purge covers every alias', async () => {
    const base = { host: 'a.example', siteId: 's1', publicationVersion: 1 };
    const k = cacheKey(base, '/', 'en');
    for (const other of [cacheKey({ ...base, host: 'b.example' }, '/', 'en'), cacheKey({ ...base, siteId: 's2' }, '/', 'en'), cacheKey({ ...base, publicationVersion: 2 }, '/', 'en'), cacheKey(base, '/', 'ar'), cacheKey(base, '/team', 'en')]) expect(other).not.toBe(k);
    expect(cacheKey(base, '/', 'EN')).toBe(k);
    expect(() => cacheKey({ ...base, host: 'a\nb' }, '/', 'en')).toThrow();
  });
  it('rename keeps the old slug quarantined for the same site, redirecting temporarily; others cannot take it', async () => {
    const s = setup();
    const { site } = await s.svc.provisionSite(A, { organizationId: 'orgA', market: 'EG', slug: 'clinic-demo' }); await s.svc.setPublication(A, site.siteId, 'PUBLISHED');
    const r = await s.svc.renameSlug(A, site.siteId, 'clinic-demo-cardio');
    expect(r.binding.host).toBe(`clinic-demo-cardio.${ZONE}`); expect(r.purged).toEqual(expect.arrayContaining([`host:clinic-demo-cardio.${ZONE}`]));
    expect(await s.svc.resolve(headersFor(`clinic-demo-cardio.${ZONE}`))).toMatchObject({ kind: 'SERVE', action: 'RENDER', isCanonical: true });
    expect(await s.svc.resolve(headersFor(`clinic-demo.${ZONE}`))).toMatchObject({ kind: 'SERVE', action: 'REDIRECT_TEMPORARY', canonicalHost: `clinic-demo-cardio.${ZONE}`, siteId: site.siteId, indexable: false });
    expect(await code(s.svc.provisionSite(B, { organizationId: 'orgB', market: 'EG', slug: 'clinic-demo' }))).toBe('SLUG_QUARANTINED');
    clockNow = new Date(clockNow.getTime() + 91 * 86400e3);
    expect(await s.svc.resolve(headersFor(`clinic-demo.${ZONE}`))).toMatchObject({ kind: 'NOT_SERVED', reason: 'UNKNOWN_HOST' });
    expect((await s.svc.provisionSite(B, { organizationId: 'orgB', market: 'EG', slug: 'clinic-demo' })).site.organizationId).toBe('orgB');
  });
  it('the same site may take its old slug back during quarantine', async () => {
    const s = setup();
    const { site } = await s.svc.provisionSite(A, { organizationId: 'orgA', market: 'EG', slug: 'clinic-demo' });
    await s.svc.renameSlug(A, site.siteId, 'clinic-demo-2');
    expect((await s.svc.renameSlug(A, site.siteId, 'clinic-demo')).binding.host).toBe(`clinic-demo.${ZONE}`);
  });
  it('redirects never carry claim, payment, session or medical tokens', () => {
    expect(safeRedirectQuery({ utm_source: 'qr', lang: 'ar', token: 'x', claim_token: 'y', payment_intent: 'p', session: 's', access_token: 'a', code: 'c', otp: '1', resultId: 'r', ref: 'print-1' })).toEqual({ utm_source: 'qr', lang: 'ar', ref: 'print-1', resultId: 'r' });
  });
});

describe('independence of domain, publication, entitlement and Marketplace', () => {
  it('Marketplace changes never alter routing, version or purge; direct site works with the listing withdrawn', async () => {
    const s = setup();
    const { site } = await s.svc.provisionSite(A, { organizationId: 'orgA', market: 'EG', slug: 'clinic-demo' }); await s.svc.setPublication(A, site.siteId, 'PUBLISHED');
    const before = await s.svc.resolve(headersFor(`clinic-demo.${ZONE}`)); const nPurge = s.purged.length;
    for (const m of ['ELIGIBLE', 'LISTED', 'WITHDRAWN'] as const) await s.svc.setMarketplace(OPS, site.siteId, m);
    expect(await s.svc.resolve(headersFor(`clinic-demo.${ZONE}`))).toEqual(before); expect(s.purged.length).toBe(nPurge);
  });
  it('unpublish and withdrawal stop serving at once and bump the version; a tenant cannot self-release a platform suspension', async () => {
    const s = setup();
    const { site } = await s.svc.provisionSite(A, { organizationId: 'orgA', market: 'EG', slug: 'clinic-demo' }); await s.svc.setPublication(A, site.siteId, 'PUBLISHED');
    await s.svc.setPublication(OPS, site.siteId, 'SUSPENDED');
    expect(await s.svc.resolve(headersFor(`clinic-demo.${ZONE}`))).toMatchObject({ reason: 'SITE_SUSPENDED' });
    expect(await code(s.svc.setPublication(A, site.siteId, 'PUBLISHED'))).toBe('FORBIDDEN');
    await s.svc.setPublication(OPS, site.siteId, 'PUBLISHED');
    await s.svc.setPublication(A, site.siteId, 'UNPUBLISHED');
    expect(await s.svc.resolve(headersFor(`clinic-demo.${ZONE}`))).toMatchObject({ reason: 'SITE_UNPUBLISHED' });
    expect((await s.repo.getSite(site.siteId))!.publicationVersion).toBe(5);
  });
});

describe('D09 entitlement loss, grace, detach, transfer, quarantine, resume', () => {
  async function liveCustom(s: ReturnType<typeof setup>) {
    const { site } = await s.svc.provisionSite(A, { organizationId: 'orgA', market: 'EG', slug: 'clinic-demo', entitlement: { customDomain: 'ADDON', maxCustomHosts: 2 } }); await s.svc.setPublication(A, site.siteId, 'PUBLISHED');
    const { ins } = await activateCustom(s, A, site.siteId, 'clinic-demo.example', { cname: [], a: ['203.0.113.10'], aaaa: [], caa: [] });
    await s.svc.setPrimary(A, site.siteId, ins.bindingId);
    return { site, bid: ins.bindingId };
  }
  it('losing the add-on suspends custom hosts at once with grace, notifies the owner, the included host keeps serving, and the sweeper detaches after grace', async () => {
    const s = setup(); const { site, bid } = await liveCustom(s);
    expect(await code(s.svc.applyEntitlement(A, site.siteId, { customDomain: 'NONE' }))).toBe('FORBIDDEN');
    const r = await s.svc.applyEntitlement(OPS, site.siteId, { customDomain: 'NONE', maxCustomHosts: 0 });
    expect(r.site.entitlement.graceUntil).not.toBeNull(); expect(s.notes).toContainEqual(['orgA', 'CUSTOM_DOMAIN_ENTITLEMENT_LOST']);
    expect((await s.repo.getBinding(bid))!.state).toBe('SUSPENDED');
    expect(await s.svc.resolve(headersFor('clinic-demo.example'))).toMatchObject({ kind: 'NOT_SERVED' });
    expect(await s.svc.resolve(headersFor(`clinic-demo.${ZONE}`))).toMatchObject({ kind: 'SERVE', siteId: site.siteId });
    expect((await s.svc.sweep()).detached).toEqual([]);
    clockNow = new Date(clockNow.getTime() + 15 * 86400e3);
    expect((await s.svc.sweep()).detached).toEqual([bid]);
    expect((await s.svc.sweep()).detached).toEqual([]);
    const b = (await s.repo.getBinding(bid))!; expect(b.state).toBe('DETACHED'); expect(b.isPrimary).toBe(false);
    expect((await s.repo.listBindings(site.siteId)).find((x) => x.origin === 'INCLUDED')!.isPrimary).toBe(true);
    expect(await s.svc.resolve(headersFor('clinic-demo.example'))).toMatchObject({ reason: 'UNKNOWN_HOST' });
  });
  it('a lapsed entitlement that returns inside grace removes the grace deadline and the sweeper leaves the host alone', async () => {
    const s = setup(); const { site, bid } = await liveCustom(s);
    await s.svc.applyEntitlement(OPS, site.siteId, { state: 'LAPSED' });
    await s.svc.applyEntitlement(OPS, site.siteId, { state: 'ACTIVE' });
    clockNow = new Date(clockNow.getTime() + 20 * 86400e3);
    expect((await s.svc.sweep()).detached).toEqual([]); expect((await s.repo.getBinding(bid))!.state).toBe('SUSPENDED');
  });
  it('resume restarts at fresh proof; the host is not served until the full wizard passes again', async () => {
    const s = setup(); const { site, bid } = await liveCustom(s);
    await s.svc.suspend(OPS, bid, 'abuse report');
    const r = await s.svc.resume(A, bid);
    expect(r).toMatchObject({ state: 'REQUESTED', proofVerifiedAt: null, challenge: null });
    expect(await s.svc.resolve(headersFor('clinic-demo.example'))).toMatchObject({ kind: 'NOT_SERVED' });
    expect(await code(s.svc.activate(A, bid))).toBe('ACTIVATION_REFUSED');
    void site;
  });
  it('detach releases the hostname so a different tenant may claim it, with a fresh challenge', async () => {
    const s = setup(); const { site, bid } = await liveCustom(s);
    const b = await s.svc.provisionSite(B, { organizationId: 'orgB', market: 'EG', slug: 'clinic-b', entitlement: { customDomain: 'ADDON', maxCustomHosts: 1 } });
    expect(await code(s.svc.connectHost(B, b.site.siteId, 'clinic-demo.example'))).toBe('HOST_TAKEN');
    await s.svc.detach(A, bid);
    const ins = await s.svc.connectHost(B, b.site.siteId, 'clinic-demo.example');
    expect(ins.state).toBe('PENDING_PROOF');
    s.dns.txts.set(ins.challenge.name, ['kiorly-verify=copied-from-another-tenant']);
    expect((await s.svc.checkProof(B, ins.bindingId)).proof).toBe('NOT_FOUND');
    void site;
  });
  it('quarantine keeps the hostname held until platform staff release it', async () => {
    const s = setup(); const { bid } = await liveCustom(s);
    const b = await s.svc.provisionSite(B, { organizationId: 'orgB', market: 'EG', slug: 'clinic-b', entitlement: { customDomain: 'ADDON', maxCustomHosts: 1 } });
    await s.svc.quarantine(OPS, bid, 'dispute');
    expect(await code(s.svc.connectHost(B, b.site.siteId, 'clinic-demo.example'))).toBe('HOST_TAKEN');
    expect(await code(s.svc.detach(A, bid))).toBe('ILLEGAL_TRANSITION');
    await s.svc.releaseQuarantine(OPS, bid);
    expect((await s.svc.connectHost(B, b.site.siteId, 'clinic-demo.example')).state).toBe('PENDING_PROOF');
  });
  it('transfer needs platform review and a note; the old site loses the host and keeps its included subdomain; the new site gets a TRANSFER challenge', async () => {
    const s = setup(); const { site, bid } = await liveCustom(s);
    const b = await s.svc.provisionSite(B, { organizationId: 'orgB', market: 'EG', slug: 'clinic-b', entitlement: { customDomain: 'ADDON', maxCustomHosts: 1 } });
    expect(await code(approveTransfer(s.svc, s.repo, A, bid, b.site.siteId, 'please'))).toBe('FORBIDDEN');
    expect(await code(approveTransfer(s.svc, s.repo, OPS, bid, b.site.siteId, ' '))).toBe('FORBIDDEN');
    const ins = await approveTransfer(s.svc, s.repo, OPS, bid, b.site.siteId, 'registrant confirmed by support ticket');
    expect(ins.host).toBe('clinic-demo.example'); expect((await s.repo.getBinding(bid))!.state).toBe('DETACHED');
    expect((s.repo.bindings.get(ins.bindingId)!.challenge)!.operation).toBe('TRANSFER');
    expect(await s.svc.resolve(headersFor(`clinic-demo.${ZONE}`))).toMatchObject({ kind: 'SERVE', siteId: site.siteId });
    expect((await s.svc.auditFor(OPS, site.siteId)).map((a) => a.event)).toContain('TRANSFER_APPROVED');
  });
  it('a stale or concurrent update is rejected, not overwritten', async () => {
    const s = setup(); const { bid } = await liveCustom(s);
    const stale = (await s.repo.getBinding(bid))!;
    await s.repo.updateBinding(bid, stale.version, { lastError: 'x' });
    await expect(s.repo.updateBinding(bid, stale.version, { lastError: 'y' })).rejects.toThrow('version conflict');
  });
});
