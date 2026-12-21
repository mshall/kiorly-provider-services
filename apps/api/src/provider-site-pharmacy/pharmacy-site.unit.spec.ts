import { AdapterError, OPERATIONS, checkAdapterDeclaration, type Quote, type RequestAck, type StatusView } from '../provider-sites/provider-sites-public';
import { cartEligibility, chooseFulfilment, checkSchedule, choosePayment, deriveAxes, hasImagePayload, pathAlong, parseRef, parseRxItems, refOf, rxRequestAllowed, effectiveUnit, type OrderSnapshot } from './pharmacy-site-core';
import { PHARMACY_OPERATIONS } from './pharmacy-site.adapter';
import { SITE_A, SITE_A_BR2, SITE_B, T0, branch, build, guest, item, passport } from './pharmacy-site.testkit';

type Env = ReturnType<typeof build>;
type Ex = StatusView & { pharmacy: Record<string, any> };
const ref = (sku: string, br = 'br-1') => refOf({ kind: 'ITEM', branchId: br, sku });
const brRef = (br: string) => refOf({ kind: 'BRANCH', branchId: br });
const contact = { name: 'Test Patient', phone: '+201000000001' };
const PICKUP = { method: 'PICKUP' };

async function code(p: Promise<unknown>): Promise<string> {
  try { await p; } catch (e) { const a = e as AdapterError; return String((a.detail as { code?: string } | undefined)?.code ?? a.code); }
  return 'NO_ERROR';
}
async function detail(p: Promise<unknown>): Promise<Record<string, any>> { try { await p; } catch (e) { return ((e as AdapterError).detail ?? {}) as Record<string, any>; } return {}; }

const quoteCart = (env: Env, o: { scope?: typeof SITE_A; actor?: ReturnType<typeof guest>; lines?: Array<[string, number]>; br?: string; fulfilment?: Record<string, unknown> } = {}) =>
  env.call<Quote>(o.scope ?? SITE_A, 'QUOTE', o.actor ?? guest(), { serviceRefs: [], lines: (o.lines ?? [['sku-a', 1]]).map(([s, q]) => ({ ref: ref(s, o.br ?? 'br-1'), qty: q })), fulfilment: o.fulfilment ?? PICKUP });
async function order(env: Env, o: { scope?: typeof SITE_A; actor?: ReturnType<typeof guest>; lines?: Array<[string, number]>; br?: string; fulfilment?: Record<string, unknown>; idem?: string; payload?: Record<string, unknown> } = {}) {
  const scope = o.scope ?? SITE_A; const actor = o.actor ?? guest();
  const quote = await quoteCart(env, o);
  const ack = await env.call<RequestAck>(scope, 'REQUEST', actor, { quoteId: quote.quoteId, contact, payload: { ...(o.fulfilment?.method === 'DELIVERY' ? { address: { line1: '1 Fictional Road' } } : {}), ...(o.payload ?? {}) } }, o.idem ?? `k-${quote.quoteId}`);
  return { quote, ack };
}
const status = (env: Env, scope: typeof SITE_A, actor: ReturnType<typeof guest>, id: string) => env.call<Ex | null>(scope, 'STATUS', actor, { requestId: id });
const orderIdOf = (env: Env, requestId: string) => [...env.store.recs.values()].find((r) => r.requestId === requestId)!.backendOrderId!;

describe('pure rules', () => {
  it('refs round-trip and reject anything outside the grammar', () => {
    for (const r of [ref('sku-a'), brRef('br-1')]) expect(refOf(parseRef(r)!)).toBe(r);
    for (const bad of ['', 'x', 'ph-item:', 'ph-item:br-1', 'ph-item:br-1/', 'ph-item:br-1/a/b', 'ph-branch:a b', `ph-item:${'a'.repeat(200)}/x`, 'ph-item:../x']) expect(parseRef(bad)).toBeNull();
    expect(parseRef(undefined)).toBeNull(); expect(parseRef({} as never)).toBeNull();
  });
  it('controlled and prescription-only products never go in a cart; unknown market permission disables regulated sale', () => {
    const b = branch('b'); const off = branch('b', { onlineSale: 'UNKNOWN' });
    expect(cartEligibility(item('b', 's'), b)).toEqual({ ok: true });
    expect(cartEligibility(item('b', 's', { controlled: true }), b)).toEqual({ ok: false, code: 'ITEM_CONTROLLED' });
    expect(cartEligibility(item('b', 's', { rxRequired: true }), b)).toEqual({ ok: false, code: 'ITEM_PRESCRIPTION_ONLY' });
    expect(cartEligibility(item('b', 's'), off)).toEqual({ ok: false, code: 'ONLINE_SALE_NOT_PERMITTED' });
    expect(rxRequestAllowed(branch('b', { onlineSale: 'REVIEW_ONLY' }))).toBe(true);
    expect(rxRequestAllowed(off)).toBe(false); expect(rxRequestAllowed(branch('b', { onlineSale: 'DISABLED' }))).toBe(false);
  });
  it('a promotion applies only when the site permits it, has not ended and is really lower', () => {
    const i = item('b', 's', { promotion: { ref: 'promo-1', priceMinor: 8_000, endsAt: '2026-12-22T00:00:00Z' } });
    expect(effectiveUnit(i, ['promo-1'], T0)).toEqual({ unitMinor: 8_000, promotionRef: 'promo-1' });
    expect(effectiveUnit(i, [], T0).unitMinor).toBe(10_000);
    expect(effectiveUnit(i, ['promo-1'], new Date('2026-12-23T00:00:00Z')).unitMinor).toBe(10_000);
    expect(effectiveUnit(item('b', 's', { promotion: { ref: 'p', priceMinor: 12_000, endsAt: null } }), ['p'], T0).unitMinor).toBe(10_000);
  });
  it('fulfilment: pickup and delivery need the branch and the site, delivery needs a served area; the site may serve fewer areas, never more', () => {
    const b = branch('b'); const c = { leadTimeMinutes: 0, maxAdvanceDays: 3, pickup: true, delivery: true, deliveryAreaRefs: [] as string[], paymentMethodRefs: [], promotionRefs: [] };
    expect(chooseFulfilment(b, c, 'PICKUP', undefined)).toMatchObject({ ok: true, feeMinor: 0 });
    expect(chooseFulfilment(b, c, 'DELIVERY', 'zone-near')).toMatchObject({ ok: true, feeMinor: 3000 });
    expect(chooseFulfilment(b, c, 'DELIVERY', undefined)).toEqual({ ok: false, code: 'AREA_REQUIRED' });
    expect(chooseFulfilment(b, { ...c, deliveryAreaRefs: ['zone-near'] }, 'DELIVERY', 'zone-far')).toEqual({ ok: false, code: 'AREA_NOT_SERVED' });
    expect(chooseFulfilment(b, c, 'DELIVERY', 'zone-moon')).toEqual({ ok: false, code: 'AREA_NOT_SERVED' });
    expect(chooseFulfilment(b, { ...c, delivery: false }, 'DELIVERY', 'zone-near')).toEqual({ ok: false, code: 'DELIVERY_NOT_AVAILABLE' });
    expect(chooseFulfilment(branch('b', { open: false }), c, 'PICKUP', undefined)).toEqual({ ok: false, code: 'BRANCH_CLOSED' });
    expect(chooseFulfilment(b, c, 'DRONE', undefined)).toEqual({ ok: false, code: 'METHOD_INVALID' });
  });
  it('scheduled preparation respects the lead time, the preparation time and the advance window', () => {
    const c = { leadTimeMinutes: 60, maxAdvanceDays: 2, pickup: true, delivery: true, deliveryAreaRefs: [], paymentMethodRefs: [], promotionRefs: [] };
    const t = (mins: number) => new Date(T0.getTime() + mins * 60_000).toISOString();
    expect(checkSchedule(undefined, c, 30, T0)).toEqual({ ok: true, at: null });
    expect(checkSchedule(t(30), c, 30, T0)).toEqual({ ok: false, code: 'SCHEDULE_TOO_SOON' });
    expect(checkSchedule(t(90), c, 30, T0)).toMatchObject({ ok: true });
    expect(checkSchedule(t(3 * 24 * 60), c, 30, T0)).toEqual({ ok: false, code: 'SCHEDULE_TOO_FAR' });
    expect(checkSchedule('tomorrow-ish', c, 30, T0)).toEqual({ ok: false, code: 'SCHEDULE_INVALID' });
  });
  it('cash on delivery only for a delivery of a cart, where branch, site and the pharmacy system all allow it', () => {
    const b = branch('b'); const c = { leadTimeMinutes: 0, maxAdvanceDays: 3, pickup: true, delivery: true, deliveryAreaRefs: [], paymentMethodRefs: [] as string[], promotionRefs: [] };
    expect(choosePayment('COD', b, c, 'DELIVERY', 'CART', true)).toEqual({ ok: true, method: 'COD' });
    expect(choosePayment('COD', b, c, 'PICKUP', 'CART', true)).toMatchObject({ ok: false });
    expect(choosePayment('COD', b, c, 'DELIVERY', 'RX', true)).toMatchObject({ ok: false });
    expect(choosePayment('COD', branch('b', { codEligible: false }), c, 'DELIVERY', 'CART', true)).toMatchObject({ ok: false });
    expect(choosePayment('COD', b, { ...c, paymentMethodRefs: ['CARD'] }, 'DELIVERY', 'CART', true)).toMatchObject({ ok: false });
    expect(choosePayment('COD', b, c, 'DELIVERY', 'CART', false)).toMatchObject({ ok: false });
    expect(choosePayment(undefined, b, c, 'PICKUP', 'CART', false)).toEqual({ ok: true, method: 'ONLINE' });
    expect(choosePayment('BITCOIN', b, c, 'PICKUP', 'CART', true)).toEqual({ ok: false, code: 'PAYMENT_METHOD_INVALID' });
  });
  it('prescription intake never carries images or documents', () => {
    expect(hasImagePayload({ note: 'x', items: [{ name: 'a' }] })).toBe(false);
    expect(hasImagePayload({ image: 'abc' })).toBe(true); expect(hasImagePayload({ nested: { photo: 'x' } })).toBe(true); expect(hasImagePayload({ note: 'data:image/png;base64,AAAA' })).toBe(true);
    expect(hasImagePayload({ vaultRecordRef: 'rec_123456' })).toBe(false);
    expect(parseRxItems([])).toEqual({ ok: false, code: 'RX_ITEMS_REQUIRED' });
    expect(parseRxItems([{ name: '' }])).toEqual({ ok: false, code: 'RX_ITEMS_INVALID' });
    expect(parseRxItems([{ name: ' <b>Drug</b> ', quantity: 2 }])).toEqual({ ok: true, items: [{ name: 'Drug', quantity: 2 }] });
  });
  it('the axes never imply each other and a jumped-ahead snapshot is walked through every state', () => {
    const base: OrderSnapshot = { orderId: 'o', status: 'DISPENSED', paymentStatus: 'PAID', paymentMethod: 'ONLINE', lines: [], subtotalMinor: 0, deliveryFeeMinor: 0, totalMinor: 0, currency: 'EGP', review: { state: 'NONE', question: null, proposals: [], revisionId: null, revisedTotalMinor: null, reason: null }, reservation: { held: false, expiresAt: null }, deliveryFailed: false, refundMinor: 0, version: 1, updatedAt: T0.toISOString() };
    expect(deriveAxes({ ...base, status: 'PAID' })).toMatchObject({ request: 'RECEIVED', fulfillment: 'NOT_STARTED', release: 'NOT_RELEASED' });
    expect(deriveAxes({ ...base, status: 'READY' })).toMatchObject({ request: 'CONFIRMED', fulfillment: 'PREPARED', release: 'NOT_RELEASED' });
    expect(deriveAxes({ ...base, status: 'DISPENSED' })).toMatchObject({ fulfillment: 'COMPLETED', release: 'RELEASED' });
    expect(deriveAxes({ ...base, status: 'OUT_FOR_DELIVERY', deliveryFailed: true })).toMatchObject({ stage: 'DELIVERY_FAILED', fulfillment: 'FAILED' });
    expect(pathAlong('fulfillment', 'NOT_STARTED', 'COMPLETED')).toEqual(['IN_PROGRESS', 'PREPARED', 'HANDED_OVER', 'COMPLETED']);
    expect(pathAlong('payment', 'PENDING', 'REFUNDED')).toEqual(['PAID', 'REFUND_PENDING', 'REFUNDED']);
    expect(pathAlong('request', 'CONFIRMED', 'DECLINED')).toEqual([]);
  });
});

describe('adapter declaration and gateway rules', () => {
  it('declares every operation, with the reason for the one it does not support', () => {
    const env = build();
    expect(checkAdapterDeclaration(env.adapter)).toEqual([]);
    for (const op of OPERATIONS) expect(PHARMACY_OPERATIONS[op]).toBeDefined();
    expect(PHARMACY_OPERATIONS.CONFIRM).toMatchObject({ support: 'UNSUPPORTED' });
  });
  it('CONFIRM is refused: only the pharmacist accepts an order', async () => {
    const env = build(); const { ack } = await order(env);
    expect(await code(env.call(SITE_A, 'CONFIRM', guest(), { requestId: ack.requestId }, 'k-confirm'))).toBe('UNSUPPORTED');
  });
  it('client money is rejected and a mutating call needs an idempotency key', async () => {
    const env = build();
    expect(await code(env.call(SITE_A, 'QUOTE', guest(), { serviceRefs: [], lines: [{ ref: ref('sku-a'), qty: 1, price: 1 }], fulfilment: PICKUP }))).toBe('CLIENT_PRICE_REJECTED');
    const q = await quoteCart(env);
    expect(await code(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact }))).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect(await code(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact, payload: { total: 1 } }, 'k1'))).toBe('CLIENT_PRICE_REJECTED');
  });
});

describe('public catalogue (permitted products only)', () => {
  it('lists only products a person may buy online: never prescription-only, never controlled, no stock counts', async () => {
    const env = build();
    const r = await env.call<{ items: Array<Record<string, any>>; nextCursor: string | null }>(SITE_A, 'PUBLIC_CATALOG', guest(), { category: 'products' });
    const skus = r.items.map((i) => i.ref);
    expect(skus).toEqual(expect.arrayContaining([ref('sku-a'), ref('sku-b'), ref('sku-a', 'br-2')]));
    expect(skus).not.toContain(ref('sku-rx')); expect(skus).not.toContain(ref('sku-ctl'));
    expect(JSON.stringify(r)).not.toMatch(/sellableQty|onHand|qtyOnHand|activeIngredient\":\"fictional-ingredient\".*rx/);
    expect(r.items.every((i) => i.availability === 'IN_STOCK' || i.availability === 'OUT_OF_STOCK')).toBe(true);
    expect(await env.call(SITE_A, 'SERVICE_DETAIL', guest(), { ref: ref('sku-rx') })).toBeNull();
    expect(await env.call(SITE_A, 'SERVICE_DETAIL', guest(), { ref: ref('sku-ctl') })).toBeNull();
  });
  it('supports search, categories, unit and pack, branch and pagination', async () => {
    const env = build();
    const s = await env.call<{ items: Array<Record<string, any>> }>(SITE_A, 'PUBLIC_CATALOG', guest(), { search: 'sku-b' });
    expect(s.items.map((i) => i.ref)).toEqual([ref('sku-b')]);
    expect(s.items[0]).toMatchObject({ pack: 'box of 20', unit: 'box', category: 'cold', priceMinor: 25_000, currency: 'EGP', purchasable: true });
    const c = await env.call<{ items: Array<Record<string, any>> }>(SITE_A, 'PUBLIC_CATALOG', guest(), { category: 'categories' });
    expect(c.items).toEqual(expect.arrayContaining([{ kind: 'CATEGORY', code: 'cold', itemCount: 1 }, { kind: 'CATEGORY', code: 'pain', itemCount: 2 }]));
    const cold = await env.call<{ items: Array<Record<string, any>> }>(SITE_A, 'PUBLIC_CATALOG', guest(), { category: 'cold' });
    expect(cold.items.map((i) => i.ref)).toEqual([ref('sku-b')]);
    const b = await env.call<{ items: Array<Record<string, any>> }>(SITE_A, 'PUBLIC_CATALOG', guest(), { category: 'branches' });
    expect(b.items.map((x) => x.ref)).toEqual([brRef('br-1'), brRef('br-2')]);
    const one = await env.call<{ items: Array<Record<string, any>> }>(SITE_A, 'PUBLIC_CATALOG', guest(), { branchRef: brRef('br-2') });
    expect(one.items.map((i) => i.ref)).toEqual([ref('sku-a', 'br-2')]);
  });
  it('shows availability as a state: out of stock is shown, not hidden, and cannot be added to a cart', async () => {
    const env = build(); env.backend.onHand.set('br-1|sku-b', 0);
    const r = await env.call<{ items: Array<Record<string, any>> }>(SITE_A, 'PUBLIC_CATALOG', guest(), { search: 'sku-b' });
    expect(r.items[0]).toMatchObject({ availability: 'OUT_OF_STOCK', purchasable: false });
    expect(await code(quoteCart(env, { lines: [['sku-b', 1]] }))).toBe('ITEM_UNAVAILABLE');
  });
  it('promotions show only when the site permits them', async () => {
    const env = build(); env.backend.catalogue.set('br-1|sku-a', item('br-1', 'sku-a', { promotion: { ref: 'promo-1', priceMinor: 7_000, endsAt: null } }));
    let r = await env.call<{ items: Array<Record<string, any>> }>(SITE_A, 'PUBLIC_CATALOG', guest(), { branchRef: brRef('br-1'), search: 'sku-a' });
    expect(r.items[0]).toMatchObject({ priceMinor: 10_000 }); expect(r.items[0]!.promotion).toBeUndefined();
    env.facts.v!.controls!.promotionRefs = ['promo-1'];
    r = await env.call(SITE_A, 'PUBLIC_CATALOG', guest(), { branchRef: brRef('br-1'), search: 'sku-a' });
    expect(r.items[0]).toMatchObject({ priceMinor: 7_000, listPriceMinor: 10_000, promotion: { ref: 'promo-1' } });
    expect((await quoteCart(env)).total.amountMinor).toBe(7_000);
  });
  it('the site of one branch sees only its branch; another organisation sees nothing of it', async () => {
    const env = build();
    const r2 = await env.call<{ items: Array<Record<string, any>> }>(SITE_A_BR2, 'PUBLIC_CATALOG', guest(), {});
    expect(r2.items.map((i) => i.ref)).toEqual([ref('sku-a', 'br-2')]);
    expect(await code(quoteCart(env, { scope: SITE_A_BR2, lines: [['sku-a', 1]], br: 'br-1' }))).toBe('BRANCH_NOT_FOUND');
    expect(await env.call(SITE_B, 'SERVICE_DETAIL', guest(), { ref: ref('sku-a') })).toBeNull();
    expect(await code(quoteCart(env, { scope: SITE_B, lines: [['sku-a', 1]] }))).toBe('BRANCH_NOT_FOUND');
    const b = await env.call<{ items: Array<Record<string, any>> }>(SITE_B, 'PUBLIC_CATALOG', guest(), {});
    expect(b.items.map((i) => i.ref)).toEqual([ref('sku-z', 'br-9')]);
  });
  it('a site with no pharmacy behind it is refused, and a site that does not serve takes no order', async () => {
    const env = build();
    expect(await code(env.call({ siteId: 'site-x', organizationId: 'org-x', branchId: null }, 'PUBLIC_CATALOG', guest(), {}))).toBe('PHARMACY_NOT_CONNECTED');
    env.facts.v = { ...env.facts.v!, siteServes: false };
    expect(await code(quoteCart(env))).toBe('SITE_NOT_SERVING');
  });
});

describe('quote: priced on the server, with fees included', () => {
  it('prices from the pharmacy, lists the delivery fee, and binds the quote to the person', async () => {
    const env = build();
    const q = await quoteCart(env, { lines: [['sku-a', 2], ['sku-b', 1]], fulfilment: { method: 'DELIVERY', areaRef: 'zone-near' } });
    expect(q.total).toEqual({ amountMinor: 2 * 10_000 + 25_000 + 3000, currency: 'EGP' });
    expect(q.mandatoryFees).toEqual([{ code: 'DELIVERY', amount: { amountMinor: 3000, currency: 'EGP' } }]);
    expect(q.estimate).toBe(false); expect(q.cancellationTerms).toBeTruthy();
    expect(await code(env.call(SITE_A, 'REQUEST', guest('other-session'), { quoteId: q.quoteId, contact }, 'k-x'))).toBe('QUOTE_NOT_FOUND');
    expect(await code(env.call(SITE_A_BR2, 'REQUEST', guest(), { quoteId: q.quoteId, contact }, 'k-y'))).toBe('QUOTE_NOT_FOUND');
  });
  it('refuses carts it cannot sell: prescription-only (routed to a request), controlled (no hint), more than one branch, bad quantity, unserved area', async () => {
    const env = build();
    const d = await detail(quoteCart(env, { lines: [['sku-rx', 1]] }));
    expect(d).toMatchObject({ code: 'ITEM_NOT_FOR_CART', route: 'PRESCRIPTION_REQUEST' });
    const c = await detail(quoteCart(env, { lines: [['sku-ctl', 1]] }));
    expect(c.code).toBe('ITEM_NOT_FOR_CART'); expect(c.route).toBeUndefined();
    expect(await code(env.call(SITE_A, 'QUOTE', guest(), { serviceRefs: [], lines: [{ ref: ref('sku-a', 'br-1'), qty: 1 }, { ref: ref('sku-a', 'br-2'), qty: 1 }], fulfilment: PICKUP }))).toBe('ONE_BRANCH_PER_ORDER');
    expect(await code(quoteCart(env, { lines: [['sku-a', 0]] }))).toBe('QTY_INVALID');
    expect(await code(quoteCart(env, { lines: [['sku-a', 21]] }))).toBe('QTY_INVALID');
    expect(await code(quoteCart(env, { fulfilment: { method: 'DELIVERY' } }))).toBe('AREA_REQUIRED');
    env.facts.v!.controls!.deliveryAreaRefs = ['zone-near'];
    expect(await code(quoteCart(env, { fulfilment: { method: 'DELIVERY', areaRef: 'zone-far' } }))).toBe('AREA_NOT_SERVED');
    expect(await code(quoteCart(env, { lines: [['sku-zzz', 1]] }))).toBe('ITEM_NOT_FOUND');
  });
  it('where lawful online sale is unknown, the cart is disabled and the person is routed to the branch contact', async () => {
    const env = build();
    for (const s of ['UNKNOWN', 'DISABLED', 'REVIEW_ONLY'] as const) {
      env.backend.branchesBy.set('br-1', { ...env.backend.branchesBy.get('br-1')!, onlineSale: s });
      const d = await detail(quoteCart(env)); expect(d).toMatchObject({ code: 'ONLINE_SALE_NOT_PERMITTED', contactPhone: '+20200000001' });
    }
    const res = await env.call<{ options: unknown[]; emptyReason: string }>(SITE_A, 'AVAILABLE_RESOURCES', guest(), { serviceRef: brRef('br-1'), from: T0.toISOString(), to: T0.toISOString() });
    expect(res.emptyReason).toBe('NONE');
  });
  it('fulfilment options: pickup, delivery zones with fees, closed branch and paused service are explicit', async () => {
    const env = build();
    const r = await env.call<{ options: Array<Record<string, any>>; emptyReason: string }>(SITE_A, 'AVAILABLE_RESOURCES', guest(), { serviceRef: brRef('br-1'), from: T0.toISOString(), to: T0.toISOString() });
    expect(r.options.map((o) => o.method)).toEqual(['PICKUP', 'DELIVERY', 'DELIVERY']); expect(r.options[1]).toMatchObject({ areaRef: 'zone-near', feeMinor: 3000 });
    env.backend.branchesBy.set('br-1', { ...env.backend.branchesBy.get('br-1')!, open: false });
    expect((await env.call<{ emptyReason: string }>(SITE_A, 'AVAILABLE_RESOURCES', guest(), { serviceRef: brRef('br-1'), from: '', to: '' })).emptyReason).toBe('BRANCH_CLOSED');
    env.backend.branchesBy.set('br-1', { ...env.backend.branchesBy.get('br-1')!, open: true, onlineSale: 'UNKNOWN' });
    expect((await env.call<{ emptyReason: string }>(SITE_A, 'AVAILABLE_RESOURCES', guest(), { serviceRef: brRef('br-1'), from: '', to: '' })).emptyReason).toBe('SERVICE_PAUSED');
    expect((await env.call<{ emptyReason: string }>(SITE_B, 'AVAILABLE_RESOURCES', guest(), { serviceRef: brRef('br-1'), from: '', to: '' })).emptyReason).toBe('NO_AVAILABILITY');
  });
  it('scheduled preparation is validated against the site controls and the branch preparation time', async () => {
    const env = build();
    const at = (m: number) => new Date(T0.getTime() + m * 60_000).toISOString();
    expect(await code(quoteCart(env, { fulfilment: { ...PICKUP, scheduledFor: at(10) } }))).toBe('SCHEDULE_TOO_SOON');
    expect(await code(quoteCart(env, { fulfilment: { ...PICKUP, scheduledFor: at(5 * 24 * 60) } }))).toBe('SCHEDULE_TOO_FAR');
    const q = await quoteCart(env, { fulfilment: { ...PICKUP, scheduledFor: at(120) } });
    const { ack } = await order(env, { fulfilment: { ...PICKUP, scheduledFor: at(120) } });
    expect(q.quoteId).toBeTruthy();
    expect(((await status(env, SITE_A, guest(), ack.requestId))!).pharmacy.scheduledFor).toBe(at(120));
  });
});

describe('eligible product cart: request to receipt', () => {
  it('web order paid online, accepted, ready and handed over: one sale, one movement set, one journal, one receipt, claimable', async () => {
    const env = build(); const b = env.backend;
    const { ack } = await order(env, { lines: [['sku-a', 2]] });
    expect(ack).toMatchObject({ state: 'RECEIVED', paymentRequired: true });
    let s = (await status(env, SITE_A, guest(), ack.requestId))!;
    expect(s).toMatchObject({ request: 'RECEIVED', payment: 'PENDING', fulfillment: 'NOT_STARTED', release: 'NOT_RELEASED' });
    expect(s.pharmacy.stage).toBe('AWAITING_PAYMENT'); expect(s.pharmacy.actions).toContain('CANCEL');
    const ref1 = await env.call<{ reference: string }>(SITE_A, 'PAYMENT_REFERENCE', guest(), { requestId: ack.requestId }, 'k-pay');
    expect(ref1.reference).toMatch(/^pay-/);
    const id = orderIdOf(env, ack.requestId);
    b.pay(id); s = (await status(env, SITE_A, guest(), ack.requestId))!;
    expect(s).toMatchObject({ request: 'UNDER_REVIEW', payment: 'PAID' }); expect(s.pharmacy.stage).toBe('WITH_PHARMACIST');
    b.pharmacistAccept(id); s = (await status(env, SITE_A, guest(), ack.requestId))!;
    expect(s).toMatchObject({ request: 'CONFIRMED', payment: 'PAID', fulfillment: 'IN_PROGRESS', release: 'NOT_RELEASED' }); expect(s.pharmacy.reservation.held).toBe(true);
    expect(b.atp('br-1', 'sku-a')).toBe(3);
    b.markReady(id); s = (await status(env, SITE_A, guest(), ack.requestId))!;
    expect(s).toMatchObject({ fulfillment: 'PREPARED', release: 'NOT_RELEASED' }); expect(s.pharmacy.stage).toBe('READY_FOR_PICKUP');
    b.handover(id); s = (await status(env, SITE_A, guest(), ack.requestId))!;
    expect(s).toMatchObject({ request: 'CONFIRMED', payment: 'PAID', fulfillment: 'COMPLETED', release: 'RELEASED' });
    expect(b.sales.filter((x) => x.orderId === id)).toHaveLength(1); expect(b.movements).toEqual([{ saleId: b.sales[0]!.saleId, sku: 'sku-a', qty: 2 }]);
    expect(b.journal).toHaveLength(1); expect(b.receipts).toHaveLength(1); expect(b.onHand.get('br-1|sku-a')).toBe(3);
    expect(s.pharmacy.receipt).toMatchObject({ receiptNo: expect.stringMatching(/^RCP-/), claimed: false, totalMinor: 20_000, claimCode: expect.any(String) });
    expect(s.pharmacy.source).toEqual({ channel: 'DIRECT', commercialSource: 'KIORLY_DIRECT' });
  });
  it('a duplicate pickup, a repeated status read and a print retry add nothing: still one sale, one movement set, one journal, one receipt', async () => {
    const env = build(); const b = env.backend; const { ack } = await order(env); const id = orderIdOf(env, ack.requestId);
    b.pay(id); b.pharmacistAccept(id); b.markReady(id);
    expect(b.handover(id).duplicate).toBe(false); expect(b.handover(id).duplicate).toBe(true); expect(b.handover(id).duplicate).toBe(true);
    expect(b.printReceipt(id)).toEqual({ receipts: 1, prints: 1 }); expect(b.printReceipt(id)).toEqual({ receipts: 1, prints: 2 });
    const r1 = (await status(env, SITE_A, guest(), ack.requestId))!; const r2 = (await status(env, SITE_A, guest(), ack.requestId))!;
    expect(r1.pharmacy.receipt.receiptNo).toBe(r2.pharmacy.receipt.receiptNo);
    expect(b.sales).toHaveLength(1); expect(b.movements).toHaveLength(1); expect(b.journal).toHaveLength(1); expect(b.receipts).toHaveLength(1);
  });
  it('an idempotent replay of the same request returns the same order; a different quote under the same key is refused', async () => {
    const env = build(); const q = await quoteCart(env);
    const a1 = await env.call<RequestAck>(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact }, 'same-key');
    const a2 = await env.call<RequestAck>(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact }, 'same-key');
    expect(a2).toEqual(a1); expect(env.backend.orders.size).toBe(1);
    // a replay that bypasses the gateway's own store (another process) still resolves to the stored order
    const again = await env.svc.request({ siteId: SITE_A.siteId, organizationId: SITE_A.organizationId, branchId: null, product: 'PHARMACY', locale: 'ar', correlationId: 'c2', idempotencyKey: 'same-key', source: 'DIRECT', actor: guest() }, { quoteId: q.quoteId, contact });
    expect(again.requestId).toBe(a1.requestId); expect(env.backend.orders.size).toBe(1); expect(env.backend.placeCalls).toBe(1);
    const q2 = await quoteCart(env, { lines: [['sku-b', 1]] });
    expect(await code(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q2.quoteId, contact }, 'same-key'))).toBe('IDEMPOTENCY_MISMATCH');
  });
  it('a lost response from the pharmacy never creates a second order: the retry finds the first', async () => {
    const env = build(); const q = await quoteCart(env); env.backend.loseResponseAfterPlace = true;
    expect(await code(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact }, 'retry-key'))).toBe('ADAPTER_FAILED');
    expect(env.backend.orders.size).toBe(1); expect(env.store.recs.size).toBe(0);
    const ack = await env.call<RequestAck>(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact }, 'retry-key');
    expect(env.backend.orders.size).toBe(1); expect(env.store.recs.size).toBe(1); expect(ack.state).toBe('RECEIVED');
  });
  it('a lost payment callback is repaired by the reconcile job: the pharmacy already took the money', async () => {
    const env = build(); const { ack } = await order(env); const id = orderIdOf(env, ack.requestId);
    env.backend.pay(id); env.backend.pharmacistAccept(id); env.backend.markReady(id); env.backend.handover(id);
    const r = await env.svc.reconcile(); expect(r.checked).toBe(1); expect(r.changed).toBe(1);
    expect(env.store.recs.get(ack.requestId)!.journey).toMatchObject({ payment: 'PAID', fulfillment: 'COMPLETED', release: 'RELEASED' });
    expect((await env.svc.reconcile()).changed).toBe(0);
  });
  it('the price changing between quote and request stops the request before anything exists, and a fresh quote works', async () => {
    const env = build(); const q = await quoteCart(env, { lines: [['sku-a', 2]] });
    env.backend.catalogue.set('br-1|sku-a', item('br-1', 'sku-a', { priceMinor: 12_500 }));
    const d = await detail(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact }, 'k-pc'));
    expect(d).toMatchObject({ code: 'PRICE_CHANGED', previousTotalMinor: 20_000, newTotalMinor: 25_000 });
    expect(env.backend.orders.size).toBe(0); expect(env.store.recs.size).toBe(0);
    const q2 = await quoteCart(env, { lines: [['sku-a', 2]] }); expect(q2.total.amountMinor).toBe(25_000);
    const ack = await env.call<RequestAck>(SITE_A, 'REQUEST', guest(), { quoteId: q2.quoteId, contact }, 'k-pc2'); expect(ack.state).toBe('RECEIVED');
  });
  it('a price the pharmacy itself refuses (moved after the site checked) is reported and leaves nothing behind', async () => {
    const env = build(); const q = await quoteCart(env); env.backend.refusePrice = true;
    expect(await code(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact }, 'k-r'))).toBe('PRICE_CHANGED');
    expect(env.store.recs.size).toBe(0);
  });
  it('an expired quote, a bad contact and an image in the payload are refused', async () => {
    const env = build(); const q = await quoteCart(env);
    expect(await code(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact: { name: 'x', phone: 'abc' } }, 'k1'))).toBe('CONTACT_INVALID');
    expect(await code(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact, payload: { photo: 'data:image/png;base64,AAAA' } }, 'k2'))).toBe('RX_IMAGE_NOT_ACCEPTED_HERE');
    env.setNow(new Date(T0.getTime() + 11 * 60_000));
    expect(await code(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact }, 'k3'))).toBe('QUOTE_EXPIRED');
  });
  it('cancel before preparation refunds a paid order exactly once; after acceptance it is refused', async () => {
    const env = build(); const b = env.backend; const { ack } = await order(env); const id = orderIdOf(env, ack.requestId); b.pay(id);
    const s = (await env.call<Ex>(SITE_A, 'CANCEL', guest(), { requestId: ack.requestId }, 'k-cancel'))!;
    expect(s).toMatchObject({ request: 'CANCELLED', payment: 'REFUNDED' }); expect(b.refunds).toEqual([id]);
    await status(env, SITE_A, guest(), ack.requestId); await env.svc.reconcile(); expect(b.refunds).toEqual([id]);
    const o2 = await order(env, { idem: 'second' }); const id2 = orderIdOf(env, o2.ack.requestId); b.pay(id2); b.pharmacistAccept(id2);
    expect(await code(env.call(SITE_A, 'CANCEL', guest(), { requestId: o2.ack.requestId }, 'k-cancel2'))).toBe('NOT_CANCELLABLE');
  });
});

describe('website and cashier cannot both sell the last item', () => {
  it('accepted web order holds the last unit: the cashier cannot sell it, and exactly one sale results', async () => {
    const env = build(); const b = env.backend; const { ack } = await order(env, { lines: [['sku-b', 1]] }); const id = orderIdOf(env, ack.requestId);
    b.pay(id); b.pharmacistAccept(id);
    expect(() => b.cashierSell('br-1', 'sku-b', 1)).toThrow('Not enough sellable stock');
    b.markReady(id); b.handover(id); await status(env, SITE_A, guest(), ack.requestId);
    expect(b.sales).toHaveLength(1); expect(b.sales[0]!.channel).toBe('WEB'); expect(b.onHand.get('br-1|sku-b')).toBe(0);
  });
  it('cashier sells the last unit first: the site stops a new order, and an order already waiting is declined and refunded once', async () => {
    const env = build(); const b = env.backend; const { ack } = await order(env, { lines: [['sku-b', 1]] }); const id = orderIdOf(env, ack.requestId); b.pay(id);
    expect(b.cashierSell('br-1', 'sku-b', 1).channel).toBe('CASHIER');
    expect(() => b.pharmacistAccept(id)).toThrow('None of the requested items can be reserved');
    b.pharmacistReject(id, 'OUT_OF_STOCK');
    const s = (await status(env, SITE_A, guest(), ack.requestId))!;
    expect(s).toMatchObject({ request: 'DECLINED', payment: 'REFUNDED' }); expect(b.refunds).toEqual([id]);
    await status(env, SITE_A, guest(), ack.requestId); expect(b.refunds).toEqual([id]); expect(b.sales).toHaveLength(1);
    expect(await code(quoteCart(env, { lines: [['sku-b', 1]] }))).toBe('ITEM_UNAVAILABLE');
    const q = await detail(quoteCart(env, { lines: [['sku-b', 1]] })); expect(q.refs).toEqual([ref('sku-b')]);
  });
  it('stock that disappears between quote and request is caught at request time', async () => {
    const env = build(); const q = await quoteCart(env, { lines: [['sku-b', 1]] }); env.backend.cashierSell('br-1', 'sku-b', 1);
    expect(await code(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact }, 'k-last'))).toBe('ITEM_UNAVAILABLE');
    expect(env.backend.orders.size).toBe(0);
  });
  it('an anonymous in-store sale needs no Passport, no site and no patient', () => {
    const env = build(); const s = env.backend.cashierSell('br-1', 'sku-a', 1);
    expect(s).toMatchObject({ channel: 'CASHIER', orderId: null }); expect(env.store.recs.size).toBe(0);
    expect(env.backend.sales).toHaveLength(1); expect(env.backend.receipts).toHaveLength(1);
  });
  it('two web orders for the last unit: the pharmacist can accept only one', async () => {
    const env = build(); const b = env.backend;
    const o1 = await order(env, { lines: [['sku-b', 1]], idem: 'a' }); const o2 = await order(env, { lines: [['sku-b', 1]], actor: guest('sess-2'), idem: 'b' });
    const i1 = orderIdOf(env, o1.ack.requestId); const i2 = orderIdOf(env, o2.ack.requestId);
    b.pharmacistAccept(i1); expect(() => b.pharmacistAccept(i2)).toThrow('None of the requested items can be reserved');
  });
});

describe('pharmacist outcomes', () => {
  it('partial fulfilment: only what was accepted is dispensed, the receipt shows it, the rest is refunded', async () => {
    const env = build(); const b = env.backend; const { ack } = await order(env, { lines: [['sku-a', 5]] }); const id = orderIdOf(env, ack.requestId);
    b.pay(id); b.cashierSell('br-1', 'sku-a', 3); b.pharmacistAccept(id);
    let s = (await status(env, SITE_A, guest(), ack.requestId))!; expect(s.pharmacy.stage).toBe('PARTIALLY_ACCEPTED'); expect(s.pharmacy.lines[0]).toMatchObject({ qty: 5, qtyAccepted: 2 });
    b.markReady(id); b.handover(id); s = (await status(env, SITE_A, guest(), ack.requestId))!;
    expect(s.pharmacy.stage).toBe('PARTIALLY_FULFILLED'); expect(s.pharmacy.receipt).toMatchObject({ totalMinor: 20_000, refundMinor: 30_000, lines: [{ name: 'Product sku-a', qty: 2, unitPriceMinor: 10_000 }] });
    expect(s.payment).toBe('REFUNDED'); expect(b.sales.filter((x) => x.orderId === id)).toHaveLength(1);
  });
  it('a rejected prescription request: declined, nothing charged, nothing reserved', async () => {
    const env = build(); const b = env.backend;
    const q = await env.call<Quote>(SITE_A, 'QUOTE', guest(), { serviceRefs: [], path: 'RX', branchRef: brRef('br-1'), rxItems: [{ name: 'Fictional Rx Drug', strength: '10 mg', quantity: 1 }], fulfilment: PICKUP });
    expect(q).toMatchObject({ estimate: true, total: { amountMinor: 0 } });
    const ack = await env.call<RequestAck>(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact, payload: { note: 'for my father' } }, 'k-rx');
    expect(ack.state).toBe('UNDER_REVIEW'); const id = orderIdOf(env, ack.requestId);
    let s = (await status(env, SITE_A, guest(), ack.requestId))!; expect(s.pharmacy.stage).toBe('WITH_PHARMACIST'); expect(s.request).toBe('UNDER_REVIEW');
    b.pharmacistReject(id, 'PRESCRIPTION_NOT_VALID');
    s = (await status(env, SITE_A, guest(), ack.requestId))!;
    expect(s).toMatchObject({ request: 'DECLINED', payment: 'PENDING', fulfillment: 'NOT_STARTED' }); expect(b.refunds).toEqual([]); expect(b.sales).toHaveLength(0);
    expect(await code(env.call(SITE_A, 'PAYMENT_REFERENCE', guest(), { requestId: ack.requestId }, 'k-p'))).toBe('PAYMENT_NOT_YET');
  });
  it('a prescription request is never shown publicly and never takes an image; with no signed prescription and no review intake it routes to the branch contact', async () => {
    const env = build();
    expect(await code(env.call(SITE_A, 'QUOTE', guest(), { serviceRefs: [], path: 'RX', branchRef: brRef('br-1'), rxItems: [], fulfilment: PICKUP }))).toBe('RX_ITEMS_REQUIRED');
    const q = await env.call<Quote>(SITE_A, 'QUOTE', guest(), { serviceRefs: [], path: 'RX', branchRef: brRef('br-1'), rxItems: [{ name: 'Drug' }], fulfilment: PICKUP });
    expect(await code(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact, payload: { prescriptionImage: 'x' } }, 'k1'))).toBe('RX_IMAGE_NOT_ACCEPTED_HERE');
    env.backend.caps.rxIntake = false;
    const d = await detail(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact }, 'k2')); expect(d).toMatchObject({ code: 'PRESCRIPTION_ROUTE_TO_CONTACT', contactPhone: '+20200000001' });
    expect(await code(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact, payload: { vaultRecordRef: 'rec_123456' } }, 'k3'))).toBe('SIGN_IN_REQUIRED');
    const pub = JSON.stringify(await env.call(SITE_A, 'PUBLIC_CATALOG', guest(), {})); expect(pub).not.toContain('Drug');
    expect(env.backend.orders.size).toBe(0);
  });
  it('unknown market permission disables even the prescription request and routes to the permitted contact; review-only allows only the request', async () => {
    const env = build();
    env.backend.branchesBy.set('br-1', { ...env.backend.branchesBy.get('br-1')!, onlineSale: 'UNKNOWN' });
    const d = await detail(env.call(SITE_A, 'QUOTE', guest(), { serviceRefs: [], path: 'RX', branchRef: brRef('br-1'), rxItems: [{ name: 'Drug' }], fulfilment: PICKUP }));
    expect(d).toMatchObject({ code: 'PRESCRIPTION_ROUTE_TO_CONTACT', contactPhone: '+20200000001' });
    const list = await env.call<{ items: Array<Record<string, any>> }>(SITE_A, 'PUBLIC_CATALOG', guest(), { category: 'branches' });
    expect(list.items[0]).toMatchObject({ orderOnline: false, prescriptionRequests: false, contactOnly: true });
    env.backend.branchesBy.set('br-1', { ...env.backend.branchesBy.get('br-1')!, onlineSale: 'REVIEW_ONLY' });
    const q = await env.call<Quote>(SITE_A, 'QUOTE', guest(), { serviceRefs: [], path: 'RX', branchRef: brRef('br-1'), rxItems: [{ name: 'Drug' }], fulfilment: PICKUP });
    expect(q.estimate).toBe(true);
  });
  it('clarification, approved alternative, revised quote and payment after approval: nothing is substituted or charged without the patient saying yes', async () => {
    const env = build(); const b = env.backend;
    const q = await env.call<Quote>(SITE_A, 'QUOTE', passport(), { serviceRefs: [], path: 'RX', branchRef: brRef('br-1'), rxItems: [{ name: 'Fictional Brand X' }], fulfilment: PICKUP });
    const ack = await env.call<RequestAck>(SITE_A, 'REQUEST', passport(), { quoteId: q.quoteId, contact: undefined, payload: { vaultRecordRef: 'rec_123456' } }, 'k-dlg').catch((e) => e);
    expect((ack as AdapterError).detail?.code).toBe('CONTACT_INVALID');
    const ack2 = await env.call<RequestAck>(SITE_A, 'REQUEST', passport(), { quoteId: q.quoteId, contact, payload: {} }, 'k-dlg2'); const id = orderIdOf(env, ack2.requestId);
    b.orders.get(id)!.lines[0]!.sku = 'sku-a';
    b.pharmacistClarify(id, 'Which strength?');
    let s = (await status(env, SITE_A, passport(), ack2.requestId))!; expect(s.pharmacy.stage).toBe('CLARIFICATION_NEEDED'); expect(s.pharmacy.review.question).toBe('Which strength?'); expect(s.request).toBe('UNDER_REVIEW');
    s = await env.call(SITE_A, 'FULFILLMENT', passport(), { requestId: ack2.requestId, step: 'ANSWER_CLARIFICATION', payload: { answer: '500 mg' } }, 'k-ans');
    expect(s.pharmacy.stage).toBe('WITH_PHARMACIST');
    b.pharmacistPropose(id, { proposalId: 'alt-1', text: 'Fictional Generic X', priceMinor: 9_000 });
    s = (await status(env, SITE_A, passport(), ack2.requestId))!; expect(s.pharmacy.stage).toBe('ALTERNATIVE_PROPOSED'); expect(s.pharmacy.actions).toEqual(expect.arrayContaining(['CONFIRM_ALTERNATIVE', 'DECLINE_ALTERNATIVE']));
    expect(await code(env.call(SITE_A, 'FULFILLMENT', passport(), { requestId: ack2.requestId, step: 'CONFIRM_ALTERNATIVE', payload: { proposalId: 'alt-404' } }, 'k-bad'))).toBe('PROPOSAL_NOT_FOUND');
    expect(b.orders.get(id)!.lines[0]!.name).toBe('Fictional Brand X');
    s = await env.call(SITE_A, 'FULFILLMENT', passport(), { requestId: ack2.requestId, step: 'CONFIRM_ALTERNATIVE', payload: { proposalId: 'alt-1' } }, 'k-alt');
    expect(b.orders.get(id)!.lines[0]!.name).toBe('Fictional Generic X');
    b.pharmacistRevise(id, 'rev-1', [{ name: 'Fictional Generic X', qty: 2, unitPriceMinor: 9_000, sku: 'sku-a' }]);
    s = (await status(env, SITE_A, passport(), ack2.requestId))!; expect(s.pharmacy.stage).toBe('REVISED_QUOTE'); expect(s.pharmacy.review.revisedTotalMinor).toBe(18_000);
    expect(await code(env.call(SITE_A, 'FULFILLMENT', passport(), { requestId: ack2.requestId, step: 'ACCEPT_REVISED_QUOTE', payload: { revisionId: 'rev-0' } }, 'k-stale'))).toBe('REVISION_STALE');
    s = await env.call(SITE_A, 'FULFILLMENT', passport(), { requestId: ack2.requestId, step: 'ACCEPT_REVISED_QUOTE', payload: { revisionId: 'rev-1' } }, 'k-rev');
    expect(s.pharmacy.actions).toContain('PAY'); expect(s.payment).toBe('PENDING');
    const ref2 = await env.call<{ reference: string }>(SITE_A, 'PAYMENT_REFERENCE', passport(), { requestId: ack2.requestId }, 'k-pay'); expect(ref2.reference).toBe(`pay-${id}`);
    b.pay(id); b.pharmacistAccept(id); b.markReady(id); b.handover(id);
    s = (await status(env, SITE_A, passport(), ack2.requestId))!; expect(s).toMatchObject({ request: 'CONFIRMED', payment: 'PAID', fulfillment: 'COMPLETED', release: 'RELEASED' });
    expect(b.sales).toHaveLength(1); expect(b.refunds).toEqual([]);
  });
  it('the dialogue is declared unsupported, not faked, when the pharmacy system cannot do it', async () => {
    const env = build(); env.backend.caps.reviewDialogue = false;
    const q = await env.call<Quote>(SITE_A, 'QUOTE', guest(), { serviceRefs: [], path: 'RX', branchRef: brRef('br-1'), rxItems: [{ name: 'Drug' }], fulfilment: PICKUP });
    const ack = await env.call<RequestAck>(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact }, 'k1'); env.backend.pharmacistClarify(orderIdOf(env, ack.requestId), 'Which?');
    expect(await code(env.call(SITE_A, 'FULFILLMENT', guest(), { requestId: ack.requestId, step: 'ANSWER_CLARIFICATION', payload: { answer: 'x' } }, 'k2'))).toBe('UNSUPPORTED');
    expect(await code(env.call(SITE_A, 'FULFILLMENT', guest(), { requestId: ack.requestId, step: 'REDELIVER' }, 'k3'))).toBe('STEP_NOT_AVAILABLE');
    expect(await code(env.call(SITE_A, 'FULFILLMENT', guest(), { requestId: ack.requestId, step: 'TELEPORT' }, 'k4'))).toBe('STEP_UNKNOWN');
  });
});

describe('delivery, cash on delivery and failed delivery', () => {
  it('delivery order carries the zone fee and needs an address; a failed delivery is its own state and can be retried or cancelled with a refund', async () => {
    const env = build(); const b = env.backend;
    const f = { method: 'DELIVERY', areaRef: 'zone-far' };
    const q = await quoteCart(env, { fulfilment: f }); expect(q.total.amountMinor).toBe(18_000);
    expect(await code(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact }, 'k-noaddr'))).toBe('ADDRESS_REQUIRED');
    const { ack } = await order(env, { fulfilment: f, idem: 'k-del' }); const id = orderIdOf(env, ack.requestId);
    b.pay(id); b.pharmacistAccept(id); b.markReady(id); b.outForDelivery(id);
    let s = (await status(env, SITE_A, guest(), ack.requestId))!; expect(s.pharmacy.stage).toBe('OUT_FOR_DELIVERY'); expect(s.fulfillment).toBe('PREPARED');
    b.failDelivery(id); s = (await status(env, SITE_A, guest(), ack.requestId))!;
    expect(s).toMatchObject({ fulfillment: 'FAILED', request: 'CONFIRMED' }); expect(s.pharmacy.stage).toBe('DELIVERY_FAILED'); expect(s.pharmacy.actions).toEqual(expect.arrayContaining(['REDELIVER', 'CANCEL']));
    s = await env.call(SITE_A, 'FULFILLMENT', guest(), { requestId: ack.requestId, step: 'REDELIVER' }, 'k-redeliver');
    expect(s.pharmacy.stage).toBe('OUT_FOR_DELIVERY'); expect(s.fulfillment).toBe('PREPARED');
    b.handover(id); s = (await status(env, SITE_A, guest(), ack.requestId))!; expect(s).toMatchObject({ fulfillment: 'COMPLETED', release: 'RELEASED' }); expect(b.sales).toHaveLength(1);
    expect(s.pharmacy.receipt.totalMinor).toBe(18_000);
  });
  it('a delivery that cannot be completed and is cancelled is refunded once and the held stock is released', async () => {
    const env = build(); const b = env.backend; const { ack } = await order(env, { fulfilment: { method: 'DELIVERY', areaRef: 'zone-near' }, idem: 'k-fd' }); const id = orderIdOf(env, ack.requestId);
    b.pay(id); b.pharmacistAccept(id); b.markReady(id); b.outForDelivery(id); b.failDelivery(id); await status(env, SITE_A, guest(), ack.requestId);
    // the pharmacy ends the order (cannot reach the patient): rejected after being out for delivery
    b.pharmacistReject(id, 'DELIVERY_FAILED');
    const s = (await status(env, SITE_A, guest(), ack.requestId))!;
    expect(s).toMatchObject({ request: 'CANCELLED', payment: 'REFUNDED' }); expect(b.refunds).toEqual([id]); expect(b.atp('br-1', 'sku-a')).toBe(5);
    await env.svc.reconcile(); expect(b.refunds).toEqual([id]); expect(b.sales).toHaveLength(0);
  });
  it('cash on delivery: no online payment, only for delivery where eligible; refused otherwise', async () => {
    const env = build(); const b = env.backend; const f = { method: 'DELIVERY', areaRef: 'zone-near' };
    const { ack } = await order(env, { fulfilment: f, payload: { paymentMethod: 'COD' }, idem: 'k-cod' }); expect(ack.paymentRequired).toBe(false);
    const id = orderIdOf(env, ack.requestId); let s = (await status(env, SITE_A, guest(), ack.requestId))!;
    expect(s).toMatchObject({ payment: 'NOT_REQUIRED' }); expect(s.pharmacy.paymentMethod).toBe('COD');
    expect(await code(env.call(SITE_A, 'PAYMENT_REFERENCE', guest(), { requestId: ack.requestId }, 'k-cp'))).toBe('PAYMENT_NOT_REQUIRED_NOW');
    b.pharmacistAccept(id); b.markReady(id); b.outForDelivery(id); b.handover(id); s = (await status(env, SITE_A, guest(), ack.requestId))!; expect(s).toMatchObject({ fulfillment: 'COMPLETED', payment: 'NOT_REQUIRED' });
    const q = await quoteCart(env);
    expect(await code(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact, payload: { paymentMethod: 'COD' } }, 'k-cod2'))).toBe('COD_NOT_ELIGIBLE');
    const q2 = await quoteCart(env, { fulfilment: f }); env.backend.caps.cod = false;
    expect(await code(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q2.quoteId, contact, payload: { paymentMethod: 'COD', address: { line1: 'x' } } }, 'k-cod3'))).toBe('COD_NOT_ELIGIBLE');
  });
});

describe('ownership, isolation and claim', () => {
  it('another guest, another site and another organisation cannot read, cancel or step a request', async () => {
    const env = build(); const { ack } = await order(env);
    expect(await status(env, SITE_A, guest('sess-2'), ack.requestId)).toBeNull();
    expect(await status(env, SITE_B, guest(), ack.requestId)).toBeNull();
    expect(await status(env, SITE_A_BR2, guest(), ack.requestId)).toBeNull();
    expect(await code(env.call(SITE_A, 'CANCEL', guest('sess-2'), { requestId: ack.requestId }, 'k-c'))).toBe('REQUEST_NOT_FOUND');
    expect(await code(env.call(SITE_A, 'FULFILLMENT', guest('sess-2'), { requestId: ack.requestId, step: 'REDELIVER' }, 'k-f'))).toBe('REQUEST_NOT_FOUND');
    expect(await code(env.call(SITE_A, 'PAYMENT_REFERENCE', guest('sess-2'), { requestId: ack.requestId }, 'k-p'))).toBe('REQUEST_NOT_FOUND');
    expect(await status(env, SITE_A, guest(), ack.requestId)).not.toBeNull();
  });
  it('a guest keeps the receipt by claiming it with Passport: the right code, once, and nobody else', async () => {
    const env = build(); const b = env.backend; const { ack } = await order(env); const id = orderIdOf(env, ack.requestId);
    b.pay(id); b.pharmacistAccept(id); b.markReady(id); b.handover(id);
    const s = (await status(env, SITE_A, guest(), ack.requestId))!; const claimCode = s.pharmacy.receipt.claimCode as string; expect(claimCode).toHaveLength(12);
    expect(await code(env.call(SITE_A, 'FULFILLMENT', guest(), { requestId: ack.requestId, step: 'CLAIM_RECEIPT', payload: { claimCode } }, 'k1'))).toBe('SIGN_IN_REQUIRED');
    expect(await code(env.call(SITE_A, 'FULFILLMENT', passport(), { requestId: ack.requestId, step: 'CLAIM_RECEIPT', payload: { claimCode: 'wrong-code-00' } }, 'k2'))).toBe('CLAIM_INVALID');
    expect(await code(env.call(SITE_B, 'FULFILLMENT', passport(), { requestId: ack.requestId, step: 'CLAIM_RECEIPT', payload: { claimCode } }, 'k3'))).toBe('CLAIM_INVALID');
    const claimed = await env.call<Ex>(SITE_A, 'FULFILLMENT', passport('u-1'), { requestId: ack.requestId, step: 'CLAIM_RECEIPT', payload: { claimCode } }, 'k4');
    expect(claimed.pharmacy.receipt).toMatchObject({ claimed: true, claimCode: null });
    expect(await code(env.call(SITE_A, 'FULFILLMENT', passport('u-2'), { requestId: ack.requestId, step: 'CLAIM_RECEIPT', payload: { claimCode } }, 'k5'))).toBe('CLAIM_INVALID');
    expect(await status(env, SITE_A, guest(), ack.requestId)).toBeNull();
    expect((await status(env, SITE_A, passport('u-1'), ack.requestId))!.pharmacy.receipt.receiptNo).toBe(s.pharmacy.receipt.receiptNo);
    expect(b.sales).toHaveLength(1);
  });
  it('a signed-in patient owns the order from the start and gets a portal handoff bound to the site', async () => {
    const env = build(); const { ack } = await order(env, { actor: passport('u-7') });
    expect((await status(env, SITE_A, passport('u-7'), ack.requestId))!.pharmacy.receipt).toBeNull();
    const h = await env.call<{ url: string; audience: { siteId: string } }>(SITE_A, 'PORTAL_HANDOFF', passport('u-7'), { requestId: ack.requestId }, 'k-h');
    expect(h.url.startsWith('https://')).toBe(true); expect(h.audience.siteId).toBe(SITE_A.siteId); expect(env.handoffs[0]).toEqual({ intent: 'PORTAL', returnPath: `/patient/pharmacy/${ack.requestId}` });
    const g = await env.call<{ url: string }>(SITE_A, 'PORTAL_HANDOFF', guest(), {}, 'k-h2'); expect(g.url).toBeTruthy(); expect(env.handoffs[1]!.intent).toBe('SIGN_IN');
    expect(await code(env.call(SITE_A, 'PORTAL_HANDOFF', guest('sess-9'), { requestId: ack.requestId }, 'k-h3'))).toBe('REQUEST_NOT_FOUND');
  });
  it('direct orders carry no marketplace commission by default', async () => {
    const env = build(); const { ack } = await order(env);
    expect(env.store.recs.get(ack.requestId)).toMatchObject({ source: 'DIRECT', commercialSource: 'KIORLY_DIRECT' });
  });
});

describe('reorder with fresh checks', () => {
  it('a completed cart order can be reordered at today\'s price and stock; a prescription order needs a new review', async () => {
    const env = build(); const b = env.backend; const { ack } = await order(env, { lines: [['sku-a', 2]] }); const id = orderIdOf(env, ack.requestId);
    expect(await code(env.call(SITE_A, 'QUOTE', guest(), { serviceRefs: [], reorderOf: ack.requestId }))).toBe('REORDER_NOT_PERMITTED');
    b.pay(id); b.pharmacistAccept(id); b.markReady(id); b.handover(id); await status(env, SITE_A, guest(), ack.requestId);
    b.catalogue.set('br-1|sku-a', item('br-1', 'sku-a', { priceMinor: 11_000 }));
    const q = await env.call<Quote>(SITE_A, 'QUOTE', guest(), { serviceRefs: [], reorderOf: ack.requestId, fulfilment: PICKUP });
    expect(q.total.amountMinor).toBe(22_000);
    b.onHand.set('br-1|sku-a', 1);
    expect(await code(env.call(SITE_A, 'QUOTE', guest(), { serviceRefs: [], reorderOf: ack.requestId, fulfilment: PICKUP }))).toBe('ITEM_UNAVAILABLE');
    env.backend.branchesBy.set('br-1', { ...env.backend.branchesBy.get('br-1')!, onlineSale: 'UNKNOWN' });
    expect(await code(env.call(SITE_A, 'QUOTE', guest(), { serviceRefs: [], reorderOf: ack.requestId, fulfilment: PICKUP }))).toBe('ONLINE_SALE_NOT_PERMITTED');
    expect(await code(env.call(SITE_A, 'QUOTE', guest('sess-2'), { serviceRefs: [], reorderOf: ack.requestId, fulfilment: PICKUP }))).toBe('REQUEST_NOT_FOUND');
  });
  it('a prescription request is never reordered silently', async () => {
    const env = build(); const b = env.backend;
    const q = await env.call<Quote>(SITE_A, 'QUOTE', guest(), { serviceRefs: [], path: 'RX', branchRef: brRef('br-1'), rxItems: [{ name: 'Drug' }], fulfilment: PICKUP });
    const ack = await env.call<RequestAck>(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact }, 'k1'); b.pharmacistReject(orderIdOf(env, ack.requestId), 'x');
    expect(await code(env.call(SITE_A, 'QUOTE', guest(), { serviceRefs: [], reorderOf: ack.requestId, fulfilment: PICKUP }))).toBe('RX_REORDER_NEEDS_REVIEW');
  });
});

describe('late money and compensations run once', () => {
  it('a payment that arrives after the order was cancelled is refunded by the platform, once, and the journey ends refunded', async () => {
    const env = build(); const b = env.backend; const { ack } = await order(env); const id = orderIdOf(env, ack.requestId);
    await env.call(SITE_A, 'CANCEL', guest(), { requestId: ack.requestId }, 'k-c'); b.pay(id);
    const s = (await status(env, SITE_A, guest(), ack.requestId))!; expect(s).toMatchObject({ request: 'CANCELLED', payment: 'REFUNDED' }); expect(b.refunds).toEqual([id]);
    await env.svc.reconcile(); expect(b.refunds).toEqual([id]);
  });
  it('a rejection with money held runs the refund compensation once even if status is read many times', async () => {
    const env = build(); const b = env.backend; const { ack } = await order(env); const id = orderIdOf(env, ack.requestId); b.pay(id); b.pharmacistReject(id, 'x');
    await Promise.all([status(env, SITE_A, guest(), ack.requestId), status(env, SITE_A, guest(), ack.requestId), env.svc.reconcile()]);
    await status(env, SITE_A, guest(), ack.requestId);
    expect(b.refunds).toEqual([id]);
    expect(env.store.recs.get(ack.requestId)!.journey.payment).toBe('REFUNDED');
  });
  it('a failing refund is not marked done: the next read tries again', async () => {
    const env = build(); const b = env.backend; const { ack } = await order(env); const id = orderIdOf(env, ack.requestId); b.pay(id); b.pharmacistReject(id, 'x');
    const real = b.refund.bind(b); let n = 0; b.refund = async (...a: Parameters<typeof real>) => { if (n++ === 0) throw new Error('provider down'); return real(...a); };
    await expect(status(env, SITE_A, guest(), ack.requestId)).rejects.toThrow('provider down');
    const s = (await status(env, SITE_A, guest(), ack.requestId))!; expect(s.payment).toBe('REFUNDED'); expect(b.refunds).toEqual([id]);
  });
});
