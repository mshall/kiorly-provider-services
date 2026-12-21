import { ReservedNameRegistry, checkSlug, skeleton } from './slug-policy';
import { SLUG_TRANSITIONS, SLUG_STATES, deriveSlugState, slugTransition } from './slug-state-core';
import { RESERVATION_MAX_TOTAL_MS, extendExpiry, isLive, loadReservationPolicy, newExpiry, withinLimit, type ReservationRecord } from './reservation-core';

const reg = new ReservedNameRegistry();
const v = (s: unknown) => checkSlug(s, reg).verdict;

describe('12 slug policy', () => {
  it('syntax goes through the V5-A rules', () => {
    for (const bad of ['', 'ab', 'a_b', '-abc', 'abc-', 'a--b', '123456', 'x'.repeat(41), 'Ünï', 42 as unknown]) expect(v(bad)).toBe('INVALID');
  });
  it('reserved names, by category, are refused and the category is internal', () => {
    for (const n of ['www', 'admin', 'passport', 'login', 'pay', 'moh', 'api', 'clinic', 'status']) expect(v(n)).toBe('RESERVED');
    expect(reg.category('moh')).toBe('AUTHORITY'); expect(reg.category('login')).toBe('SECURITY');
  });
  it('the registry is extensible without code: env list and add()', () => {
    const r = ReservedNameRegistry.fromEnv({ PROVIDER_SITE_EXTRA_RESERVED_SLUGS: 'zamalek-hospital,FINANCIAL:fawry' } as never);
    expect(checkSlug('zamalek-hospital', r).verdict).toBe('RESERVED');
    expect(checkSlug('fawry', r).verdict).toBe('RESERVED');
    expect(v('zamalek-hospital')).toBe('OK'); // the default registry is not affected
    r.add('new-one'); expect(r.has('new-one')).toBe(true);
  });
  it('confusables of reserved names are caught', () => {
    for (const n of ['adm1n', 'supp0rt', 'l0gin', 'ap1']) expect(['RESERVED', 'IMPERSONATION', 'REVIEW']).toContain(v(n));
    expect(v('adm1n')).toBe('RESERVED');
  });
  it('impersonating the platform is refused outright', () => {
    for (const n of ['k1orly', 'my-kiorly', 'kiorly-login', 'kior1y-clinic', 'pa55port', 'secure-login-eg']) expect(['IMPERSONATION', 'REVIEW']).toContain(v(n));
    expect(v('k1orly')).toBe('IMPERSONATION'); expect(v('pa55port')).toBe('IMPERSONATION');
  });
  it('authority wording and near-misses go to review, not silently through', () => {
    expect(v('dr-moh-clinic')).toBe('REVIEW'); expect(v('ministry-care')).toBe('REVIEW'); expect(v('secure-pay-lab')).toBe('REVIEW');
    const r = checkSlug('passprot', reg); expect(r.verdict).toBe('REVIEW');
  });
  it('ordinary provider names pass', () => {
    for (const n of ['clinic-demo', 'nile-dental-care', 'alfa-lab', 'elnour-pharmacy', 'dr-sara-ali', 'smile-studio-2']) expect(v(n)).toBe('OK');
  });
  it('skeleton is deterministic and folds look-alikes', () => { expect(skeleton('K1orly')).toBe(skeleton('kiorly')); expect(skeleton('rn')).toBe('m'); });
});

describe('09 slug state machine', () => {
  it('the table is closed: every event goes between known states', () => {
    for (const t of Object.values(SLUG_TRANSITIONS)) { expect(SLUG_STATES).toContain(t.to); t.from.forEach((f) => expect(SLUG_STATES).toContain(f)); }
  });
  it('the happy path and its refusals', () => {
    expect(slugTransition('AVAILABLE', 'RESERVE')).toEqual({ ok: true, to: 'RESERVED' });
    expect(slugTransition('RESERVED', 'ACTIVATE')).toEqual({ ok: true, to: 'ACTIVE' });
    expect(slugTransition('ACTIVE', 'RENAME_AWAY')).toEqual({ ok: true, to: 'REDIRECTING' });
    expect(slugTransition('REDIRECTING', 'REDIRECT_ENDED')).toEqual({ ok: true, to: 'QUARANTINED' });
    expect(slugTransition('QUARANTINED', 'QUARANTINE_ENDED')).toEqual({ ok: true, to: 'AVAILABLE' });
    expect(slugTransition('ACTIVE', 'RESERVE').ok).toBe(false); expect(slugTransition('QUARANTINED', 'RESERVE').ok).toBe(false); expect(slugTransition('AVAILABLE', 'REDIRECT_ENDED').ok).toBe(false);
  });
  it('derives the state from facts, newest meaning first', () => {
    const now = new Date('2026-12-20T00:00:00Z'); const later = (d: number) => new Date(now.getTime() + d * 86400e3).toISOString();
    const f = { activeSiteId: null, reservedForSiteId: null, quarantine: null, reviewPending: false };
    expect(deriveSlugState(f, now).state).toBe('AVAILABLE');
    expect(deriveSlugState({ ...f, reservedForSiteId: 's' }, now)).toEqual({ state: 'RESERVED', holderSiteId: 's' });
    expect(deriveSlugState({ ...f, activeSiteId: 's' }, now).state).toBe('ACTIVE');
    expect(deriveSlugState({ ...f, quarantine: { siteId: 's', until: later(90), redirectUntil: later(30) } }, now).state).toBe('REDIRECTING');
    expect(deriveSlugState({ ...f, quarantine: { siteId: 's', until: later(90), redirectUntil: later(-1) } }, now).state).toBe('QUARANTINED');
    expect(deriveSlugState({ ...f, quarantine: { siteId: 's', until: later(-1), redirectUntil: null } }, now).state).toBe('AVAILABLE');
    expect(deriveSlugState({ ...f, reviewPending: true }, now).state).toBe('REVIEW_REQUIRED');
  });
});

describe('08 reservation rules', () => {
  const p = loadReservationPolicy({} as never);
  const now = new Date('2026-12-20T00:00:00Z');
  const mk = (o: Partial<ReservationRecord> = {}): ReservationRecord => ({ id: 'r', siteId: 's', organizationId: 'o', purpose: 'RENAME', slug: 'x-clinic', status: 'ACTIVE', idempotencyKey: null, ...newExpiry(now, p), extensions: 0, reminderSentAt: null, endedAt: null, createdAt: now.toISOString(), ...o });
  it('defaults: 24 h, hard stop at 72 h, two extensions', () => {
    expect(p.ttlMs).toBe(24 * 3600e3); expect(p.maxTotalMs).toBe(RESERVATION_MAX_TOTAL_MS);
    expect(loadReservationPolicy({ PROVIDER_SITE_RESERVATION_TTL_HOURS: '48' } as never).ttlMs).toBe(48 * 3600e3);
    expect(loadReservationPolicy({ PROVIDER_SITE_RESERVATION_TTL_HOURS: '500' } as never).ttlMs).toBe(72 * 3600e3);
  });
  it('extension adds one TTL and never passes 72 h from creation', () => {
    let r = mk(); const e1 = extendExpiry(r, now, p); expect(e1.ok && e1.expiresAt).toBe(new Date(now.getTime() + 48 * 3600e3).toISOString());
    r = mk({ expiresAt: new Date(now.getTime() + 48 * 3600e3).toISOString(), extensions: 1 }); const e2 = extendExpiry(r, now, p); expect(e2.ok && e2.expiresAt).toBe(r.hardExpiresAt);
    r = mk({ expiresAt: r.hardExpiresAt, extensions: 2 }); expect(extendExpiry(r, now, p)).toEqual({ ok: false, reason: 'MAX_EXTENSIONS' });
    expect(extendExpiry(mk({ expiresAt: r.hardExpiresAt, extensions: 1 }), now, p)).toEqual({ ok: false, reason: 'AT_HARD_LIMIT' });
  });
  it('expiry is decided by the server clock only', () => {
    const r = mk(); expect(isLive(r, now)).toBe(true); expect(isLive(r, new Date(now.getTime() + 24 * 3600e3))).toBe(false); expect(isLive({ ...r, status: 'RELEASED' }, now)).toBe(false);
    expect(extendExpiry(r, new Date(now.getTime() + 25 * 3600e3), p)).toEqual({ ok: false, reason: 'NOT_LIVE' });
  });
  it('sliding window limit', () => {
    const lim = { max: 3, windowMs: 1000 };
    expect(withinLimit([now.getTime() - 10, now.getTime() - 20], now, lim)).toBe(true);
    expect(withinLimit([now.getTime() - 10, now.getTime() - 20, now.getTime() - 30], now, lim)).toBe(false);
    expect(withinLimit([now.getTime() - 5000, now.getTime() - 6000, now.getTime() - 7000], now, lim)).toBe(true);
  });
});
