import { canMove, checkException, checkSendable, DAY_MS, evidenceHash, hashTerms, isEarlyApplication, isExpired, MIN_NOTICE_DAYS, parseOfferInput, requestHash, termsInForce, TRANSITIONS, type OfferStatus } from './commercial-offer-core';

const NOW = new Date('2027-01-10T10:00:00Z');
const at = (days: number) => new Date(NOW.getTime() + days * DAY_MS).toISOString();
const price = (o: Record<string, unknown> = {}) => ({
  contractRef: 'ctr_001', kind: 'PRICE_CHANGE', counterpartySub: 'sub_prov', effectiveFrom: at(45), expiresAt: at(20), renewalDate: at(90),
  terms: { priceChange: { planRef: 'PRO', marketCode: 'eg', interval: 'MONTHLY', currency: 'EGP', amount: '1200.50' }, renewalConditions: { autoRenews: true, cancelNoticeDays: 30 } }, ...o,
});

describe('commercial offer input (ADR-212 rule 2)', () => {
  it('normalises a valid price offer and never defaults a date', () => {
    const i = parseOfferInput(price());
    expect(i.terms.priceChange).toMatchObject({ marketCode: 'EG', amount: '1200.50' });
    for (const k of ['effectiveFrom', 'expiresAt']) expect(() => parseOfferInput(price({ [k]: undefined }))).toThrow(/ISO date-time/);
  });
  it.each([
    ['no offset', { effectiveFrom: '2027-03-01T00:00:00' }],
    ['date only', { effectiveFrom: '2027-03-01' }],
    ['bad kind', { kind: 'DISCOUNT' }],
    ['no counterparty', { counterpartySub: '' }],
    ['no renewal conditions', { terms: { priceChange: { planRef: 'PRO', marketCode: 'EG', interval: 'MONTHLY', currency: 'EGP', amount: '10' } } }],
    ['zero amount', { terms: { priceChange: { planRef: 'PRO', marketCode: 'EG', interval: 'MONTHLY', currency: 'EGP', amount: '0' }, renewalConditions: { autoRenews: true, cancelNoticeDays: 1 } } }],
    ['three decimals', { terms: { priceChange: { planRef: 'PRO', marketCode: 'EG', interval: 'MONTHLY', currency: 'EGP', amount: '1.005' }, renewalConditions: { autoRenews: true, cancelNoticeDays: 1 } } }],
    ['lowercase currency', { terms: { priceChange: { planRef: 'PRO', marketCode: 'EG', interval: 'MONTHLY', currency: 'egp', amount: '5' }, renewalConditions: { autoRenews: true, cancelNoticeDays: 1 } } }],
    ['price change without priceChange', { terms: { renewalConditions: { autoRenews: true, cancelNoticeDays: 1 } } }],
    ['terms change without changes', { kind: 'TERMS_CHANGE', terms: { renewalConditions: { autoRenews: false, cancelNoticeDays: 0 } } }],
  ])('refuses %s', (_n, patch) => { expect(() => parseOfferInput(price(patch))).toThrow(); });
});

describe('send-time rules: notice, expiry, no retroactivity', () => {
  const ok = { effectiveFrom: new Date(at(45)), expiresAt: new Date(at(20)), renewalDate: null };
  it('accepts a change with enough notice that can no longer be accepted once it takes effect', () => { expect(() => checkSendable(ok, NOW)).not.toThrow(); });
  it('refuses short notice, a past or missing expiry, a too-long window and effect before expiry', () => {
    expect(() => checkSendable({ ...ok, effectiveFrom: new Date(NOW.getTime() + (MIN_NOTICE_DAYS - 1) * DAY_MS), expiresAt: new Date(at(5)) }, NOW)).toThrow(/at least/);
    expect(() => checkSendable({ ...ok, effectiveFrom: new Date(at(-1)), expiresAt: new Date(at(-2)) }, NOW)).toThrow();
    expect(() => checkSendable({ ...ok, expiresAt: null }, NOW)).toThrow(/needs an expiry/);
    expect(() => checkSendable({ ...ok, expiresAt: new Date(at(-1)) }, NOW)).toThrow(/passed/);
    expect(() => checkSendable({ ...ok, expiresAt: new Date(at(91)), effectiveFrom: new Date(at(200)) }, NOW)).toThrow(/at most/);
    expect(() => checkSendable({ ...ok, effectiveFrom: new Date(at(31)), expiresAt: new Date(at(40)) }, NOW)).toThrow(/before the offer can no longer/);
  });
  it('flags application before the renewal date', () => {
    expect(isEarlyApplication({ effectiveFrom: new Date(at(45)), renewalDate: new Date(at(90)) })).toBe(true);
    expect(isEarlyApplication({ effectiveFrom: new Date(at(90)), renewalDate: new Date(at(90)) })).toBe(false);
    expect(isEarlyApplication({ effectiveFrom: new Date(at(45)), renewalDate: null })).toBe(false);
  });
});

describe('state machine mirrors the DB trigger', () => {
  const all: OfferStatus[] = ['DRAFT', 'SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'WITHDRAWN'];
  it('allows exactly the lawful moves; closed offers never move', () => {
    const lawful = new Set(['DRAFT>SENT', 'DRAFT>WITHDRAWN', 'SENT>ACCEPTED', 'SENT>REJECTED', 'SENT>EXPIRED', 'SENT>WITHDRAWN']);
    for (const a of all) for (const b of all) expect({ a, b, ok: canMove(a, b) }).toEqual({ a, b, ok: lawful.has(`${a}>${b}`) });
    for (const s of ['ACCEPTED', 'REJECTED', 'EXPIRED', 'WITHDRAWN'] as const) expect(TRANSITIONS[s]).toEqual([]);
  });
  it('expiry applies to an undecided SENT offer only', () => {
    expect(isExpired({ status: 'SENT', expiresAt: new Date(at(-1)) }, NOW)).toBe(true);
    expect(isExpired({ status: 'SENT', expiresAt: new Date(at(1)) }, NOW)).toBe(false);
    expect(isExpired({ status: 'ACCEPTED', expiresAt: new Date(at(-1)) }, NOW)).toBe(false);
  });
});

describe('terms in force: only an accepted offer ever binds', () => {
  const o = (version: number, status: OfferStatus, days: number) => ({ id: `o${version}`, version, status, effectiveFrom: new Date(at(days)), terms: {} });
  it('keeps the baseline while a later offer is sent, rejected, expired or withdrawn', () => {
    for (const s of ['SENT', 'REJECTED', 'EXPIRED', 'WITHDRAWN', 'DRAFT'] as OfferStatus[]) expect(termsInForce([o(1, 'ACCEPTED', -100), o(2, s, -1)], NOW)?.version).toBe(1);
  });
  it('switches at the effective date, not at acceptance (never retroactive)', () => {
    const offers = [o(1, 'ACCEPTED', -100), o(2, 'ACCEPTED', 30)];
    expect(termsInForce(offers, NOW)?.version).toBe(1);
    expect(termsInForce(offers, new Date(at(30)))?.version).toBe(2);
    expect(termsInForce(offers, new Date(at(29.999)))?.version).toBe(1);
  });
  it('returns null (never zero) when nothing was accepted', () => { expect(termsInForce([o(1, 'SENT', -1)], NOW)).toBeNull(); });
  it('a higher accepted version stays in force when an older accepted version later reaches its effective date (F1)', () => {
    const offers = [o(1, 'ACCEPTED', -100), o(2, 'ACCEPTED', 60), o(3, 'ACCEPTED', 30)]; // v3 accepted after v2 but starts earlier
    expect(termsInForce(offers, new Date(at(10)))?.version).toBe(1);
    expect(termsInForce(offers, new Date(at(31)))?.version).toBe(3);
    expect(termsInForce(offers, new Date(at(61)))?.version).toBe(3); // v2 must NOT re-emerge
    expect(termsInForce([...offers].reverse(), new Date(at(61)))?.version).toBe(3); // input order is irrelevant
  });
  it('breaks a same-date tie by version', () => { expect(termsInForce([o(2, 'ACCEPTED', -5), o(3, 'ACCEPTED', -5)], NOW)?.version).toBe(3); });
});

describe('hashes and evidence', () => {
  it('a terms hash ignores key order but changes with any commercial value', () => {
    const a = parseOfferInput(price()); const b = parseOfferInput(price({ terms: { renewalConditions: { cancelNoticeDays: 30, autoRenews: true }, priceChange: { amount: '1200.50', currency: 'EGP', interval: 'MONTHLY', marketCode: 'eg', planRef: 'PRO' } } }));
    expect(hashTerms(a.kind, a.effectiveFrom, a.renewalDate, a.terms)).toBe(hashTerms(b.kind, b.effectiveFrom, b.renewalDate, b.terms));
    const c = parseOfferInput(price({ terms: { ...a.terms, priceChange: { ...a.terms.priceChange!, amount: '1200.51' } } }));
    expect(hashTerms(c.kind, c.effectiveFrom, c.renewalDate, c.terms)).not.toBe(hashTerms(a.kind, a.effectiveFrom, a.renewalDate, a.terms));
  });
  it('evidence binds actor, channel and time; request hash is order independent', () => {
    const base = { offerId: 'cof_1', version: 2, termsHash: 'h', decision: 'ACCEPT', decidedBy: 'u', channel: 'PORTAL', sessionHash: null, decidedAt: NOW };
    expect(evidenceHash(base)).toBe(evidenceHash({ ...base }));
    expect(evidenceHash(base)).not.toBe(evidenceHash({ ...base, decidedBy: 'v' }));
    expect(requestHash({ a: 1, b: 2 })).toBe(requestHash({ b: 2, a: 1 }));
  });
});

describe('admin exceptions are narrow', () => {
  const b = (o: object = {}) => ({ reason: 'Provider signed the paper copy on site, scan attached', evidenceRef: 'obj://consent/123', expiresAt: new Date(NOW.getTime() + 3_600_000).toISOString(), ...o });
  it('needs a real reason, an evidence reference and a short future expiry', () => {
    expect(() => checkException(b(), NOW)).not.toThrow();
    expect(() => checkException(b({ reason: 'because' }), NOW)).toThrow();
    expect(() => checkException(b({ evidenceRef: '' }), NOW)).toThrow();
    expect(() => checkException(b({ expiresAt: new Date(NOW.getTime() - 1000).toISOString() }), NOW)).toThrow(/future/);
    expect(() => checkException(b({ expiresAt: new Date(NOW.getTime() + 100 * 3_600_000).toISOString() }), NOW)).toThrow(/at most/);
  });
});
