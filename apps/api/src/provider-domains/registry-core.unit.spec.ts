import {
  DOMAIN_STATES, FRESH_PROOF_MS, NO_TLS, TRANSITIONS, activationGuard, evaluateRouting, newChallenge, nextRetryAt, proofValue, transition, verifyProof,
  type BindingRecord, type SiteRecord,
} from './registry-core';

const now = new Date('2026-12-20T10:00:00Z');
const site: SiteRecord = { siteId: 's1', organizationId: 'org1', market: 'EG', branchId: null, slug: 'clinic-demo', publication: 'PUBLISHED', publicationVersion: 3, entitlement: { state: 'ACTIVE', customDomain: 'ADDON', maxCustomHosts: 2, graceUntil: null }, marketplace: 'NONE', createdAt: now.toISOString(), updatedAt: now.toISOString() };
const binding = (o: Partial<BindingRecord> = {}): BindingRecord => ({
  bindingId: 'b1', siteId: 's1', host: 'clinic-demo.example', origin: 'CUSTOM', hostKind: 'APEX', isPrimary: false, state: 'READY', dnsTarget: 'sites.edge.example', challenge: null, proofVerifiedAt: now.toISOString(), lastCheckAt: null, nextRetryAt: null, retryCount: 0, lastError: null,
  tls: { ...NO_TLS, state: 'ISSUED', certRef: 'cert-1', notAfter: '2027-03-01T00:00:00Z', lastProbeOk: true }, activatedAt: null, detachedAt: null, graceUntil: null, version: 1, createdAt: now.toISOString(), updatedAt: now.toISOString(), ...o,
});

describe('lifecycle state machine', () => {
  it('has every state and the happy path is the only way to ACTIVE', () => {
    expect(DOMAIN_STATES).toHaveLength(10);
    let s = 'REQUESTED' as (typeof DOMAIN_STATES)[number];
    for (const e of ['ISSUE_CHALLENGE', 'PROOF_VERIFIED', 'ROUTING_OK', 'TLS_ISSUED', 'ACTIVATE'] as const) { const t = transition(s, e); expect(t.ok).toBe(true); if (t.ok) s = t.to; }
    expect(s).toBe('ACTIVE');
    for (const from of DOMAIN_STATES) if (from !== 'READY') expect(transition(from, 'ACTIVATE').ok).toBe(false);
  });
  it('resume never goes back to ACTIVE; detached and quarantined are terminal for everything but release', () => {
    expect(TRANSITIONS.RESUME.to).toBe('REQUESTED');
    for (const e of Object.keys(TRANSITIONS) as Array<keyof typeof TRANSITIONS>) { if (e !== 'RELEASE_QUARANTINE') expect(transition('QUARANTINED', e).ok).toBe(false); expect(transition('DETACHED', e).ok).toBe(false); }
    expect(transition('QUARANTINED', 'RELEASE_QUARANTINE')).toEqual({ ok: true, to: 'DETACHED' });
  });
});

describe('ownership challenge', () => {
  const secret = 'unit-secret';
  const mk = () => { const c = newChallenge('CONNECT', 'test', now); const v = proofValue(secret, { organizationId: 'org1', siteId: 's1', host: 'clinic-demo.example', operation: 'CONNECT', env: 'test', nonce: c.nonce, expiresAt: c.expiresAt }); return { c, v }; };
  it('verifies the exact value, tolerates quotes, ignores unrelated TXT', () => {
    const { c, v } = mk();
    expect(verifyProof(secret, 'org1', 's1', 'clinic-demo.example', c, ['v=spf1 -all', 'google-site-verification=abc', `"${v}"`], now)).toEqual({ ok: true });
    expect(verifyProof(secret, 'org1', 's1', 'clinic-demo.example', c, ['v=spf1 -all', 'google-site-verification=abc'], now)).toEqual({ ok: false, reason: 'NOT_FOUND_IN_TXT' });
  });
  it('is bound to tenant, site, exact host, operation and environment', () => {
    const { c, v } = mk();
    expect(verifyProof(secret, 'org2', 's1', 'clinic-demo.example', c, [v], now).ok).toBe(false);
    expect(verifyProof(secret, 'org1', 's2', 'clinic-demo.example', c, [v], now).ok).toBe(false);
    expect(verifyProof(secret, 'org1', 's1', 'www.clinic-demo.example', c, [v], now).ok).toBe(false);
    expect(verifyProof(secret, 'org1', 's1', 'clinic-demo.example', { ...c, operation: 'TRANSFER' }, [v], now).ok).toBe(false);
    expect(verifyProof(secret, 'org1', 's1', 'clinic-demo.example', { ...c, env: 'prod' }, [v], now).ok).toBe(false);
    expect(verifyProof('other-secret', 'org1', 's1', 'clinic-demo.example', c, [v], now).ok).toBe(false);
  });
  it('expires and a missing challenge never verifies', () => {
    const { c, v } = mk();
    expect(verifyProof(secret, 'org1', 's1', 'clinic-demo.example', c, [v], new Date(now.getTime() + 73 * 3600e3))).toEqual({ ok: false, reason: 'EXPIRED' });
    expect(verifyProof(secret, 'org1', 's1', 'clinic-demo.example', null, [v], now)).toEqual({ ok: false, reason: 'NO_CHALLENGE' });
  });
  it('two challenges for the same host differ', () => { expect(mk().v).not.toBe(mk().v); });
});

describe('activation guard', () => {
  it('passes a ready, proven, TLS-issued, probed binding', () => { expect(activationGuard(binding(), site, 0, now)).toEqual({ ok: true }); });
  it.each([
    ['state', binding({ state: 'TLS_PENDING' }), site, 0, 'NOT_READY'],
    ['stale proof', binding({ proofVerifiedAt: new Date(now.getTime() - FRESH_PROOF_MS - 1).toISOString() }), site, 0, 'PROOF_STALE'],
    ['no proof', binding({ proofVerifiedAt: null }), site, 0, 'PROOF_STALE'],
    ['no cert', binding({ tls: { ...NO_TLS } }), site, 0, 'TLS_NOT_ISSUED'],
    ['expired cert', binding({ tls: { ...binding().tls, notAfter: '2026-12-01T00:00:00Z' } }), site, 0, 'TLS_NOT_ISSUED'],
    ['probe failed', binding({ tls: { ...binding().tls, lastProbeOk: false } }), site, 0, 'TLS_PROBE_FAILED'],
    ['probe never ran', binding({ tls: { ...binding().tls, lastProbeOk: null } }), site, 0, 'TLS_PROBE_FAILED'],
    ['free plan', binding(), { ...site, entitlement: { ...site.entitlement, customDomain: 'NONE' as const } }, 0, 'ENTITLEMENT_REQUIRED'],
    ['lapsed', binding(), { ...site, entitlement: { ...site.entitlement, state: 'LAPSED' as const } }, 0, 'ENTITLEMENT_REQUIRED'],
    ['limit', binding(), site, 2, 'CUSTOM_HOST_LIMIT'],
    ['suspended site', binding(), { ...site, publication: 'SUSPENDED' as const }, 0, 'SITE_NOT_PUBLISHED'],
  ])('refuses: %s', (_n, b, s, count, why) => { expect(activationGuard(b, s, count, now)).toEqual({ ok: false, reason: why }); });
  it('an unpublished (draft) site may still activate its domain: publication is independent', () => { expect(activationGuard(binding(), { ...site, publication: 'UNPUBLISHED' }, 0, now).ok).toBe(true); });
});

describe('routing evaluation', () => {
  const exp = { cnameTarget: 'sites.edge.example', addresses: ['203.0.113.10'], platformAaaa: [], caaAllowedIssuers: ['letsencrypt.org'] };
  const obs = (o: Partial<Parameters<typeof evaluateRouting>[2]> = {}) => ({ cname: [], a: [], aaaa: [], caa: [], ...o });
  it('passes a correct CNAME on www (trailing dot tolerated)', () => { expect(evaluateRouting('WWW', exp, obs({ cname: ['sites.edge.example.'] })).ok).toBe(true); });
  it('passes the stable address on an apex', () => { expect(evaluateRouting('APEX', exp, obs({ a: ['203.0.113.10'] })).ok).toBe(true); });
  it('reports each failure mode without ever mentioning other records', () => {
    expect(evaluateRouting('WWW', exp, obs()).issues).toEqual(['NO_RECORDS']);
    expect(evaluateRouting('APEX', exp, obs({ cname: ['sites.edge.example'] })).issues).toContain('CNAME_AT_APEX');
    expect(evaluateRouting('WWW', exp, obs({ cname: ['elsewhere.example'] })).issues).toEqual(['CNAME_MISMATCH']);
    expect(evaluateRouting('APEX', exp, obs({ a: ['198.51.100.7'] })).issues).toEqual(['ADDRESS_MISMATCH']);
    expect(evaluateRouting('APEX', exp, obs({ a: ['203.0.113.10'], aaaa: ['2001:db8::1'] })).issues).toEqual(['STALE_AAAA']);
    expect(evaluateRouting('WWW', exp, obs({ cname: ['sites.edge.example'], a: ['198.51.100.7'] })).issues).toContain('CONFLICTING_CNAME_AND_ADDRESS');
    expect(evaluateRouting('WWW', exp, obs({ cname: ['sites.edge.example'], caa: ['issue "other-ca.example"'] })).issues).toEqual(['CAA_BLOCKS_ISSUER']);
    expect(evaluateRouting('WWW', exp, obs({ cname: ['sites.edge.example'], caa: ['issue "letsencrypt.org"'] })).ok).toBe(true);
  });
});

describe('retry schedule', () => {
  it('backs off to one hour and stops after the bound', () => {
    expect(Date.parse(nextRetryAt(0, now)!) - now.getTime()).toBe(60e3); expect(Date.parse(nextRetryAt(3, now)!) - now.getTime()).toBe(480e3);
    expect(Date.parse(nextRetryAt(11, now)!) - now.getTime()).toBe(3600e3); expect(nextRetryAt(12, now)).toBeNull();
  });
});
