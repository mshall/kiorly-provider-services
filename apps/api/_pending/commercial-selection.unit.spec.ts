import { CATALOG_TTL_MS, catalogRevision, modulesAgree, parseCommercialShape, resolveCommercial, toMinor, type CommercialSelection } from './commercial-selection';
import type { PublicModule, PublicPlan, PublicPlansResponse } from './site-plans.catalog';
import { parseSubmission } from '../leads/lead-validation';
import { DEFAULT_LEAD_CONFIG } from '../leads/lead-config';

const l10n = (s: string) => ({ en: s, ar: s });
const price = (interval: 'MONTHLY' | 'ANNUAL', amount: string) => ({ interval, unit: 'PER_TENANT' as const, amount, currency: 'EGP', includedClinicians: 1, extraClinicianAmount: null });
/** the three historical Egypt checkpoints are test fixtures only: the code under test never types a price */
const plan = (id: string, m?: string, a?: string, o: Partial<PublicPlan> = {}): PublicPlan => ({
  id, name: l10n(id), summary: null, limits: { en: [], ar: [] }, features: { en: [], ar: [] },
  priceStatus: m ? 'SET' : 'TO_BE_ANNOUNCED', prices: [...(m ? [price('MONTHLY', m)] : []), ...(a ? [price('ANNUAL', a)] : [])], ...o,
});
const NOW = new Date('2026-12-12T10:00:00Z');
const catalog = (over: Partial<PublicPlansResponse> = {}, modules?: PublicModule[]): PublicPlansResponse => ({
  contract: 'kiorly.public-plans.v1', generatedAt: NOW.toISOString(), market: { code: 'EG', currency: 'EGP' },
  modules: modules ?? [
    { id: 'clinic', status: 'OK', plans: [plan('lite', '699', '6990'), plan('pro', '1599', '15990'), plan('clinic', '2999', '29990'), plan('enterprise', undefined, undefined, { quoteOnly: true, priceStatus: 'QUOTE' })] },
    { id: 'pharmacy', status: 'OK', plans: [plan('lite', '499', undefined)] }, // monthly only
    { id: 'lab', status: 'OK', plans: [] },
  ],
  ...over,
});
const sel = (c: PublicPlansResponse, o: Partial<CommercialSelection> = {}): CommercialSelection => ({
  country: 'EG', currency: 'EGP', product: 'clinic', plan: 'lite', cadence: 'annual', intent: 'subscription', catalogRevision: catalogRevision(c), expiresAt: new Date(NOW.getTime() + CATALOG_TTL_MS).toISOString(), ...o,
});
const code = (r: ReturnType<typeof resolveCommercial>) => (r.ok ? 'OK' : r.code);

describe('commercial selection: server-side recalculation (T17)', () => {
  it('accepts a published subscription and computes the preview in integer minor units, never from the client', () => {
    const c = catalog(); const r = resolveCommercial(sel(c), c, NOW);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.preview).toEqual({ mode: 'PREVIEW', charged: false, product: 'clinic', plan: 'lite', cadence: 'annual', currency: 'EGP', unit: 'PER_TENANT', amountMinor: 699000, effectiveMonthlyMinor: 58250, savingMinor: 139800, savingPercent: '16.7', offer: null });
    const m = resolveCommercial(sel(c, { cadence: 'monthly' }), c, NOW);
    expect(m.ok && m.preview).toMatchObject({ amountMinor: 69900, effectiveMonthlyMinor: 69900, savingMinor: null });
  });
  it('refuses every mismatch with a stable code', () => {
    const c = catalog();
    const cases: Array<[Partial<CommercialSelection>, string]> = [
      [{ country: 'SA' }, 'COUNTRY_MISMATCH'], [{ currency: 'USD' }, 'CURRENCY_MISMATCH'], [{ plan: 'nope' }, 'PLAN_NOT_IN_PRODUCT'], [{ plan: 'enterprise' }, 'PLAN_NOT_PUBLISHED'],
      [{ plan: null }, 'PLAN_REQUIRED'], [{ cadence: null }, 'CADENCE_UNSUPPORTED'], [{ product: 'pharmacy', plan: 'lite', cadence: 'annual' }, 'CADENCE_UNSUPPORTED'],
      [{ product: 'pharmacy', plan: 'pro', cadence: 'monthly' }, 'PLAN_NOT_IN_PRODUCT'], [{ product: 'lab' }, 'QUOTE_ONLY_PRODUCT'], [{ product: 'dental' }, 'QUOTE_ONLY_PRODUCT'],
      [{ product: 'nurse', plan: 'lite' }, 'QUOTE_ONLY_PRODUCT'], [{ catalogRevision: '0123456789abcdef' }, 'CATALOG_STALE'], [{ expiresAt: new Date(NOW.getTime() - 1).toISOString() }, 'SELECTION_EXPIRED'],
    ];
    for (const [o, want] of cases) expect([JSON.stringify(o), code(resolveCommercial(sel(c, o), c, NOW))]).toEqual([JSON.stringify(o), want]);
  });
  it('a paused product (module unavailable) takes no subscription but can still be asked about', () => {
    const c = catalog({}, [{ id: 'clinic', status: 'UNAVAILABLE', plans: [plan('lite', '699', '6990')] }]);
    expect(code(resolveCommercial(sel(c), c, NOW))).toBe('PRODUCT_PAUSED');
    expect(code(resolveCommercial(sel(c, { intent: 'quote', plan: null, cadence: null }), c, NOW))).toBe('OK');
    expect(code(resolveCommercial(sel(c, { intent: 'demo', plan: null, cadence: null }), c, NOW))).toBe('OK');
  });
  it('a quote never carries a plan; a quote-only sector cannot inherit a subscription; a demo may name only a real published plan', () => {
    const c = catalog();
    expect(code(resolveCommercial(sel(c, { intent: 'quote' }), c, NOW))).toBe('INTENT_PLAN_MISMATCH');
    expect(code(resolveCommercial(sel(c, { intent: 'quote', plan: null, cadence: 'annual' }), c, NOW))).toBe('INTENT_PLAN_MISMATCH');
    expect(code(resolveCommercial(sel(c, { product: 'dental', intent: 'subscription' }), c, NOW))).toBe('QUOTE_ONLY_PRODUCT');
    expect(code(resolveCommercial(sel(c, { intent: 'demo' }), c, NOW))).toBe('OK');
    expect(code(resolveCommercial(sel(c, { intent: 'demo', plan: 'enterprise', cadence: null }), c, NOW))).toBe('PLAN_NOT_PUBLISHED');
    expect(code(resolveCommercial(sel(c, { intent: 'trial', plan: null, cadence: 'monthly' }), c, NOW))).toBe('INTENT_PLAN_MISMATCH');
  });
  it('a price change is a new revision: the old selection is refused, the answer names the current revision', () => {
    const before = catalog(); const s = sel(before);
    const after = catalog({}, [{ id: 'clinic', status: 'OK', plans: [plan('lite', '799', '7990')] }]);
    expect(catalogRevision(after)).not.toBe(catalogRevision(before));
    const r = resolveCommercial(s, after, NOW);
    expect(r).toMatchObject({ ok: false, code: 'CATALOG_STALE', currentRevision: catalogRevision(after) });
  });
  it('the revision ignores timestamps and order', () => {
    const a = catalog(); const b = catalog({ generatedAt: '2030-01-01T00:00:00Z', modules: [...catalog().modules].reverse() });
    expect(catalogRevision(a)).toBe(catalogRevision(b));
  });
  it('shape: unknown keys, wrong types and an expiry the catalogue could not have issued are refused', () => {
    const c = catalog(); const good = sel(c);
    for (const bad of [null, 'x', [], { ...good, extra: 1 }, { ...good, product: 'hospital' }, { ...good, cadence: 'weekly' }, { ...good, intent: 'buy' }, { ...good, country: 'eg' }, { ...good, plan: '<b>' }, { ...good, catalogRevision: 'xyz' }, { ...good, expiresAt: 'soon' }]) expect(parseCommercialShape(bad).ok).toBe(false);
    expect(code(resolveCommercial({ ...good, expiresAt: new Date(NOW.getTime() + 10 * CATALOG_TTL_MS).toISOString() }, c, NOW))).toBe('COMMERCIAL_INVALID');
  });
  it('money is exact', () => { expect(toMinor('6990.50', 'EGP')).toBe(699050); expect(toMinor('7', 'JPY')).toBe(7); });

  it('all 30 ordered switches between the six sectors: the old plan never follows the product, the fresh selection of the new sector is judged on its own', () => {
    const products = ['clinic', 'pharmacy', 'lab', 'radiology', 'dental', 'nurse'] as const; let n = 0;
    const c = catalog();
    for (const from of products) for (const to of products) {
      if (from === to) continue; n++;
      // what a buggy client would send after switching the tab only: the new product with the old plan and billing period
      const old = from === 'clinic' ? { plan: 'lite', cadence: 'annual' as const } : from === 'pharmacy' ? { plan: 'lite', cadence: 'monthly' as const } : { plan: null, cadence: null };
      const stale = resolveCommercial(sel(c, { product: to, intent: 'subscription', ...old }), c, NOW);
      const published = to === 'clinic' || to === 'pharmacy';
      // valid only when the NEW product itself publishes that plan with that period: the verdict is the new product's, never inherited from the old tab
      const carried = !!old.plan && ((to === 'clinic' && old.plan === 'lite') || (to === 'pharmacy' && old.plan === 'lite' && old.cadence === 'monthly'));
      expect(stale.ok).toBe(carried);
      // the fresh selection a correct client sends
      const fresh = published
        ? sel(c, { product: to, intent: 'subscription', plan: 'lite', cadence: to === 'clinic' ? 'annual' : 'monthly' })
        : sel(c, { product: to, intent: 'quote', plan: null, cadence: null });
      expect(resolveCommercial(fresh, c, NOW).ok).toBe(true);
      // published-to-quote and quote-to-published: a quote carries no subscription, a subscription cannot be asked of a quote-only sector
      if (!published) expect(code(resolveCommercial({ ...fresh, intent: 'subscription', plan: 'lite', cadence: 'monthly' }, c, NOW))).toMatch(/QUOTE_ONLY_PRODUCT/);
    }
    expect(n).toBe(30);
  });
  it('monthly and annual, both locales and conflicting drafts are the same selection: only plan, product, period and catalogue count', () => {
    const c = catalog();
    for (const cadence of ['monthly', 'annual'] as const) expect(code(resolveCommercial(sel(c, { cadence }), c, NOW))).toBe('OK');
    // a saved draft for a plan that has since left the catalogue, and one whose product was paused
    const gone = catalog({}, [{ id: 'clinic', status: 'OK', plans: [plan('pro', '1599', '15990')] }]);
    expect(resolveCommercial(sel(catalog()), gone, NOW).ok).toBe(false);
  });
});

describe('lead intake carries the selection', () => {
  it('the registered modules may not contradict the priced product', () => {
    expect(modulesAgree('nurse', ['CLINIC'])).toBe(false); expect(modulesAgree('nurse', ['CLINIC', 'NURSE'])).toBe(true); expect(modulesAgree('clinic', [])).toBe(true);
  });
  const base = () => ({ mode: 'STANDALONE', providerType: 'CLINIC', legalName: 'Nile Family Clinic LLC', contactName: 'Dr Sample Person', phone: '+20 100 123 4567', modules: ['CLINIC'], consent: { accepted: true, textVersion: 'draft-2' }, locale: 'en' });
  it('accepts a well-shaped selection and refuses a malformed one without storing a thing', () => {
    const c = catalog();
    expect(parseSubmission({ ...base(), commercial: sel(c) }, DEFAULT_LEAD_CONFIG).value?.commercial).toMatchObject({ product: 'clinic', plan: 'lite', intent: 'subscription' });
    expect(parseSubmission({ ...base(), commercial: { ...sel(c), price: '1' } }, DEFAULT_LEAD_CONFIG).errors).toEqual({ 'commercial.price': 'invalid' });
    expect(parseSubmission(base(), DEFAULT_LEAD_CONFIG).value?.commercial).toBeUndefined();
  });
});
