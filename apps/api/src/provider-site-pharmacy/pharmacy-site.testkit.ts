import { AdapterGateway, type CallContext } from '../provider-sites/provider-sites-public';
import { isOpenJourney, type BackendLine, type BackendStatus, type BranchFacts, type ItemFacts, type OrderSnapshot, type PaymentMethod } from './pharmacy-site-core';
import { PharmacyBackendError, PharmacyStoreConflict, type Capabilities, type PharmacyBackend, type PharmacySiteDeps, type PharmacySiteStore, type PharmacyTarget, type PlaceCartInput, type SiteFacts, type SiteOrderRecord, type SiteScope, type StoredQuote, type SubmitRxInput } from './pharmacy-site.ports';
import { PharmacySiteAdapter } from './pharmacy-site.adapter';
import { PharmacySiteService } from './pharmacy-site.service';

/** Synthetic fixtures only: fictional pharmacies, products and patients. No real data. */
export const SITE_A: SiteScope = { siteId: 'site-a', organizationId: 'org-a', branchId: null };
export const SITE_A_BR2: SiteScope = { siteId: 'site-a2', organizationId: 'org-a', branchId: 'br-2' };
export const SITE_B: SiteScope = { siteId: 'site-b', organizationId: 'org-b', branchId: null };
export const T0 = new Date('2026-12-21T08:00:00Z');

export const branch = (id: string, o: Partial<BranchFacts> = {}): BranchFacts => ({
  branchId: id, nameEn: `Pharmacy ${id}`, nameAr: null, addressEn: 'Fictional street 1', addressAr: null, phone: '+20200000001', market: 'EG', onlineSale: 'ENABLED', open: true, pickup: true, deliveryEnabled: true,
  zones: [{ ref: 'zone-near', nameEn: 'Near', nameAr: null, feeMinor: 3000 }, { ref: 'zone-far', nameEn: 'Far', nameAr: null, feeMinor: 8000 }], prepMinutes: 30, currency: 'EGP', codEligible: true, ...o,
});
export const item = (branchId: string, sku: string, o: Partial<ItemFacts> = {}): ItemFacts => ({
  branchId, sku, nameEn: `Product ${sku}`, nameAr: null, activeIngredient: 'fictional-ingredient', strength: '500 mg', form: 'tablet', pack: 'box of 20', unit: 'box', category: 'pain', priceMinor: 10_000, rxRequired: false, controlled: false,
  available: true, sellableQty: null, promotion: null, ...o,
});

interface FOrder {
  id: string; ref: string; branchId: string; orgId: string; sub: string; path: 'CART' | 'RX'; status: BackendStatus; payment: OrderSnapshot['paymentStatus']; paymentMethod: PaymentMethod; method: string;
  lines: BackendLine[]; deliveryFeeMinor: number; review: OrderSnapshot['review']; reserved: Map<string, number>; deliveryFailed: boolean; refundMinor: number; version: number; updatedAt: string; saleId: string | null; receiptPrints: number; scheduledFor: string | null;
}
export interface Sale { saleId: string; branchId: string; channel: 'WEB' | 'CASHIER'; orderId: string | null; lines: Array<{ sku: string; qty: number }>; totalMinor: number }

/**
 * A fake of the Kiorly Pharmacy system with ONE stock position per branch and product that the website order and the cashier both draw on, with the same lot-level exclusion the real
 * system has: stock is reserved when the pharmacist accepts (FEFO reservation through a dispensing) and consumed at hand-over; the cashier can only sell what is not reserved.
 * It produces exactly one sale, one movement set, one journal entry and one receipt per dispensed order, however often a hand-over or a print is repeated.
 */
export class FakePharmacy implements PharmacyBackend {
  caps: Capabilities = { cod: true, rxIntake: true, reviewDialogue: true, scheduledPreparation: true };
  /** siteId -> branch ids (what the identity mapping says belongs to the site) */
  scopes = new Map<string, string[]>();
  branchesBy = new Map<string, BranchFacts & { orgId: string }>();
  catalogue = new Map<string, ItemFacts>();
  onHand = new Map<string, number>();
  orders = new Map<string, FOrder>(); byRef = new Map<string, string>();
  sales: Sale[] = []; movements: Array<{ saleId: string; sku: string; qty: number }> = []; journal: Array<{ saleId: string; totalMinor: number }> = []; receipts: Array<{ saleId: string; receiptNo: string }> = [];
  refunds: string[] = []; releases: string[] = []; cancelCalls = 0; placeCalls = 0;
  seq = 0; now: () => Date = () => T0;
  /** Simulates the response of the pharmacy being lost after the order was created. */
  loseResponseAfterPlace = false;
  /** Simulates the pharmacy refusing a price the site thought it had (the price moved between quote and order). */
  refusePrice = false;
  /** When true a rejection does not refund by itself (the site must run the compensation). Real PharmacyService refunds inside the status move. */
  autoRefund = false;
  capabilities() { return this.caps; }
  async scope(s: SiteScope): Promise<PharmacyTarget> { return { registrationId: 'reg-1', branchIds: this.scopes.get(s.siteId) ?? [] }; }
  private inScope(t: PharmacyTarget, branchId: string) { return t.branchIds.includes(branchId) ? this.branchesBy.get(branchId) ?? null : null; }
  async branch(t: PharmacyTarget, id: string) { const b = this.inScope(t, id); return b ? { ...b } : null; }
  async branches(t: PharmacyTarget) { return t.branchIds.map((id) => this.branchesBy.get(id)).filter((b): b is BranchFacts & { orgId: string } => !!b).map((b) => ({ ...b })); }
  key = (b: string, s: string) => `${b}|${s}`;
  atp(branchId: string, sku: string): number { const hand = this.onHand.get(this.key(branchId, sku)) ?? 0; let res = 0; for (const o of this.orders.values()) if (o.branchId === branchId) res += o.reserved.get(sku) ?? 0; return hand - res; }
  async items(t: PharmacyTarget, branchId: string, q: { search?: string; skus?: string[] }) {
    if (!this.inScope(t, branchId)) return [];
    return [...this.catalogue.values()].filter((i) => i.branchId === branchId && (!q.skus || q.skus.includes(i.sku)) && (!q.search || i.nameEn.toLowerCase().includes(q.search.toLowerCase())))
      .map((i) => { const atp = this.atp(branchId, i.sku); return { ...i, available: atp > 0, sellableQty: atp }; });
  }
  private snap(o: FOrder): OrderSnapshot {
    const subtotal = o.lines.reduce((s, l) => s + l.qty * l.unitPriceMinor, 0);
    const held = o.reserved.size > 0 && ['ACCEPTED', 'PARTIALLY_ACCEPTED'].includes(o.status);
    return { orderId: o.id, status: o.status, paymentStatus: o.payment, paymentMethod: o.paymentMethod, lines: o.lines.map((l) => ({ ...l })), subtotalMinor: subtotal, deliveryFeeMinor: o.deliveryFeeMinor, totalMinor: subtotal + o.deliveryFeeMinor, currency: 'EGP', review: { ...o.review, proposals: [...o.review.proposals] }, reservation: { held, expiresAt: null }, deliveryFailed: o.deliveryFailed, refundMinor: o.refundMinor, version: o.version, updatedAt: this.now().toISOString() };
  }
  private touch(o: FOrder) { o.version++; return this.snap(o); }
  private mk(t: PharmacyTarget, i: PlaceCartInput | SubmitRxInput, path: 'CART' | 'RX', lines: BackendLine[], pm: PaymentMethod): FOrder {
    const b = this.inScope(t, i.branchId)!;
    const fee = i.method === 'DELIVERY' ? b.zones.find((z) => z.ref === i.areaRef)?.feeMinor ?? 0 : 0;
    const o: FOrder = {
      id: `kx_ph_${++this.seq}`, ref: i.requestRef, branchId: i.branchId, orgId: b.orgId, sub: i.sub, path, status: pm === 'COD' || path === 'RX' ? 'SUBMITTED' : 'PENDING_PAYMENT', payment: pm === 'COD' ? 'NOT_REQUIRED' : 'CREATED', paymentMethod: pm, method: i.method,
      lines, deliveryFeeMinor: fee, review: { state: path === 'RX' ? 'PENDING' : 'NONE', question: null, proposals: [], revisionId: null, revisedTotalMinor: null, reason: null }, reserved: new Map(), deliveryFailed: false, refundMinor: 0, version: 1, updatedAt: this.now().toISOString(), saleId: null, receiptPrints: 0, scheduledFor: i.scheduledFor,
    };
    this.orders.set(o.id, o); this.byRef.set(i.requestRef, o.id); return o;
  }
  async placeCart(t: PharmacyTarget, i: PlaceCartInput) {
    this.placeCalls++;
    const ex = this.byRef.get(i.requestRef); if (ex) return this.snap(this.orders.get(ex)!);
    const b = this.inScope(t, i.branchId); if (!b) throw new PharmacyBackendError('BRANCH_NOT_FOUND', 'Branch not found');
    const lines: BackendLine[] = [];
    for (const l of i.lines) {
      const it = this.catalogue.get(this.key(i.branchId, l.sku)); if (!it) throw new PharmacyBackendError('UNKNOWN_SKU', 'Unknown product');
      if (this.refusePrice) throw new PharmacyBackendError('PRICE_CHANGED', 'The pharmacy price changed; re-quote the cart', { sku: l.sku });
      if (this.atp(i.branchId, l.sku) < l.qty) throw new PharmacyBackendError('ITEM_UNAVAILABLE', 'Some items are no longer available', { skus: [l.sku] });
      lines.push({ sku: l.sku, name: it.nameEn, qty: l.qty, qtyAccepted: 0, qtyFulfilled: 0, unitPriceMinor: it.priceMinor });
    }
    const o = this.mk(t, i, 'CART', lines, i.paymentMethod);
    if (this.loseResponseAfterPlace) { this.loseResponseAfterPlace = false; throw new Error('network: response lost'); }
    return this.snap(o);
  }
  async submitRx(t: PharmacyTarget, i: SubmitRxInput) {
    const ex = this.byRef.get(i.requestRef); if (ex) return this.snap(this.orders.get(ex)!);
    if (!this.inScope(t, i.branchId)) throw new PharmacyBackendError('BRANCH_NOT_FOUND', 'Branch not found');
    const o = this.mk(t, i, 'RX', i.items.map((x) => ({ sku: null, name: x.name, qty: x.quantity ?? 1, qtyAccepted: 0, qtyFulfilled: 0, unitPriceMinor: 0 })), 'ONLINE');
    return this.snap(o);
  }
  private owned(t: PharmacyTarget, sub: string, id: string): FOrder | null { const o = this.orders.get(id); return o && o.sub === sub && t.branchIds.includes(o.branchId) ? o : null; }
  async snapshot(t: PharmacyTarget, sub: string, id: string) { const o = this.owned(t, sub, id); return o ? this.snap(o) : null; }
  async cancel(t: PharmacyTarget, sub: string, id: string) {
    this.cancelCalls++;
    const o = this.owned(t, sub, id); if (!o) throw new PharmacyBackendError('ORDER_NOT_FOUND', 'Order not found');
    if (!['PENDING_PAYMENT', 'PAID', 'SUBMITTED'].includes(o.status)) throw new PharmacyBackendError('ORDER_NOT_CANCELLABLE', `Order is ${o.status}`);
    o.status = 'CANCELLED'; if (o.payment === 'PAID') { o.payment = 'REFUNDED'; o.refundMinor = this.snap(o).totalMinor; this.refunds.push(o.id); }
    return this.touch(o);
  }
  async refund(_t: PharmacyTarget, id: string, _reason: string): Promise<'REFUNDED' | 'NOTHING_TO_REFUND'> {
    const o = this.orders.get(id)!; if (o.payment !== 'PAID' && o.payment !== 'REFUND_REQUESTED') return 'NOTHING_TO_REFUND';
    o.payment = 'REFUNDED'; o.refundMinor = this.snap(o).totalMinor; this.refunds.push(id); this.touch(o); return 'REFUNDED';
  }
  async releaseReservation(_t: PharmacyTarget, id: string) { const o = this.orders.get(id)!; if (o.reserved.size) { o.reserved.clear(); this.releases.push(id); this.touch(o); } }
  async checkout(_t: PharmacyTarget, _sub: string, id: string) { const o = this.orders.get(id)!; return { reference: `pay-${id}`, amountMinor: this.snap(o).totalMinor, currency: 'EGP', expiresAt: new Date(this.now().getTime() + 30 * 60_000).toISOString() }; }
  async answerClarification(t: PharmacyTarget, sub: string, id: string, answer: string) { const o = this.owned(t, sub, id)!; o.review = { ...o.review, state: 'PENDING', question: null, reason: `answer:${answer}` }; return this.touch(o); }
  async decideAlternative(t: PharmacyTarget, sub: string, id: string, proposalId: string, accept: boolean) {
    const o = this.owned(t, sub, id)!; const p = o.review.proposals.find((x) => x.proposalId === proposalId)!;
    if (accept) { const l = o.lines[0]!; o.lines[0] = { ...l, name: p.text, unitPriceMinor: p.priceMinor ?? l.unitPriceMinor, sku: l.sku }; o.review = { ...o.review, state: 'PENDING', proposals: [] }; }
    else o.review = { ...o.review, state: 'PENDING', proposals: [] };
    return this.touch(o);
  }
  async decideRevision(t: PharmacyTarget, sub: string, id: string, _rid: string, accept: boolean) {
    const o = this.owned(t, sub, id)!;
    if (accept) o.review = { ...o.review, state: 'ACCEPTED' }; else { o.status = 'CANCELLED'; o.review = { ...o.review, state: 'REJECTED' }; }
    return this.touch(o);
  }
  async retryDelivery(t: PharmacyTarget, sub: string, id: string) { const o = this.owned(t, sub, id)!; o.deliveryFailed = false; return this.touch(o); }
  async claimGuest(_t: PharmacyTarget, guestSub: string, sub: string, ids: string[]) { let n = 0; for (const id of ids) { const o = this.orders.get(id); if (o && o.sub === guestSub) { o.sub = sub; n++; } } return n; }

  // ───────────── the payment provider and the pharmacy's own people ─────────────
  /** Payment captured by the provider. A late payment on a closed order is refunded by the platform (WS5). */
  pay(id: string) {
    const o = this.orders.get(id)!;
    if (['CANCELLED', 'REJECTED', 'EXPIRED'].includes(o.status)) { o.payment = 'REFUNDED'; o.refundMinor = this.snap(o).totalMinor; this.refunds.push(id); return this.touch(o); }
    o.payment = 'PAID'; if (o.status === 'PENDING_PAYMENT') o.status = 'SUBMITTED'; return this.touch(o);
  }
  /** Pharmacist accepts: FEFO reservation through the inventory. Only what is not reserved elsewhere or sold can be reserved. */
  pharmacistAccept(id: string, only?: Record<string, number>) {
    const o = this.orders.get(id)!;
    if (o.path === 'RX' && o.review.state !== 'ACCEPTED' && o.review.state !== 'PENDING') throw new Error('review not accepted');
    let partial = false; const take = new Map<string, number>();
    for (const l of o.lines) {
      if (!l.sku) continue;
      const want = Math.min(only?.[l.sku] ?? l.qty, l.qty); const got = Math.max(0, Math.min(want, this.atp(o.branchId, l.sku)));
      if (got < l.qty) partial = true; if (got > 0) take.set(l.sku, got);
    }
    if (take.size === 0) throw new PharmacyBackendError('NO_STOCK', 'None of the requested items can be reserved; reject the order');
    for (const l of o.lines) l.qtyAccepted = l.sku ? take.get(l.sku) ?? 0 : l.qty;
    o.reserved = take; o.status = partial ? 'PARTIALLY_ACCEPTED' : 'ACCEPTED'; return this.touch(o);
  }
  pharmacistReject(id: string, reason: string) {
    const o = this.orders.get(id)!; o.status = 'REJECTED'; o.review = { ...o.review, state: 'REJECTED', reason }; o.reserved.clear();
    if (this.autoRefund && o.payment === 'PAID') { o.payment = 'REFUNDED'; o.refundMinor = this.snap(o).totalMinor; this.refunds.push(id); }
    return this.touch(o);
  }
  pharmacistClarify(id: string, question: string) { const o = this.orders.get(id)!; o.review = { ...o.review, state: 'CLARIFICATION_REQUESTED', question }; return this.touch(o); }
  pharmacistPropose(id: string, p: { proposalId: string; text: string; priceMinor: number | null }) { const o = this.orders.get(id)!; o.review = { ...o.review, state: 'ALTERNATIVE_PROPOSED', proposals: [p] }; return this.touch(o); }
  pharmacistRevise(id: string, revisionId: string, lines: Array<{ name: string; qty: number; unitPriceMinor: number; sku?: string }>) {
    const o = this.orders.get(id)!; o.lines = lines.map((l) => ({ sku: l.sku ?? null, name: l.name, qty: l.qty, qtyAccepted: 0, qtyFulfilled: 0, unitPriceMinor: l.unitPriceMinor }));
    o.review = { ...o.review, state: 'REVISED_QUOTE', revisionId, revisedTotalMinor: this.snap(o).totalMinor }; return this.touch(o);
  }
  /** Prescription reviewed and approved: the payable total is the pharmacist's. */
  pharmacistApproveRx(id: string, lines: Array<{ name: string; qty: number; unitPriceMinor: number; sku?: string }>) {
    const o = this.orders.get(id)!; o.lines = lines.map((l) => ({ sku: l.sku ?? null, name: l.name, qty: l.qty, qtyAccepted: 0, qtyFulfilled: 0, unitPriceMinor: l.unitPriceMinor })); o.review = { ...o.review, state: 'ACCEPTED' }; o.payment = o.payment === 'PAID' ? 'PAID' : 'CREATED'; return this.touch(o);
  }
  markReady(id: string) { const o = this.orders.get(id)!; o.status = 'READY'; return this.touch(o); }
  outForDelivery(id: string) { const o = this.orders.get(id)!; o.status = 'OUT_FOR_DELIVERY'; return this.touch(o); }
  failDelivery(id: string) { const o = this.orders.get(id)!; o.deliveryFailed = true; return this.touch(o); }
  /** Hand-over at the counter or the door. Idempotent: the second attempt (duplicate pickup, double tap) changes nothing and creates no second sale. */
  handover(id: string): { duplicate: boolean; saleId: string } {
    const o = this.orders.get(id)!;
    if (o.saleId) return { duplicate: true, saleId: o.saleId };
    const saleId = `sale-${++this.seq}`; let total = 0; const sold: Array<{ sku: string; qty: number }> = [];
    for (const l of o.lines) {
      const q = l.sku ? o.reserved.get(l.sku) ?? 0 : 0; if (q <= 0) continue;
      l.qtyFulfilled = q; total += q * l.unitPriceMinor; sold.push({ sku: l.sku!, qty: q });
      this.onHand.set(this.key(o.branchId, l.sku!), (this.onHand.get(this.key(o.branchId, l.sku!)) ?? 0) - q); this.movements.push({ saleId, sku: l.sku!, qty: q });
    }
    o.reserved.clear(); total += o.deliveryFeeMinor;
    this.sales.push({ saleId, branchId: o.branchId, channel: 'WEB', orderId: id, lines: sold, totalMinor: total }); this.journal.push({ saleId, totalMinor: total }); this.receipts.push({ saleId, receiptNo: `POS-${saleId}` });
    const fullQty = o.lines.every((l) => l.qtyFulfilled === l.qty);
    o.saleId = saleId; o.status = fullQty ? 'DISPENSED' : 'PARTIALLY_FULFILLED';
    if (!fullQty && o.payment === 'PAID') { const sub = o.lines.reduce((s, l) => s + l.qty * l.unitPriceMinor, 0); const done = o.lines.reduce((s, l) => s + l.qtyFulfilled * l.unitPriceMinor, 0); o.refundMinor = sub - done; o.payment = 'REFUNDED'; this.refunds.push(id); }
    this.touch(o); return { duplicate: false, saleId };
  }
  /** A reprint at the counter must not create a second receipt or sale. */
  printReceipt(id: string) { const o = this.orders.get(id)!; o.receiptPrints++; return { receipts: this.receipts.filter((r) => r.saleId === o.saleId).length, prints: o.receiptPrints }; }
  /** The cashier: an anonymous in-store sale. No Passport, no site, no patient: only stock. Throws when the stock is reserved for a website order or gone. */
  cashierSell(branchId: string, sku: string, qty: number): Sale {
    if (this.atp(branchId, sku) < qty) throw new PharmacyBackendError('OUT_OF_STOCK', 'Not enough sellable stock');
    const saleId = `sale-${++this.seq}`; const price = this.catalogue.get(this.key(branchId, sku))!.priceMinor;
    this.onHand.set(this.key(branchId, sku), (this.onHand.get(this.key(branchId, sku)) ?? 0) - qty); this.movements.push({ saleId, sku, qty });
    const s: Sale = { saleId, branchId, channel: 'CASHIER', orderId: null, lines: [{ sku, qty }], totalMinor: price * qty }; this.sales.push(s); this.journal.push({ saleId, totalMinor: s.totalMinor }); this.receipts.push({ saleId, receiptNo: `POS-${saleId}` });
    return s;
  }
  seed(b: BranchFacts & { orgId?: string }, orgId: string, items: Array<{ sku: string; stock: number; o?: Partial<ItemFacts> }>) {
    this.branchesBy.set(b.branchId, { ...b, orgId }); for (const x of items) { this.catalogue.set(this.key(b.branchId, x.sku), item(b.branchId, x.sku, x.o)); this.onHand.set(this.key(b.branchId, x.sku), x.stock); }
  }
}

export class PharmacyMemoryStore implements PharmacySiteStore {
  quotes = new Map<string, StoredQuote>(); recs = new Map<string, SiteOrderRecord>();
  async saveQuote(q: StoredQuote) { this.quotes.set(q.quoteId, q); }
  async getQuote(id: string) { return this.quotes.get(id) ?? null; }
  async createOrder(r: SiteOrderRecord) { const ex = [...this.recs.values()].find((x) => x.siteId === r.siteId && x.requestKey === r.requestKey); if (ex) return { record: ex, created: false }; this.recs.set(r.requestId, r); return { record: r, created: true }; }
  async getOrder(siteId: string, id: string) { const r = this.recs.get(id); return r && r.siteId === siteId ? r : null; }
  async findByRequestKey(siteId: string, key: string) { return [...this.recs.values()].find((x) => x.siteId === siteId && x.requestKey === key) ?? null; }
  async updateOrder(id: string, v: number, patch: Partial<SiteOrderRecord>) { const r = this.recs.get(id); if (!r || r.version !== v) throw new PharmacyStoreConflict(id); const n = { ...r, ...patch, version: r.version + 1, updatedAt: new Date().toISOString() }; this.recs.set(id, n); return n; }
  async listByOwner(siteId: string, ownerSub: string) { return [...this.recs.values()].filter((r) => r.siteId === siteId && r.ownerSub === ownerSub); }
  async listBySite(siteId: string, limit: number) { return [...this.recs.values()].filter((r) => r.siteId === siteId).reverse().slice(0, limit); }
  async listOpen(limit: number) { return [...this.recs.values()].filter((r) => isOpenJourney(r.journey)).slice(0, limit); }
}

export function build(o: { facts?: Partial<SiteFacts> | null; store?: PharmacySiteStore } = {}) {
  const backend = new FakePharmacy(); const store = (o.store ?? new PharmacyMemoryStore()) as PharmacyMemoryStore;
  let n = 0; let clock = T0;
  const facts: { v: SiteFacts | null } = { v: o.facts === null ? null : { siteServes: true, canonicalHost: 'pharmacy-a.test.kiorly.example', slug: 'pharmacy-a', locale: 'ar', controls: { leadTimeMinutes: 30, maxAdvanceDays: 3, pickup: true, delivery: true, deliveryAreaRefs: [], paymentMethodRefs: [], promotionRefs: [] }, ...(o.facts ?? {}) } };
  const deps: PharmacySiteDeps = { backend, store, siteFacts: async () => facts.v, directAgreement: async () => ({ version: 'DIRECT_ZERO_V1', contracted: false, percentBps: 0 }), now: () => clock, newId: (p) => `${p}_${++n}` };
  backend.now = () => clock;
  const handoffs: Array<{ intent: string; returnPath: string }> = [];
  const svc = new PharmacySiteService(deps, async (i) => { handoffs.push({ intent: i.intent, returnPath: i.returnPath }); return i.facts.siteServes ? { ok: true, url: `https://app.test.kiorly.example/h/ho_${'a'.repeat(22)}`, expiresAt: new Date(clock.getTime() + 300_000).toISOString() } : { ok: false, code: 'SITE_NOT_SERVING' }; });
  const adapter = new PharmacySiteAdapter(svc);
  const gateway = new AdapterGateway(undefined, () => `corr_${++n}`); gateway.register(adapter);
  backend.scopes.set(SITE_A.siteId, ['br-1', 'br-2']); backend.scopes.set(SITE_A_BR2.siteId, ['br-2']); backend.scopes.set(SITE_B.siteId, ['br-9']);
  backend.seed(branch('br-1'), 'org-a', [{ sku: 'sku-a', stock: 5 }, { sku: 'sku-b', stock: 1, o: { priceMinor: 25_000, category: 'cold' } }, { sku: 'sku-rx', stock: 9, o: { rxRequired: true } }, { sku: 'sku-ctl', stock: 9, o: { controlled: true, rxRequired: true } }]);
  backend.seed(branch('br-2'), 'org-a', [{ sku: 'sku-a', stock: 2, o: { priceMinor: 11_000 } }]);
  backend.seed(branch('br-9'), 'org-b', [{ sku: 'sku-z', stock: 4 }]);
  const call = <T>(scope: SiteScope, op: Parameters<AdapterGateway['call']>[1], actor: CallContext['actor'], input: unknown, idem?: string, corr?: string) =>
    gateway.call<T>({ siteId: scope.siteId, organizationId: scope.organizationId, branchId: scope.branchId, product: 'PHARMACY', source: 'DIRECT' }, op, { locale: 'ar', actor, ...(idem ? { idempotencyKey: idem } : {}), ...(corr ? { correlationId: corr } : {}) }, input);
  return { backend, store, svc, adapter, gateway, deps, call, facts, handoffs, setNow: (d: Date) => { clock = d; } };
}
export const guest = (id = 'sess-1'): CallContext['actor'] => ({ kind: 'GUEST', subjectId: id });
export const passport = (sub = 'u-1'): CallContext['actor'] => ({ kind: 'PASSPORT', subjectId: sub });
