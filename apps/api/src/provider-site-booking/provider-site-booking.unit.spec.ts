import { EG_MARKETPLACE_DRAFTS, type MxRuleRow } from '@kiorly/platform/commissions/commissions-public';
import { decideAttribution, sanitizeCampaign, attributionMutationAllowed, type AttributionInput, type TrustedEntry } from './attribution-core';
import { HANDOFF_TTL_S, decideRedeem, handoffHash, issueHandoff, revalidateCommit, sanitizeReturnPath } from './handoff-core';
import { checkSetCookie, isApprovedWidgetOrigin, isEligibleCallback, securityPolicy, sessionCookie, urlHasSensitiveParams } from './origin-policy-core';
import { MemoryBookingSiteStore } from './memory-store';
import { ProviderSiteBookingService, SiteBookingError } from './provider-site-booking.service';

const direct = { version: 'direct-v1', contracted: false, percentBps: 0 };
const mkt = { version: 'mkt-v3' };
const sub: TrustedEntry = { via: 'SITE_HOST', host: 'clinic-demo.test.kiorly.com', siteId: 's1', branchId: null, hostOrigin: 'INCLUDED' };
const custom: TrustedEntry = { via: 'SITE_HOST', host: 'clinic-demo.example-fixture.org', siteId: 's1', branchId: 'b1', hostOrigin: 'CUSTOM' };
const legacy: TrustedEntry = { via: 'LEGACY_LINK', siteId: 's1', branchId: null, legacyPath: '/p/clinic-demo' };
const market: TrustedEntry = { via: 'MARKETPLACE', siteId: 's1', branchId: null, listingId: 'l1', listingActive: true };
const inp = (entry: TrustedEntry, extra: Partial<AttributionInput> = {}): AttributionInput => ({ entry, direct, marketplace: mkt, ...extra });
const rule = (): MxRuleRow => { const d = EG_MARKETPLACE_DRAFTS[0]; return { id: 'r1', version: 1, status: 'ACTIVE', scope: 'MARKET', scopeRef: null, ...d, effectiveFrom: new Date(0), effectiveTo: null }; };
const calc = { market: 'EG', service: 'CLINIC_IN_PERSON' as const, patientKnownToFacility: false, collectedServiceMinor: 50_000, event: 'COMPLETED_PAID' as const };
const NOW = new Date('2027-01-05T10:00:00Z');

describe('attribution (D01, D07, D08)', () => {
  it('every direct entry is DIRECT with zero commission by default', () => {
    for (const [e, ch] of [[sub, 'DIRECT_SUBDOMAIN'], [custom, 'DIRECT_CUSTOM_DOMAIN'], [legacy, 'DIRECT_LEGACY_LINK']] as const) {
      const r = decideAttribution(inp(e));
      expect(r.ok && r.attribution.channel).toBe(ch);
      expect(r.ok && r.attribution.commercialSource).toBe('KIORLY_DIRECT');
      expect(r.ok && r.attribution.directCommissionBps).toBe(0);
    }
  });
  it('query strings and body fields can never change channel, source or commission', () => {
    const r = decideAttribution(inp(sub, { untrusted: { channel: 'MARKETPLACE', source: 'MARKETPLACE', commission: '1500', utm_source: 'qr-card', ref: 'x', utm_campaign: 'http://evil.example/?token=1' } }));
    expect(r.ok && r.attribution.channel).toBe('DIRECT_SUBDOMAIN');
    expect(r.ok && r.attribution.campaign).toEqual({ utm_source: 'qr-card' });
  });
  it('sanitizeCampaign drops everything but plain marketing tokens', () => {
    expect(sanitizeCampaign({ utm_source: 'a b', utm_medium: '<script>', utm_content: ['ok', 'no'], qr: 'qr-1' })).toEqual({ utm_content: 'ok', qr: 'qr-1' });
  });
  it('an explicit contract is the only way a direct booking carries a rate, bounded', () => {
    const r = decideAttribution(inp(sub, { direct: { version: 'direct-v2', contracted: true, percentBps: 500 } }));
    expect(r.ok && r.attribution.directCommissionBps).toBe(500);
    const big = decideAttribution(inp(sub, { direct: { version: 'x', contracted: true, percentBps: 99_999 } }));
    expect(big.ok && big.attribution.directCommissionBps).toBe(10_000);
  });
  it('Marketplace entry needs an active listing and an agreement; direct needs neither (marketplace paused, D08)', () => {
    expect(decideAttribution(inp({ ...market, listingActive: false }))).toEqual({ ok: false, code: 'MARKETPLACE_NOT_LISTED' });
    expect(decideAttribution(inp(market, { marketplace: null }))).toEqual({ ok: false, code: 'MARKETPLACE_AGREEMENT_MISSING' });
    expect(decideAttribution(inp(sub, { marketplace: null })).ok).toBe(true);
    const m = decideAttribution(inp(market));
    expect(m.ok && m.attribution.channel).toBe('MARKETPLACE');
    expect(m.ok && m.attribution.directCommissionBps).toBeNull();
  });
  it('attribution cannot be rewritten by a domain change', () => {
    const a = decideAttribution(inp(sub)); const b = decideAttribution(inp(custom));
    if (!a.ok || !b.ok) throw new Error('x');
    expect(attributionMutationAllowed(null, a.attribution)).toBe(true);
    expect(attributionMutationAllowed(a.attribution, a.attribution)).toBe(true);
    expect(attributionMutationAllowed(a.attribution, b.attribution)).toBe(false);
  });
});

describe('handoff (D06): opaque, single-use, bound, path-safe', () => {
  const facts = { siteServes: true, canonicalHost: 'clinic-demo.test.kiorly.com', callerSub: 'pat-1' };
  const issue = (over: Record<string, unknown> = {}) => issueHandoff({ siteId: 's1', intent: 'PAY', returnPath: '/book/confirm?slot=9', platformOrigin: 'https://app.test.kiorly.com', facts, now: NOW, ...over } as never);
  it('the URL carries only the reference; the store holds only a hash', () => {
    const r = issue(); if (!r.ok) throw new Error('x');
    expect(r.url).toMatch(/^https:\/\/app\.test\.kiorly\.com\/h\/ho_[A-Za-z0-9_-]{22}$/);
    // The ref is random base64url, so it can contain 's1' by chance (flaky). Check the deterministic part only; the regex above already pins the ref to an opaque token.
    expect(r.url.replace(r.ref, '')).not.toMatch(/s1|PAY|confirm|pat-1|\?/);
    expect(r.url).toBe(`https://app.test.kiorly.com/h/${r.ref}`);
    expect(r.record.refHash).toBe(handoffHash(r.ref)); expect(r.record.refHash).not.toContain(r.ref);
    expect(r.record.expiresAt.getTime() - NOW.getTime()).toBe(HANDOFF_TTL_S * 1000);
  });
  it('refuses a non-serving site, a bad intent, a missing origin and a PAY handoff without sign-in', () => {
    expect(issue({ facts: { ...facts, siteServes: false } })).toEqual({ ok: false, code: 'SITE_NOT_SERVING' });
    expect(issue({ intent: 'ADMIN' })).toEqual({ ok: false, code: 'INTENT_INVALID' });
    expect(issue({ platformOrigin: null })).toEqual({ ok: false, code: 'ORIGIN_NOT_CONFIGURED' });
    expect(issue({ platformOrigin: 'http://app.test.kiorly.com' })).toEqual({ ok: false, code: 'ORIGIN_NOT_CONFIGURED' });
    expect(issue({ facts: { ...facts, callerSub: null } })).toEqual({ ok: false, code: 'SIGN_IN_REQUIRED' });
  });
  it.each(['//evil.example', 'https://evil.example/x', '/\\evil.example', '/a/../b', '/a%2e%2e/b', '/x\n', 'javascript:alert(1)', ''])('rejects return path %j', (p) => {
    expect(sanitizeReturnPath(p)).toBeNull();
    expect(issue({ returnPath: p })).toEqual({ ok: false, code: 'RETURN_PATH_INVALID' });
  });
  it('strips sensitive parameters from the return path', () => {
    expect(sanitizeReturnPath('/book?slot=9&token=abc&claim_token=z&email=a@b.c')).toBe('/book?slot=9');
  });
  it('redeem: wrong patient, expiry, replay, revoke, intent mismatch and unknown refs', () => {
    const r = issue(); if (!r.ok) throw new Error('x');
    const f = { now: NOW, callerSub: 'pat-1', siteServes: true, canonicalHost: 'clinic-demo.test.kiorly.com' };
    const ok = decideRedeem(r.ref, r.record, f);
    expect(ok).toMatchObject({ ok: true, intent: 'PAY', returnUrl: 'https://clinic-demo.test.kiorly.com/book/confirm?slot=9' });
    expect(decideRedeem(r.ref, r.record, { ...f, callerSub: 'pat-2' })).toEqual({ ok: false, code: 'WRONG_PATIENT' });
    expect(decideRedeem(r.ref, r.record, { ...f, callerSub: null })).toEqual({ ok: false, code: 'SIGN_IN_REQUIRED' });
    expect(decideRedeem(r.ref, r.record, { ...f, now: new Date(NOW.getTime() + 301_000) })).toEqual({ ok: false, code: 'EXPIRED' });
    expect(decideRedeem(r.ref, { ...r.record, redeemedAt: NOW }, f)).toEqual({ ok: false, code: 'ALREADY_REDEEMED' });
    expect(decideRedeem(r.ref, { ...r.record, revokedAt: NOW }, f)).toEqual({ ok: false, code: 'REVOKED' });
    expect(decideRedeem(r.ref, r.record, { ...f, expectedIntent: 'BOOK' })).toEqual({ ok: false, code: 'INTENT_MISMATCH' });
    expect(decideRedeem(r.ref, r.record, { ...f, siteServes: false })).toEqual({ ok: false, code: 'SITE_NOT_SERVING' });
    expect(decideRedeem('ho_nonsense', r.record, f)).toEqual({ ok: false, code: 'NOT_FOUND' });
    expect(decideRedeem(r.ref, null, f)).toEqual({ ok: false, code: 'NOT_FOUND' });
  });
  it('the return URL follows the CURRENT canonical host (rename, primary switch)', () => {
    const r = issue(); if (!r.ok) throw new Error('x');
    const o = decideRedeem(r.ref, r.record, { now: NOW, callerSub: 'pat-1', siteServes: true, canonicalHost: 'www.clinic-demo-clinic.example-fixture.org' });
    expect(o.ok && o.returnUrl).toBe('https://www.clinic-demo-clinic.example-fixture.org/book/confirm?slot=9');
  });
  it('commit revalidates price, availability and eligibility', () => {
    expect(revalidateCommit({ quotedPriceMinor: 500, currentPriceMinor: 500, slotStillFree: true, eligible: true })).toEqual({ ok: true });
    expect(revalidateCommit({ quotedPriceMinor: 500, currentPriceMinor: 600, slotStillFree: true, eligible: true })).toEqual({ ok: false, code: 'PRICE_CHANGED', currentPriceMinor: 600 });
    expect(revalidateCommit({ quotedPriceMinor: 500, currentPriceMinor: 500, slotStillFree: false, eligible: true })).toMatchObject({ code: 'SLOT_TAKEN' });
    expect(revalidateCommit({ quotedPriceMinor: 500, currentPriceMinor: 500, slotStillFree: true, eligible: false })).toMatchObject({ code: 'NOT_ELIGIBLE' });
  });
});

describe('origin policy (privacy)', () => {
  it('session cookies are host-only', () => {
    expect(checkSetCookie(sessionCookie('sid', 'v', 600))).toEqual({ ok: true, problems: [] });
    expect(checkSetCookie('sid=v; Domain=.kiorly.com; Secure; HttpOnly; Path=/').problems).toEqual(expect.arrayContaining(['DOMAIN_ATTRIBUTE', 'NO_HOST_PREFIX']));
    expect(checkSetCookie('__Host-sid=v; Secure; HttpOnly; Path=/; SameSite=None').problems).toContain('SAMESITE_NONE');
    expect(checkSetCookie('__Host-sid=v; HttpOnly; Path=/').problems).toContain('NOT_SECURE');
  });
  it('no tenant scripts or third-party tags; private pages cannot be framed or leak referrers', () => {
    const p = securityPolicy('PRIVATE', ['https://clinic-demo.test.kiorly.com']);
    expect(p).toMatchObject({ thirdPartyTags: false, tenantScripts: false, referrerPolicy: 'no-referrer', framePolicy: 'DENY' });
    expect(p.csp).toContain("script-src 'self'"); expect(p.csp).toContain("frame-ancestors 'none'");
    const pub = securityPolicy('PUBLIC_SITE', ['https://clinic-demo.test.kiorly.com']);
    expect(pub.csp).toContain('frame-ancestors https://clinic-demo.test.kiorly.com');
    expect(securityPolicy('PUBLIC_SITE', []).framePolicy).toBe('DENY');
  });
  it('widget origins: exact https match of the site own active hosts or platform origins', () => {
    const hosts = ['clinic-demo.test.kiorly.com']; const plat = ['https://app.test.kiorly.com'];
    expect(isApprovedWidgetOrigin('https://clinic-demo.test.kiorly.com', hosts, plat)).toBe(true);
    expect(isApprovedWidgetOrigin('https://app.test.kiorly.com', hosts, plat)).toBe(true);
    for (const o of ['http://clinic-demo.test.kiorly.com', 'https://clinic-demo.test.kiorly.com:8443', 'https://other.test.kiorly.com', 'https://evil.clinic-demo.test.kiorly.com', 'https://clinic-demo.test.kiorly.com/x', 'https://user@clinic-demo.test.kiorly.com', 'null', 42]) expect(isApprovedWidgetOrigin(o, hosts, plat)).toBe(false);
  });
  it('callbacks: only controlled Kiorly callbacks; a customer domain is never eligible', () => {
    const allow = ['https://app.test.kiorly.com/auth/callback']; const cust = ['clinic-demo.example-fixture.org'];
    expect(isEligibleCallback('https://app.test.kiorly.com/auth/callback', allow, cust)).toBe(true);
    expect(isEligibleCallback('https://app.test.kiorly.com/auth/callback#x', allow, cust)).toBe(false);
    expect(isEligibleCallback('https://clinic-demo.example-fixture.org/auth/callback', allow, cust)).toBe(false);
    expect(isEligibleCallback('https://clinic-demo.example-fixture.org/auth/callback', ['https://clinic-demo.example-fixture.org/auth/callback'], cust)).toBe(false);
    expect(isEligibleCallback('https://app.test.kiorly.com/auth/callback/../x', allow, cust)).toBe(false);
    expect(isEligibleCallback('http://app.test.kiorly.com/auth/callback', allow, cust)).toBe(false);
  });
  it('flags sensitive URL parameters', () => {
    expect(urlHasSensitiveParams('/book?slot=1&claim_token=a')).toBe(true);
    expect(urlHasSensitiveParams('/book?slot=1&utm_source=qr')).toBe(false);
    expect(urlHasSensitiveParams('/x?email=a@b.c')).toBe(true);
  });
});

describe('service: slot race, ledger, rollback (D07, D09, D11)', () => {
  const mk = () => new ProviderSiteBookingService(new MemoryBookingSiteStore(), 'https://app.test.kiorly.com', () => NOW);
  const slot = { clinicianId: 'c1', startsAtIso: '2027-01-06T09:00:00.000Z' };
  it('last slot booked through direct and Marketplace at once: exactly one wins, the loser leaves no attribution', async () => {
    const svc = mk();
    const res = await Promise.allSettled([
      svc.recordBooking({ bookingId: 'b-direct', ...slot, attribution: inp(sub) }),
      svc.recordBooking({ bookingId: 'b-market', ...slot, attribution: inp(market) }),
      svc.recordBooking({ bookingId: 'b-custom', ...slot, attribution: inp(custom) }),
      svc.recordBooking({ bookingId: 'b-legacy', ...slot, attribution: inp(legacy) }),
    ]);
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = res.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(lost).toHaveLength(3);
    for (const l of lost) expect((l.reason as SiteBookingError).code).toBe('SLOT_TAKEN');
    const winner = (res.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{ attribution: { channel: string } }>).value;
    expect(winner.attribution.channel).toBeDefined();
    const ids = ['b-direct', 'b-market', 'b-custom', 'b-legacy'];
    const stored = (await Promise.all(ids.map((id) => (svc as any).store.getAttribution(id)))).filter(Boolean);
    expect(stored).toHaveLength(1);
  });
  it('same booking retried is idempotent (replay), not a second booking', async () => {
    const svc = mk();
    const a = await svc.recordBooking({ bookingId: 'b1', ...slot, attribution: inp(sub) });
    const b = await svc.recordBooking({ bookingId: 'b1', ...slot, attribution: inp(sub) });
    expect(a.replay).toBe(false); expect(b.replay).toBe(true);
  });
  it('a released slot can be booked again, and the first booking keeps its attribution', async () => {
    const svc = mk();
    await svc.recordBooking({ bookingId: 'b1', ...slot, attribution: inp(sub) });
    await svc.releaseBooking('b1');
    const again = await svc.recordBooking({ bookingId: 'b2', ...slot, attribution: inp(market) });
    expect(again.attribution.channel).toBe('MARKETPLACE');
    expect(await (svc as any).store.getAttribution('b1')).toMatchObject({ channel: 'DIRECT_SUBDOMAIN' });
  });
  it('ledger: direct pays 0, Marketplace pays its rule, a refund reverses; a later domain change does not move the booking', async () => {
    const svc = mk(); const rows = [rule()];
    await svc.recordBooking({ bookingId: 'bd', ...slot, attribution: inp(sub) });
    await svc.recordBooking({ bookingId: 'bm', clinicianId: 'c1', startsAtIso: '2027-01-06T10:00:00.000Z', attribution: inp(market) });
    const d = await svc.ledgerFee('bd', rows, calc);
    expect(d).toMatchObject({ commissionMinor: 0, source: 'KIORLY_DIRECT', reason: 'KIORLY_DIRECT' });
    const m = await svc.ledgerFee('bm', rows, calc);
    expect(m.source).not.toBe('KIORLY_DIRECT'); expect(m.commissionMinor).toBe(7_500);
    const refund = await svc.ledgerFee('bm', rows, { ...calc, event: 'REFUND_FULL', refundServiceMinor: 50_000, priorAccruedMinor: 7_500, priorBasisMinor: 50_000 });
    expect(refund.commissionMinor).toBe(-7_500);
    // The provider moves to a custom domain: the existing booking still reads DIRECT_SUBDOMAIN and zero fee.
    await svc.recordBooking({ bookingId: 'bd', ...slot, attribution: inp(custom) });
    expect(await (svc as any).store.getAttribution('bd')).toMatchObject({ channel: 'DIRECT_SUBDOMAIN', hostAtBooking: 'clinic-demo.test.kiorly.com' });
    expect((await svc.ledgerFee('bd', rows, calc)).commissionMinor).toBe(0);
  });
  it('a contracted direct rate is applied only to completed paid events', async () => {
    const svc = mk();
    await svc.recordBooking({ bookingId: 'bc', ...slot, attribution: inp(sub, { direct: { version: 'direct-v2', contracted: true, percentBps: 500 } }) });
    expect((await svc.ledgerFee('bc', [rule()], calc)).commissionMinor).toBe(2_500);
    expect((await svc.ledgerFee('bc', [rule()], { ...calc, event: 'CANCELLED' })).commissionMinor).toBe(0);
  });
  it('ledger refuses a booking with no attribution', async () => {
    await expect(mk().ledgerFee('nope', [rule()], calc)).rejects.toMatchObject({ code: 'ATTRIBUTION_MISSING' });
  });
  it('handoff end to end: single use under concurrent redeem, wrong patient refused, token never stored raw', async () => {
    const svc = mk();
    const i = await svc.issueHandoff({ siteId: 's1', intent: 'PAY', returnPath: '/book/confirm', facts: { siteServes: true, canonicalHost: 'clinic-demo.test.kiorly.com', callerSub: 'pat-1' } });
    if (!i.ok) throw new Error('x');
    const ref = i.ref; const f = { callerSub: 'pat-1', siteServes: true, canonicalHost: 'clinic-demo.test.kiorly.com' };
    expect(await svc.redeemHandoff(ref, { ...f, callerSub: 'pat-2' })).toEqual({ ok: false, code: 'WRONG_PATIENT' });
    const [a, b] = await Promise.all([svc.redeemHandoff(ref, f), svc.redeemHandoff(ref, f)]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect(await svc.redeemHandoff(ref, f)).toEqual({ ok: false, code: 'ALREADY_REDEEMED' });
    expect(JSON.stringify(Array.from((svc as any).store.handoffs.values()))).not.toContain(ref);
  });
});
