import { allowed, amountAfter, bestOffer, isLive, liveOffers, overlaps, parseOfferInput, previewOffer, scopeMatches, toPublic, type Offer, type OfferContext } from '@kiorly/platform/site-plans-lib/site-plans-lib-public';
import { OffersService } from './offers.service';
import { catalogRevision, CATALOG_TTL_MS, resolveCommercial } from '@kiorly/platform/site-plans-lib/site-plans-lib-public';
import type { PublicPlansResponse } from '@kiorly/platform/site-plans-lib/site-plans-lib-public';
import type { AuthUser } from '@kiorly/platform/common/auth';

const NOW = new Date('2026-12-12T10:00:00Z');
const FUTURE = '2026-12-20T00:00:00Z';
const input = (o: Record<string, unknown> = {}) => ({ kind: 'PERCENT_OFF', value: 1000, label: { en: 'Launch offer', ar: 'عرض الإطلاق' }, scope: { countries: ['EG'], sectors: ['clinic'], plans: ['lite'], periods: ['annual'] }, effectiveFrom: FUTURE, effectiveTo: '2027-03-01T00:00:00Z', ...o });
const offer = (o: Partial<Offer> = {}): Offer => ({ id: 'ofr_aaaaaa', status: 'PUBLISHED', kind: 'PERCENT_OFF', value: 1000, currency: null, label: { en: 'x', ar: 'س' }, scope: { countries: [], currencies: [], sectors: [], channels: [], plans: [], periods: [] }, effectiveFrom: '2026-12-01T00:00:00Z', effectiveTo: null, appliesTo: 'NEW_SUBSCRIPTIONS', proposedBy: 'a', decidedBy: 'b', createdBy: 'a', createdAt: '2026-12-01T00:00:00Z', history: [], ...o });
const ctx = (o: Partial<OfferContext> = {}): OfferContext => ({ country: 'EG', currency: 'EGP', sector: 'clinic', channel: null, plan: 'lite', period: 'annual', ...o });

describe('offer input', () => {
  it('reads a complete offer and refuses unknown keys, a made-up kind, a zero or fractional value, 101 percent, bad scopes and an end before the start', () => {
    expect(parseOfferInput(input()).ok).toBe(true);
    const bad = (o: Record<string, unknown>) => { const r = parseOfferInput(input(o)); return r.ok ? [] : r.errors; };
    expect(bad({ appliesTo: 'EXISTING' })).toContain('appliesTo:not_allowed'); expect(bad({ kind: 'FREE' })).toContain('kind'); expect(bad({ value: 0 })).toContain('value'); expect(bad({ value: 1.5 })).toContain('value'); expect(bad({ value: 10_001 })).toContain('value');
    expect(bad({ scope: { sectors: ['hospital'] } })).toContain('scope.sectors'); expect(bad({ scope: { countries: ['egy'] } })).toContain('scope.countries'); expect(bad({ scope: { x: [] } })).toContain('scope.x:not_allowed');
    expect(bad({ effectiveTo: '2026-12-01T00:00:00Z' })).toContain('effectiveTo'); expect(bad({ label: { en: 'only english' } })).toContain('label'); expect(bad({ label: { en: '<b>', ar: 'x' } })).toContain('label');
    expect(bad({ kind: 'AMOUNT_OFF' })).toContain('currency'); expect(bad({ kind: 'PERCENT_OFF', currency: 'EGP' })).toContain('currency'); expect(parseOfferInput(null).ok).toBe(false);
    expect(parseOfferInput({ ...input(), value: undefined }).ok).toBe(false); // nothing is defaulted
  });
});

describe('scope: country, currency, sector, channel, plan, period, effective period', () => {
  const o = offer({ scope: { countries: ['EG'], currencies: ['EGP'], sectors: ['clinic'], channels: ['partner-1'], plans: ['lite'], periods: ['annual'] } });
  it('matches only when every dimension fits; an offer limited to a channel never applies when the channel is unknown', () => {
    expect(scopeMatches(o, ctx({ channel: 'partner-1' }))).toBe(true);
    for (const miss of [{ country: 'SA' }, { currency: 'USD' }, { sector: 'lab' }, { channel: null }, { channel: 'ads' }, { plan: 'pro' }, { period: 'monthly' as const }]) expect([JSON.stringify(miss), scopeMatches(o, ctx({ channel: 'partner-1', ...miss }))]).toEqual([JSON.stringify(miss), false]);
    expect(scopeMatches(offer(), ctx({ channel: null }))).toBe(true); // an open scope covers everything
  });
  it('only a published offer inside its window is live; a rolled back, pending or expired one never is', () => {
    expect(isLive(offer(), NOW)).toBe(true);
    for (const s of ['DRAFT', 'PENDING', 'REJECTED', 'WITHDRAWN', 'ROLLED_BACK'] as const) expect(isLive(offer({ status: s }), NOW)).toBe(false);
    expect(isLive(offer({ effectiveFrom: FUTURE }), NOW)).toBe(false); expect(isLive(offer({ effectiveTo: '2026-12-12T09:59:59Z' }), NOW)).toBe(false); expect(isLive(offer({ effectiveTo: '2026-12-12T10:00:00Z' }), NOW)).toBe(false);
    expect(liveOffers([offer(), offer({ id: 'ofr_bbbbbb', status: 'ROLLED_BACK' })], NOW).map((x) => x.id)).toEqual(['ofr_aaaaaa']);
  });
});

describe('arithmetic in minor units', () => {
  it('percent off rounds half up, amount off never goes below zero or crosses a currency, and the result never exceeds the original', () => {
    expect(amountAfter(699_000, { kind: 'PERCENT_OFF', value: 1000, currency: null }, 'EGP')).toBe(629_100); expect(amountAfter(1_001, { kind: 'PERCENT_OFF', value: 1000, currency: null }, 'EGP')).toBe(901); // 100.1 rounds half up to 100 off
    expect(amountAfter(10_000, { kind: 'AMOUNT_OFF', value: 25_000, currency: 'EGP' }, 'EGP')).toBe(0); expect(amountAfter(10_000, { kind: 'AMOUNT_OFF', value: 2_500, currency: 'EGP' }, 'USD')).toBe(10_000);
    expect(amountAfter(10_000, { kind: 'PERCENT_OFF', value: 10_000, currency: null }, 'EGP')).toBe(0);
  });
  it('offers do not stack: the largest reduction wins and a tie goes to the lowest id', () => {
    const a = toPublic(offer({ id: 'ofr_bbbbbb', value: 500 })); const b = toPublic(offer({ id: 'ofr_aaaaaa', value: 1500 })); const c = toPublic(offer({ id: 'ofr_cccccc', value: 1500 }));
    expect(bestOffer([a, b, c], ctx(), 100_000)).toMatchObject({ offer: { id: 'ofr_aaaaaa' }, savingMinor: 15_000, amountAfterMinor: 85_000 });
    expect(bestOffer([toPublic(offer({ scope: { countries: ['SA'], currencies: [], sectors: [], channels: [], plans: [], periods: [] } }))], ctx(), 100_000)).toBeNull();
  });
});

const price = (interval: 'MONTHLY' | 'ANNUAL', amount: string) => ({ interval, unit: 'PER_TENANT' as const, amount, currency: 'EGP', includedClinicians: 1, extraClinicianAmount: null });
const plan = (id: string, prices: ReturnType<typeof price>[]) => ({ id, name: { en: id, ar: id }, summary: null, limits: { en: [], ar: [] }, features: { en: [], ar: [] }, priceStatus: prices.length ? ('SET' as const) : ('TO_BE_ANNOUNCED' as const), prices });
const catalog = (offers: PublicPlansResponse['offers'] = []): PublicPlansResponse => ({ contract: 'kiorly.public-plans.v1', generatedAt: NOW.toISOString(), market: { code: 'EG', currency: 'EGP' }, offers,
  modules: [{ id: 'clinic', status: 'OK', plans: [plan('lite', [price('MONTHLY', '699'), price('ANNUAL', '6990')]), plan('pro', [price('MONTHLY', '1599'), price('ANNUAL', '15990')])] }, { id: 'pharmacy', status: 'OK', plans: [plan('lite', [price('MONTHLY', '499')])] }] });

describe('preview and the subscription preview', () => {
  it('previews per plan and period what would change, writes nothing and reports an offer that matches nothing', () => {
    const r = previewOffer(offer({ scope: { countries: ['EG'], currencies: [], sectors: ['clinic'], channels: [], plans: ['lite'], periods: ['annual'] } }), catalog());
    expect(r.rows).toEqual([{ sector: 'clinic', plan: 'lite', period: 'annual', beforeMinor: 699_000, afterMinor: 629_100, savingMinor: 69_900 }]);
    expect(previewOffer(offer({ scope: { countries: ['SA'], currencies: [], sectors: [], channels: [], plans: [], periods: [] } }), catalog()).unmatchedScope).toBe(true);
  });
  it('a live offer appears in the recalculated subscription preview of a new subscription, changes the catalogue revision, and a rollback restores both', () => {
    const o = toPublic(offer({ scope: { countries: ['EG'], currencies: [], sectors: ['clinic'], channels: [], plans: ['lite'], periods: ['annual'] } }));
    const plain = catalog(); const withOffer = catalog([o]);
    expect(catalogRevision(withOffer)).not.toBe(catalogRevision(plain));
    const sel = (c: PublicPlansResponse) => ({ country: 'EG', currency: 'EGP', product: 'clinic', plan: 'lite', cadence: 'annual', intent: 'subscription', catalogRevision: catalogRevision(c), expiresAt: new Date(NOW.getTime() + CATALOG_TTL_MS).toISOString() });
    const a = resolveCommercial(sel(withOffer), withOffer, NOW); expect(a.ok && a.preview).toMatchObject({ amountMinor: 699_000, offer: { id: 'ofr_aaaaaa', amountAfterMinor: 629_100, savingMinor: 69_900 } });
    // the visitor chose while the offer was live; it was rolled back: the old selection is stale, nothing is priced from a withdrawn offer
    expect(resolveCommercial(sel(withOffer), plain, NOW)).toMatchObject({ ok: false, code: 'CATALOG_STALE' });
    const b = resolveCommercial(sel(plain), plain, NOW); expect(b.ok && b.preview).toMatchObject({ offer: null, amountMinor: 699_000 });
    // a different plan or a monthly choice is not covered
    const m = resolveCommercial({ ...sel(withOffer), cadence: 'monthly' }, withOffer, NOW); expect(m.ok && m.preview).toMatchObject({ offer: null });
  });
  it('a channel-limited offer needs the channel on the selection', () => {
    const o = toPublic(offer({ scope: { countries: [], currencies: [], sectors: [], channels: ['partner-1'], plans: [], periods: [] } })); const c = catalog([o]);
    const s = { country: 'EG', currency: 'EGP', product: 'clinic', plan: 'lite', cadence: 'annual', intent: 'subscription', catalogRevision: catalogRevision(c), expiresAt: new Date(NOW.getTime() + CATALOG_TTL_MS).toISOString() };
    expect((resolveCommercial(s, c, NOW) as any).preview.offer).toBeNull(); expect((resolveCommercial({ ...s, channel: 'partner-1' }, c, NOW) as any).preview.offer.id).toBe('ofr_aaaaaa'); expect(resolveCommercial({ ...s, channel: 'a b' }, c, NOW)).toMatchObject({ ok: false, code: 'COMMERCIAL_INVALID' });
  });
});

describe('overlap', () => {
  it('two offers collide only when their periods and every scope dimension can meet', () => {
    const a = offer({ id: 'ofr_aaaaaa', scope: { countries: ['EG'], currencies: [], sectors: ['clinic'], channels: [], plans: [], periods: ['annual'] } });
    expect(overlaps(a, offer({ id: 'ofr_bbbbbb', scope: { countries: [], currencies: [], sectors: ['clinic'], channels: [], plans: ['lite'], periods: [] } }))).toBe(true);
    expect(overlaps(a, offer({ id: 'ofr_bbbbbb', scope: { countries: [], currencies: [], sectors: ['lab'], channels: [], plans: [], periods: [] } }))).toBe(false);
    expect(overlaps(a, offer({ id: 'ofr_bbbbbb', scope: { ...a.scope, periods: ['monthly'] } }))).toBe(false);
    expect(overlaps(a, offer({ id: 'ofr_bbbbbb', scope: a.scope, effectiveFrom: '2027-06-01T00:00:00Z' }))).toBe(true); // a has no end
    expect(overlaps(offer({ effectiveTo: '2026-12-31T00:00:00Z', scope: a.scope }), offer({ id: 'ofr_bbbbbb', scope: a.scope, effectiveFrom: '2027-01-01T00:00:00Z' }))).toBe(false);
  });
});

describe('who may do what', () => {
  it('marketing and operations draft and submit; only a super admin or a pricing publisher decides; nobody decides their own proposal; a plain user does nothing', () => {
    const own = { proposedBy: 'p1', createdBy: 'p1' };
    for (const r of ['marketing', 'kiorly_marketing', 'ops_admin', 'kiorly_ops', 'business_super_admin']) { expect(allowed([r], 'draft')).toBe(true); expect(allowed([r], 'submit')).toBe(true); expect(allowed([r], 'approve', own, 'x')).toBe(false); expect(allowed([r], 'rollback')).toBe(false); }
    expect(allowed(['super_admin'], 'approve', own, 'p2')).toBe(true); expect(allowed(['super_admin'], 'approve', own, 'p1')).toBe(false); expect(allowed(['platform_owner'], 'approve', own, 'p2')).toBe(true); expect(allowed(['pricing_publisher'], 'approve', own, 'p2')).toBe(true); expect(allowed(['pricing_publisher'], 'rollback')).toBe(true);
    expect(allowed(['finance'], 'read')).toBe(true); expect(allowed(['finance'], 'draft')).toBe(false);
    expect(allowed(['patient'], 'read')).toBe(false); expect(allowed([], 'draft')).toBe(false);
  });
});

function harness() {
  const rows = new Map<string, { value: any; version: number }>(); const audits: any[] = [];
  const prisma: any = {
    sitePlanSetting: {
      findUnique: async ({ where }: any) => { const r = rows.get(where.key); return r ? { key: where.key, ...structuredClone(r) } : null; },
      create: async ({ data }: any) => { if (rows.has(data.key)) throw Object.assign(new Error('dup'), { code: 'P2002' }); rows.set(data.key, { value: structuredClone(data.value), version: data.version }); },
      updateMany: async ({ where, data }: any) => { const r = rows.get(where.key); if (!r || r.version !== where.version) return { count: 0 }; rows.set(where.key, { value: structuredClone(data.value), version: data.version }); return { count: 1 }; },
    },
    auditLog: { create: async ({ data }: any) => { audits.push(data); } },
  };
  return { svc: new OffersService(prisma), audits, rows };
}
const user = (sub: string, ...roles: string[]): AuthUser => ({ sub, roles } as AuthUser);

describe('offer lifecycle (service)', () => {
  it('marketing drafts and submits; a different publisher approves; the offer goes live for new selections; rollback takes it out; every step is audited', async () => {
    const h = harness(); const mk = user('m1', 'marketing'); const pub = user('p1', 'pricing_publisher');
    const o = await h.svc.create(mk, input(), NOW); expect(o.status).toBe('DRAFT'); expect(o.appliesTo).toBe('NEW_SUBSCRIPTIONS');
    expect(await h.svc.live(NOW)).toEqual([]); // a draft is not public
    await h.svc.submit(mk, o.id, NOW); expect(await h.svc.live(new Date('2026-12-21T00:00:00Z'))).toEqual([]); // pending is not public
    await expect(h.svc.approve(mk, o.id, 'ok', NOW)).rejects.toMatchObject({ code: 'OFFER_FORBIDDEN' }); // marketing cannot approve
    await expect(h.svc.approve(user('m1', 'super_admin'), o.id, 'ok', NOW)).rejects.toMatchObject({ code: 'OFFER_FORBIDDEN' }); // not their own proposal
    const pub1 = await h.svc.approve(pub, o.id, 'looks right', NOW); expect(pub1.status).toBe('PUBLISHED'); expect(pub1.decidedBy).toBe('p1');
    expect(await h.svc.live(new Date('2026-12-19T00:00:00Z'))).toEqual([]); // before its start
    (h.svc as any).cache = undefined; expect((await h.svc.live(new Date('2026-12-21T00:00:00Z'))).map((x) => x.id)).toEqual([o.id]);
    await expect(h.svc.rollback(pub, o.id, '  ', NOW)).rejects.toMatchObject({ code: 'NOTE_REQUIRED' });
    await h.svc.rollback(pub, o.id, 'wrong sector', NOW); (h.svc as any).cache = undefined; expect(await h.svc.live(new Date('2026-12-21T00:00:00Z'))).toEqual([]);
    const l = await h.svc.list(pub); expect(l.offers[0]!.history.map((e) => e.action)).toEqual(['CREATED', 'SUBMITTED', 'APPROVED', 'ROLLED_BACK']);
    const acts = h.audits.map((a) => `${a.action}:${a.metadata.outcome}`);
    expect(acts).toEqual(expect.arrayContaining(['kiorly.offers.create:OK', 'kiorly.offers.submit:OK', 'kiorly.offers.approve:REFUSED', 'kiorly.offers.approve:OK', 'kiorly.offers.rollback:REFUSED', 'kiorly.offers.rollback:OK']));
  });
  it('refuses a start in the past (no retroactive offer), an overlap with a live offer, a second decision and an edit of anything but a draft', async () => {
    const h = harness(); const mk = user('m1', 'ops_admin'); const pub = user('p1', 'super_admin');
    const past = await h.svc.create(mk, input({ effectiveFrom: '2026-12-01T00:00:00Z' }), NOW); await h.svc.submit(mk, past.id, NOW);
    await expect(h.svc.approve(pub, past.id, undefined, NOW)).rejects.toMatchObject({ code: 'EFFECTIVE_IN_PAST' });
    const a = await h.svc.create(mk, input(), NOW); await h.svc.submit(mk, a.id, NOW); await h.svc.approve(pub, a.id, undefined, NOW);
    const b = await h.svc.create(mk, input({ value: 2000 }), NOW); await h.svc.submit(mk, b.id, NOW);
    await expect(h.svc.approve(pub, b.id, undefined, NOW)).rejects.toMatchObject({ code: 'OFFER_OVERLAP' });
    await h.svc.rollback(pub, a.id, 'replaced', NOW); await h.svc.approve(pub, b.id, undefined, NOW); // after the rollback the second can go out
    await expect(h.svc.approve(pub, b.id, undefined, NOW)).rejects.toMatchObject({ code: 'OFFER_STATE' });
    await expect(h.svc.edit(mk, b.id, input(), NOW)).rejects.toMatchObject({ code: 'OFFER_STATE' });
    await expect(h.svc.create(user('x', 'patient'), input(), NOW)).rejects.toMatchObject({ code: 'OFFER_FORBIDDEN' });
    await expect(h.svc.create(mk, input({ value: 0 }), NOW)).rejects.toMatchObject({ code: 'INVALID_OFFER' });
  });
  it('two people changing the offers at once: the second save is refused as stale, nothing is overwritten', async () => {
    const h = harness(); const mk = user('m1', 'marketing'); await h.svc.create(mk, input(), NOW);
    const first = (h.svc as any).load.bind(h.svc); let stale: any;
    (h.svc as any).load = async () => { const r = await first(); stale ??= r; return stale; }; // the second writer read an older version
    await h.svc.create(mk, input({ value: 500 }), NOW).catch(() => undefined); (h.svc as any).load = first;
    await expect(h.svc.create(mk, input({ value: 700 }), NOW).then(async () => { (h.svc as any).load = async () => stale; return h.svc.create(mk, input({ value: 800 }), NOW); })).rejects.toMatchObject({ code: 'OFFERS_STALE' });
  });
  it('an existing subscription is protected: the preview says so, the price rows are not part of the document, and appliesTo cannot be set', async () => {
    const h = harness(); const mk = user('m1', 'marketing');
    expect(await h.svc.preview(mk, input(), catalog())).toMatchObject({ existingSubscriptions: 'untouched' });
    await expect(h.svc.create(mk, input({ appliesTo: 'EXISTING_SUBSCRIPTIONS' }), NOW)).rejects.toMatchObject({ code: 'INVALID_OFFER' });
    const o = await h.svc.create(mk, input(), NOW); expect(JSON.stringify(h.rows.get('offers')!.value)).not.toMatch(/6990|699000|"prices"/); expect(o.appliesTo).toBe('NEW_SUBSCRIPTIONS');
  });
});
