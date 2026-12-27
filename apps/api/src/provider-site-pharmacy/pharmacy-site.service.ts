import { createHash } from 'node:crypto';
import { type StaffRequestRow, applyEvent, newJourney, type CallContext, type Compensation, type Handoff, type JourneyState, type Quote, type RequestAck, type StatusView } from '../provider-sites/provider-sites-public';
import {
  GUEST_PREFIX, MAX_LINES, MAX_QTY, PAGE_SIZE, PHARMACY_PRODUCT, QUOTE_TTL_MS, actorKeyOf, availableActions, cartEligibility, checkSchedule, chooseFulfilment, choosePayment, claimHash, cleanNote, deriveAxes, guestSessionHash,
  hasImagePayload, isOpenJourney, parseRef, parseRxItems, pathAlong, phoneHash, priceLines, publiclyListable, effectiveUnit, receiptNoOf, refOf, reorderPermitted, rxRequestAllowed, validContact,
  type BranchFacts, type ItemFacts, type Method, type OrderSnapshot, type PatientAction, type PricedLine, type RxItemInput, type SiteControlsFacts, type Stage,
} from './pharmacy-site-core';
import { PharmacyBackendError, PharmacyStoreConflict, type PharmacySiteDeps, type PharmacyTarget, type SiteOrderRecord, type SiteScope, type StoredQuote } from './pharmacy-site.ports';

/** A refusal the patient can act on. The adapter turns it into a typed AdapterError; `code` is stable and never carries another tenant's data. */
export class PharmacySiteError extends Error {
  constructor(readonly code: string, message: string, readonly detail?: Record<string, unknown>) { super(message); }
}
const fail = (code: string, message = code, detail?: Record<string, unknown>): never => { throw new PharmacySiteError(code, message, detail); };
const text = (en: string | null, ar: string | null): { en?: string; ar?: string } => ({ ...(en ? { en } : {}), ...(ar ? { ar } : {}) });
/** Controls of a site that has none yet: pickup only, no delivery, no promotion. */
export const DEFAULT_CONTROLS: SiteControlsFacts = { leadTimeMinutes: 0, maxAdvanceDays: 7, pickup: true, delivery: false, deliveryAreaRefs: [], paymentMethodRefs: [], promotionRefs: [] };
export const CANCELLATION_TERMS = 'Free until the pharmacy starts preparing. Paid orders are refunded in full when cancelled or declined before dispensing.';
const CANCELLABLE: Stage[] = ['AWAITING_PAYMENT', 'WITH_PHARMACIST', 'CLARIFICATION_NEEDED', 'ALTERNATIVE_PROPOSED', 'REVISED_QUOTE', 'DELIVERY_FAILED'];

export interface QuoteInput {
  serviceRefs: string[]; resourceRef?: string;
  /** Extension of the v1 quote input (the gateway passes the object through): lines by reference and quantity. A reference repeated in serviceRefs counts as quantity 1 each. */
  lines?: Array<{ ref: string; qty: number }>;
  path?: 'CART' | 'RX'; branchRef?: string; fulfilment?: { method?: string; areaRef?: string; scheduledFor?: string };
  rxItems?: unknown; reorderOf?: string;
}
export interface PharmacyStatusExtra {
  path: 'CART' | 'RX'; stage: Stage; method: Method; scheduledFor: string | null; branchRef: string; paymentMethod: string; source: { channel: string; commercialSource: string };
  lines: Array<{ name: string; qty: number; qtyAccepted: number | null; qtyFulfilled: number | null; unitPriceMinor: number }>; quotedTotalMinor: number;
  review: { state: string; question: string | null; proposals: Array<{ proposalId: string; text: string; priceMinor: number | null }>; revisionId: string | null; revisedTotalMinor: number | null } | null;
  totals: { subtotalMinor: number; deliveryFeeMinor: number; totalMinor: number; refundMinor: number; currency: string } | null;
  receipt: { receiptNo: string; claimCode: string | null; claimed: boolean; lines: Array<{ name: string; qty: number; unitPriceMinor: number }>; totalMinor: number; refundMinor: number } | null;
  actions: PatientAction[]; reservation: { held: boolean; expiresAt: string | null }; cancellationTerms: string;
}

/**
 * V6-F: the Pharmacy journey from public catalogue to receipt, expressed over the EXISTING pharmacy system (partner API: availability-to-promise, authoritative quote and price, order intent,
 * pharmacist validation, FEFO reservation at acceptance, dispensing, POS, refunds). This class owns only what a provider site adds: scope and isolation, server pricing and quotes, the
 * guest identity and its receipt claim, the site-side journey record and the compensations that keep money and stock consistent. It never decides anything clinical: no substitution, no
 * dispensing, no eligibility override. Marketplace gates (flags, listing state) stay inside PharmacyService and are never bypassed here.
 */
export class PharmacySiteService {
  constructor(private readonly d: PharmacySiteDeps, private readonly handoff?: (i: { siteId: string; intent: 'PORTAL' | 'SIGN_IN'; returnPath: string; facts: { siteServes: boolean; canonicalHost: string | null; callerSub: string | null } }) => Promise<{ ok: true; url: string; expiresAt: string } | { ok: false; code: string }>) {}

  // ───────────── scope ─────────────
  private scopeOf(ctx: CallContext): SiteScope { return { siteId: ctx.siteId, organizationId: ctx.organizationId, branchId: ctx.branchId }; }
  private async target(ctx: CallContext): Promise<PharmacyTarget> {
    const t = await this.d.backend.scope(this.scopeOf(ctx));
    if (!t.branchIds.length) fail('PHARMACY_NOT_CONNECTED', 'No pharmacy is connected to this site');
    return t;
  }
  private async serving(ctx: CallContext) {
    const f = await this.d.siteFacts(ctx.siteId);
    if (!f || !f.siteServes || !f.canonicalHost) fail('SITE_NOT_SERVING', 'This site is not accepting new orders');
    return { f: f!, controls: f!.controls ?? DEFAULT_CONTROLS };
  }
  private subjectOf(ctx: CallContext): { kind: 'GUEST' | 'PASSPORT'; sub: string; actorKey: string } {
    const id = ctx.actor.subjectId;
    if (!id) return fail('ACTOR_REQUIRED', 'A guest session or a signed-in patient is required');
    const kind = ctx.actor.kind === 'GUEST' ? 'GUEST' : 'PASSPORT';
    const sub = kind === 'GUEST' ? `${GUEST_PREFIX}${guestSessionHash(ctx.siteId, id!).slice(0, 32)}` : id!;
    return { kind, sub, actorKey: actorKeyOf(kind, sub) };
  }

  // ───────────── catalogue ─────────────
  async catalog(ctx: CallContext, q: { search?: string; category?: string; cursor?: string; branchRef?: string }) {
    const t = await this.target(ctx);
    const controls = (await this.d.siteFacts(ctx.siteId))?.controls ?? DEFAULT_CONTROLS;
    const cat = (q.category ?? 'products').toLowerCase();
    const off = Math.max(0, Number.parseInt(q.cursor ?? '0', 10) || 0);
    const branches = await this.d.backend.branches(t);
    if (cat === 'branches') {
      const items = branches.map((b) => this.branchView(b, controls));
      return { items: items.slice(off, off + PAGE_SIZE), nextCursor: off + PAGE_SIZE < items.length ? String(off + PAGE_SIZE) : null };
    }
    const wanted = q.branchRef ? parseRef(q.branchRef) : null;
    if (q.branchRef && wanted?.kind !== 'BRANCH') fail('REF_INVALID', 'Unknown branch reference');
    const scoped = branches.filter((b) => !wanted || (wanted.kind === 'BRANCH' && b.branchId === wanted.branchId));
    const rows: Array<{ b: BranchFacts; i: ItemFacts }> = [];
    for (const b of scoped) for (const i of await this.d.backend.items(t, b.branchId, { ...(q.search ? { search: q.search.slice(0, 80) } : {}) })) if (i.branchId === b.branchId && publiclyListable(i)) rows.push({ b, i });
    if (cat === 'categories') {
      const m = new Map<string, number>(); for (const { i } of rows) if (i.category) m.set(i.category, (m.get(i.category) ?? 0) + 1);
      const items = [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([code, n]) => ({ kind: 'CATEGORY', code, itemCount: n }));
      return { items: items.slice(off, off + PAGE_SIZE), nextCursor: off + PAGE_SIZE < items.length ? String(off + PAGE_SIZE) : null };
    }
    const now = this.d.now();
    const filtered = rows.filter(({ i }) => cat === 'products' || cat === 'all' || i.category === cat).sort((a, b) => a.i.nameEn.localeCompare(b.i.nameEn) || a.b.branchId.localeCompare(b.b.branchId));
    const page = filtered.slice(off, off + PAGE_SIZE).map(({ b, i }) => this.itemView(b, i, controls, now));
    return { items: page, nextCursor: off + PAGE_SIZE < filtered.length ? String(off + PAGE_SIZE) : null };
  }
  private branchView(b: BranchFacts, c: SiteControlsFacts) {
    return {
      kind: 'BRANCH', ref: refOf({ kind: 'BRANCH', branchId: b.branchId }), name: text(b.nameEn, b.nameAr), address: text(b.addressEn, b.addressAr), phone: b.phone, open: b.open,
      pickup: b.pickup && c.pickup, delivery: b.deliveryEnabled && c.delivery, orderOnline: b.onlineSale === 'ENABLED', prescriptionRequests: rxRequestAllowed(b),
      /** Where the online sale is not permitted, the patient is routed to the branch's own permitted contact. */
      contactOnly: b.onlineSale !== 'ENABLED' && !rxRequestAllowed(b),
    };
  }
  private itemView(b: BranchFacts, i: ItemFacts, c: SiteControlsFacts, now: Date) {
    const e = effectiveUnit(i, c.promotionRefs, now);
    return {
      kind: 'PRODUCT', ref: refOf({ kind: 'ITEM', branchId: i.branchId, sku: i.sku }), branchRef: refOf({ kind: 'BRANCH', branchId: b.branchId }), name: text(i.nameEn, i.nameAr), strength: i.strength, form: i.form, pack: i.pack, unit: i.unit, category: i.category,
      priceMinor: e.unitMinor, listPriceMinor: i.priceMinor, currency: b.currency, ...(e.promotionRef ? { promotion: { ref: e.promotionRef } } : {}),
      availability: i.available ? 'IN_STOCK' : 'OUT_OF_STOCK', purchasable: b.onlineSale === 'ENABLED' && b.open && i.available,
    };
  }
  async serviceDetail(ctx: CallContext, ref: string): Promise<Record<string, unknown> | null> {
    const r = parseRef(ref); if (!r) return null;
    const t = await this.target(ctx);
    const controls = (await this.d.siteFacts(ctx.siteId))?.controls ?? DEFAULT_CONTROLS;
    const b = await this.d.backend.branch(t, r.branchId); if (!b) return null;
    if (r.kind === 'BRANCH') return this.branchView(b, controls);
    const i = (await this.d.backend.items(t, b.branchId, { skus: [r.sku] })).find((x) => x.sku === r.sku && x.branchId === b.branchId);
    // A prescription-only or controlled product has no public page: the answer is the same as for an unknown product.
    if (!i || !publiclyListable(i)) return null;
    return { ...this.itemView(b, i, controls, this.d.now()), activeIngredient: i.activeIngredient };
  }

  // ───────────── fulfilment options ─────────────
  async resources(ctx: CallContext, q: { serviceRef: string; from: string; to: string }) {
    await this.serving(ctx);
    const t = await this.target(ctx);
    const { controls } = await this.serving(ctx);
    const r = parseRef(q.serviceRef); if (!r) return fail('REF_INVALID', 'Unknown reference');
    const b = await this.d.backend.branch(t, r.branchId);
    if (!b) return { options: [], emptyReason: 'NO_AVAILABILITY' as const };
    if (!b.open) return { options: [], emptyReason: 'BRANCH_CLOSED' as const };
    if (b.onlineSale === 'DISABLED' || b.onlineSale === 'UNKNOWN') return { options: [], emptyReason: 'SERVICE_PAUSED' as const };
    const now = this.d.now();
    const earliest = new Date(now.getTime() + Math.max(controls.leadTimeMinutes, b.prepMinutes) * 60_000).toISOString();
    const options: Array<Record<string, unknown>> = [];
    if (b.pickup && controls.pickup) options.push({ resourceRef: `${refOf({ kind: 'BRANCH', branchId: b.branchId })}#PICKUP`, method: 'PICKUP', feeMinor: 0, earliestAt: earliest });
    if (b.deliveryEnabled && controls.delivery) for (const z of b.zones) if (controls.deliveryAreaRefs.length === 0 || controls.deliveryAreaRefs.includes(z.ref)) options.push({ resourceRef: `${refOf({ kind: 'BRANCH', branchId: b.branchId })}#DELIVERY:${z.ref}`, method: 'DELIVERY', areaRef: z.ref, area: text(z.nameEn, z.nameAr), feeMinor: z.feeMinor, earliestAt: earliest });
    return { options, emptyReason: options.length ? ('NONE' as const) : ('NO_AVAILABILITY' as const) };
  }

  // ───────────── quote ─────────────
  private async buildQuote(ctx: CallContext, input: QuoteInput, subj: { sub: string; actorKey: string }): Promise<StoredQuote> {
    const { controls } = await this.serving(ctx);
    const t = await this.target(ctx);
    const path = input.path ?? 'CART';
    if (path !== 'CART' && path !== 'RX') fail('PATH_INVALID', 'Unknown order path');
    let lines: Array<{ branchId: string; sku: string; qty: number }> = [];
    let rxItems: RxItemInput[] | null = null;
    let branchId: string;
    let reorderOf: string | null = null;
    if (input.reorderOf) {
      // Reorder re-runs every check against today's facts. A prescription is never reordered silently: it needs a fresh review, so it goes through a new request.
      const rec = await this.owned(ctx, input.reorderOf);
      if (rec.path !== 'CART') fail('RX_REORDER_NEEDS_REVIEW', 'A prescription request is reviewed again: send a new prescription request');
      if (!reorderPermitted(rec.stage)) fail('REORDER_NOT_PERMITTED', 'Only a completed order can be reordered');
      if (path !== 'CART') fail('PATH_INVALID', 'Unknown order path');
      reorderOf = rec.requestId; branchId = rec.pharmacyBranchId;
      lines = rec.lines.map((l) => ({ branchId: rec.pharmacyBranchId, sku: l.sku, qty: l.qty }));
    } else if (path === 'CART') {
      const merged = new Map<string, { branchId: string; sku: string; qty: number }>();
      const add = (ref: unknown, qty: unknown) => {
        const r = parseRef(ref); if (!r || r.kind !== 'ITEM') return fail('REF_INVALID', 'Unknown product reference');
        if (!Number.isInteger(qty) || (qty as number) < 1 || (qty as number) > MAX_QTY) return fail('QTY_INVALID', `Quantity must be 1 to ${MAX_QTY}`);
        const k = `${r.branchId}/${r.sku}`; const cur = merged.get(k);
        merged.set(k, { branchId: r.branchId, sku: r.sku, qty: Math.min(MAX_QTY, (cur?.qty ?? 0) + (qty as number)) });
      };
      if (input.lines?.length) for (const l of input.lines) add(l.ref, l.qty); else for (const r of input.serviceRefs ?? []) add(r, 1);
      lines = [...merged.values()];
      if (!lines.length) fail('CART_EMPTY', 'The cart is empty');
      if (lines.length > MAX_LINES) fail('CART_TOO_LARGE', `At most ${MAX_LINES} products per order`);
      const branches = new Set(lines.map((l) => l.branchId));
      if (branches.size !== 1) fail('ONE_BRANCH_PER_ORDER', 'One order is served by one branch');
      branchId = lines[0]!.branchId;
    } else {
      const br = parseRef(input.branchRef); if (!br || br.kind !== 'BRANCH') return fail('REF_INVALID', 'Choose a branch');
      branchId = br.branchId;
      const p = parseRxItems(input.rxItems); if (!p.ok) return fail((p as { code: string }).code, 'Prescription items are not valid');
      rxItems = (p as { items: RxItemInput[] }).items;
    }
    const branch = await this.d.backend.branch(t, branchId);
    if (!branch) return fail('BRANCH_NOT_FOUND', 'Branch not found');
    const fu = chooseFulfilment(branch, controls, input.fulfilment?.method, input.fulfilment?.areaRef);
    if (!fu.ok) return fail((fu as { code: string }).code, 'This way of receiving the order is not available');
    const sch = checkSchedule(input.fulfilment?.scheduledFor, controls, branch.prepMinutes, this.d.now());
    if (!sch.ok) return fail((sch as { code: string }).code, 'The preparation time is not available');
    const fuOk = fu as Extract<typeof fu, { ok: true }>; const schOk = sch as Extract<typeof sch, { ok: true }>;
    // A time the pharmacy cannot see would be a promise nobody keeps.
    if (schOk.at && !this.d.backend.capabilities().scheduledPreparation) fail('SCHEDULE_NOT_SUPPORTED', 'This pharmacy does not take a preparation time online yet: choose as soon as possible');
    let priced: PricedLine[] = []; let subtotal = 0;
    if (path === 'CART') {
      if (branch.onlineSale !== 'ENABLED') fail('ONLINE_SALE_NOT_PERMITTED', 'Online sale is not available at this branch', { contactPhone: branch.phone });
      const facts = await this.d.backend.items(t, branchId, { skus: lines.map((l) => l.sku) });
      const byS = new Map(facts.filter((f) => f.branchId === branchId).map((f) => [f.sku, f]));
      const unavailable: string[] = []; const pairs: Array<{ item: ItemFacts; qty: number }> = [];
      for (const l of lines) {
        const item = byS.get(l.sku);
        if (!item) return fail('ITEM_NOT_FOUND', 'A product is no longer listed', { ref: refOf({ kind: 'ITEM', branchId, sku: l.sku }) });
        const el = cartEligibility(item, branch);
        if (!el.ok) { const code = (el as { code: string }).code; return fail('ITEM_NOT_FOR_CART', 'This product cannot be ordered online', { ref: refOf({ kind: 'ITEM', branchId, sku: l.sku }), ...(code === 'ITEM_PRESCRIPTION_ONLY' ? { route: 'PRESCRIPTION_REQUEST' } : {}) }); }
        if (!item.available || (item.sellableQty !== null && item.sellableQty < l.qty)) unavailable.push(refOf({ kind: 'ITEM', branchId, sku: l.sku }));
        pairs.push({ item, qty: l.qty });
      }
      if (unavailable.length) fail('ITEM_UNAVAILABLE', 'Some products are not available now', { refs: unavailable });
      const p = priceLines(pairs, controls.promotionRefs, this.d.now()); priced = p.lines; subtotal = p.subtotalMinor;
    } else if (!rxRequestAllowed(branch)) {
      // Where lawful availability or approval is unknown, regulated sale is off and the person is routed to the branch's permitted contact.
      return fail('PRESCRIPTION_ROUTE_TO_CONTACT', 'Prescription requests are not taken online at this branch', { contactPhone: branch.phone });
    }
    const now = this.d.now();
    const q: StoredQuote = {
      quoteId: this.d.newId('phq'), siteId: ctx.siteId, organizationId: ctx.organizationId, branchId: ctx.branchId, actorKey: subj.actorKey, path, pharmacyBranchId: branchId, method: fuOk.method,
      areaRef: fuOk.zone?.ref ?? null, scheduledFor: schOk.at, lines: priced, rxItems, subtotalMinor: subtotal, feeMinor: fuOk.feeMinor, totalMinor: subtotal + fuOk.feeMinor, currency: branch.currency,
      estimate: path === 'RX', reorderOf, validUntil: new Date(now.getTime() + QUOTE_TTL_MS).toISOString(), createdAt: now.toISOString(),
    };
    return q;
  }

  async quote(ctx: CallContext, input: QuoteInput): Promise<Quote> {
    const subj = this.subjectOf(ctx);
    const q = await this.buildQuote(ctx, input, subj);
    await this.d.store.saveQuote(q);
    return {
      quoteId: q.quoteId, total: { amountMinor: q.totalMinor, currency: q.currency }, mandatoryFees: q.feeMinor > 0 ? [{ code: 'DELIVERY', amount: { amountMinor: q.feeMinor, currency: q.currency } }] : [],
      durationMinutes: null, validUntil: q.validUntil,
      // A prescription request is an estimate: the pharmacist prices the approved items and the patient accepts a revised quote before paying.
      estimate: q.estimate, cancellationTerms: CANCELLATION_TERMS,
    };
  }

  // ───────────── request ─────────────
  private requestIdOf(siteId: string, key: string): string { return `phr_${createHash('sha256').update(`${siteId}|${key}`).digest('base64url').slice(0, 24)}`; }

  async request(ctx: CallContext, input: { quoteId: string; contact?: Record<string, string>; payload?: Record<string, unknown> }): Promise<RequestAck> {
    const subj = this.subjectOf(ctx);
    const key = ctx.idempotencyKey; if (!key) return fail('IDEMPOTENCY_KEY_REQUIRED', 'An idempotency key is required');
    const requestId = this.requestIdOf(ctx.siteId, key);
    const { controls } = await this.serving(ctx);
    const t = await this.target(ctx);
    const prior = await this.d.store.findByRequestKey(ctx.siteId, key);
    if (prior) { if (prior.quoteId !== input.quoteId || prior.ownerSub !== subj.sub) fail('IDEMPOTENCY_MISMATCH', 'The key was used for another request'); return this.ack(await this.refresh(t, prior)); }
    if (hasImagePayload(input.payload)) fail('RX_IMAGE_NOT_ACCEPTED_HERE', 'Prescription images are never sent through the public site: use the secure upload in your Kiorly account');
    if (!validContact(input.contact)) fail('CONTACT_INVALID', 'Name and a valid phone number are required');
    const contact = input.contact as { name: string; phone: string };
    const stored = await this.d.store.getQuote(input.quoteId);
    // Same answer for unknown, other site and other patient: no oracle.
    if (!stored || stored.siteId !== ctx.siteId || stored.organizationId !== ctx.organizationId || stored.actorKey !== subj.actorKey) return fail('QUOTE_NOT_FOUND', 'Quote not found');
    if (Date.parse(stored.validUntil) <= this.d.now().getTime()) fail('QUOTE_EXPIRED', 'The quote expired: ask for a new one');

    // Every check runs again on today's facts: price, stock, eligibility, market permission, delivery area and schedule.
    const fresh = await this.buildQuote(ctx, this.specOf(stored), subj);
    if (stored.path === 'CART' && (fresh.totalMinor !== stored.totalMinor || fresh.lines.some((l, i) => l.unitPriceMinor !== stored.lines[i]?.unitPriceMinor))) {
      fail('PRICE_CHANGED', 'The price changed: review the new total', { previousTotalMinor: stored.totalMinor, newTotalMinor: fresh.totalMinor, currency: fresh.currency });
    }
    const branch = (await this.d.backend.branch(t, stored.pharmacyBranchId))!;
    const pay = choosePayment(input.payload?.paymentMethod, branch, controls, stored.method, stored.path, this.d.backend.capabilities().cod);
    if (!pay.ok) return fail((pay as { code: string }).code, 'This payment method is not available');
    const payMethod = (pay as Extract<typeof pay, { ok: true }>).method;
    const caps = this.d.backend.capabilities();
    const vaultRecordRef = typeof input.payload?.vaultRecordRef === 'string' && /^[A-Za-z0-9_-]{6,80}$/.test(input.payload.vaultRecordRef) ? input.payload.vaultRecordRef : null;
    // A prescription without a signed vault record needs the pharmacy's own intake with pharmacist review; where that does not exist the person is routed to the branch contact.
    if (stored.path === 'RX' && !vaultRecordRef && !caps.rxIntake) fail('PRESCRIPTION_ROUTE_TO_CONTACT', 'Prescription requests without a signed prescription are not taken online yet', { contactPhone: branch.phone });
    if (stored.path === 'RX' && vaultRecordRef && subj.kind === 'GUEST') fail('SIGN_IN_REQUIRED', 'Sign in to attach a prescription from your account');
    const address = this.addressOf(input.payload?.address, stored.method);
    const base = { sub: subj.sub, branchId: stored.pharmacyBranchId, method: stored.method, areaRef: stored.areaRef, address, scheduledFor: stored.scheduledFor, contact, correlationId: ctx.correlationId, requestRef: requestId };
    let snap: OrderSnapshot;
    try {
      snap = stored.path === 'CART'
        ? await this.d.backend.placeCart(t, { ...base, lines: stored.lines.map((l) => ({ sku: l.sku, qty: l.qty })), paymentMethod: payMethod })
        : await this.d.backend.submitRx(t, { ...base, items: stored.rxItems ?? [], note: cleanNote(input.payload?.note), vaultRecordRef });
    } catch (e) {
      // Nothing was created anywhere: the patient can adjust and send again with a new quote.
      if (e instanceof PharmacyBackendError) fail(e.code, e.message, e.detail);
      throw e;
    }
    const agreement = await this.d.directAgreement(ctx.organizationId);
    const now = this.d.now().toISOString();
    const journey = newJourney({ journeyId: requestId, correlationId: ctx.correlationId, siteId: ctx.siteId, product: PHARMACY_PRODUCT, paymentRequired: payMethod === 'ONLINE' });
    const rec: SiteOrderRecord = {
      requestId, siteId: ctx.siteId, organizationId: ctx.organizationId, branchId: ctx.branchId, correlationId: ctx.correlationId, requestKey: key, quoteId: stored.quoteId, path: stored.path, pharmacyBranchId: stored.pharmacyBranchId,
      backendOrderId: snap.orderId, ownerSub: subj.sub, ownerKind: subj.kind, guestSessionHash: subj.kind === 'GUEST' ? guestSessionHash(ctx.siteId, ctx.actor.subjectId!) : null, contactPhoneHash: phoneHash(ctx.siteId, contact.phone),
      journey, stage: 'AWAITING_PAYMENT', method: stored.method, paymentMethod: payMethod, scheduledFor: stored.scheduledFor, lines: stored.lines, rxItemCount: stored.rxItems?.length ?? 0, quotedTotalMinor: stored.totalMinor,
      receiptNo: null, receiptClaimHash: null, claimedAt: null, reorderOf: stored.reorderOf, source: 'DIRECT', commercialSource: agreement.contracted && agreement.percentBps > 0 ? 'KIORLY_DIRECT_AGREEMENT' : 'KIORLY_DIRECT', lastBackendVersion: -1, version: 1, createdAt: now, updatedAt: now,
    };
    const made = await this.d.store.createOrder(rec);
    return this.ack(await this.refresh(t, made.record, snap));
  }
  private specOf(q: StoredQuote): QuoteInput {
    return {
      serviceRefs: [], path: q.path, ...(q.path === 'CART' ? { lines: q.lines.map((l) => ({ ref: refOf({ kind: 'ITEM', branchId: q.pharmacyBranchId, sku: l.sku }), qty: l.qty })) } : { branchRef: refOf({ kind: 'BRANCH', branchId: q.pharmacyBranchId }), rxItems: q.rxItems }),
      fulfilment: { method: q.method, ...(q.areaRef ? { areaRef: q.areaRef } : {}), ...(q.scheduledFor ? { scheduledFor: q.scheduledFor } : {}) },
    };
  }
  private addressOf(raw: unknown, method: Method): { line1: string; area?: string; notes?: string; phone?: string } | null {
    if (method === 'PICKUP') return null;
    const o = raw as Record<string, unknown> | undefined;
    const line1 = typeof o?.line1 === 'string' ? o.line1.replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, 160) : '';
    if (!line1) fail('ADDRESS_REQUIRED', 'A delivery address is required');
    const s = (v: unknown, n: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n) : '');
    return { line1, ...(s(o?.area, 80) ? { area: s(o?.area, 80) } : {}), ...(s(o?.notes, 200) ? { notes: s(o?.notes, 200) } : {}), ...(s(o?.phone, 20) ? { phone: s(o?.phone, 20) } : {}) };
  }
  private ack(rec: SiteOrderRecord): RequestAck {
    const j = rec.journey;
    const state = j.request === 'CONFIRMED' ? 'CONFIRMED' : j.request === 'UNDER_REVIEW' ? 'UNDER_REVIEW' : 'RECEIVED';
    return {
      requestId: rec.requestId, correlationId: rec.correlationId, state,
      expectedResponse: rec.path === 'RX' ? 'A pharmacist reviews every prescription request; you will be asked before anything is prepared or charged.' : 'The pharmacy confirms your order after checking stock.',
      paymentRequired: rec.paymentMethod === 'ONLINE' && rec.path === 'CART' && j.payment === 'PENDING', reservationExpiresAt: j.reservation.held ? j.reservation.expiresAt : null,
    };
  }

  // ───────────── ownership ─────────────
  private async owned(ctx: CallContext, requestId: string): Promise<SiteOrderRecord> {
    const subj = this.subjectOf(ctx);
    const rec = await this.d.store.getOrder(ctx.siteId, requestId);
    if (!rec || rec.organizationId !== ctx.organizationId || rec.ownerSub !== subj.sub) return fail('REQUEST_NOT_FOUND', 'Request not found');
    return rec;
  }

  // ───────────── journey sync ─────────────
  /** Pull the pharmacy's order, move the journey through every intermediate state, run each new compensation once (idempotent at the pharmacy), persist. Safe to call from status reads and from a reconcile job. */
  async refresh(t: PharmacyTarget, rec0: SiteOrderRecord, known?: OrderSnapshot): Promise<SiteOrderRecord> {
    let rec = rec0;
    for (let pass = 0; pass < 3; pass++) {
      if (!rec.backendOrderId) return rec;
      const snap = (pass === 0 ? known : undefined) ?? await this.d.backend.snapshot(t, rec.ownerSub, rec.backendOrderId);
      if (!snap) return rec;
      const step = this.advance(rec, snap);
      let needAnother = false;
      for (const c of step.compensations) needAnother = (await this.execute(t, rec, snap, c)) || needAnother;
      const unchanged = step.journey === rec.journey && step.patch.stage === rec.stage && snap.version === rec.lastBackendVersion && step.patch.receiptNo === rec.receiptNo;
      if (!unchanged) {
        try { rec = await this.d.store.updateOrder(rec.requestId, rec.version, { ...step.patch, journey: step.journey, lastBackendVersion: snap.version }); }
        catch (e) { if (e instanceof PharmacyStoreConflict) { rec = (await this.d.store.getOrder(rec.siteId, rec.requestId)) ?? rec; known = undefined; continue; } throw e; }
      }
      if (!needAnother) return rec;
    }
    return rec;
  }
  private advance(rec: SiteOrderRecord, snap: OrderSnapshot): { journey: JourneyState; patch: Partial<SiteOrderRecord>; compensations: Compensation[] } {
    const d = deriveAxes(snap);
    let j = rec.journey; let changed = false; const compensations: Compensation[] = [];
    const terminal = ['DECLINED', 'EXPIRED', 'CANCELLED'].includes(d.request);
    // The reservation the pharmacy held a moment ago is what a terminal request must release; the pharmacy's own answer after release says nothing.
    if (!terminal && snap.reservation.held !== j.reservation.held) { j = { ...j, reservation: { held: snap.reservation.held, expiresAt: snap.reservation.expiresAt } }; changed = true; }
    const axes = [['payment', d.payment], ['request', d.request], ['fulfillment', d.fulfillment], ['release', d.release]] as const;
    for (const [axis, target] of axes) {
      // The pharmacy may end an order after it was confirmed (cannot deliver, stock lost): the journey calls that a cancellation, not a decline.
      const to = axis === 'request' && target === 'DECLINED' && j.request === 'CONFIRMED' ? 'CANCELLED' : target;
      for (const step of pathAlong(axis, j[axis], to)) {
        const r = applyEvent(j, { eventId: `${rec.requestId}:${axis}:${step}:${j.seq[axis] + 1}`, axis, to: step, seq: j.seq[axis] + 1, at: snap.updatedAt, correlationId: j.correlationId });
        if (r.outcome === 'APPLIED') { j = r.state; changed = true; compensations.push(...r.compensations); }
      }
    }
    let receiptNo = rec.receiptNo; let receiptClaimHash = rec.receiptClaimHash;
    if (j.release === 'RELEASED' && !receiptNo) { receiptNo = receiptNoOf(rec.requestId); receiptClaimHash = rec.ownerKind === 'GUEST' ? claimHash(this.claimCodeOf(rec)) : null; }
    return { journey: changed ? j : rec.journey, patch: { stage: d.stage, receiptNo, receiptClaimHash }, compensations };
  }
  /** Returns true when the compensation changed what the pharmacy reports (so the caller reads it again). */
  private async execute(t: PharmacyTarget, rec: SiteOrderRecord, snap: OrderSnapshot, c: Compensation): Promise<boolean> {
    if (c.kind === 'REFUND_REQUIRED') { const r = await this.d.backend.refund(t, snap.orderId, c.reason); return r === 'REFUNDED'; }
    if (c.kind === 'RELEASE_RESERVATION') { await this.d.backend.releaseReservation(t, snap.orderId); return true; }
    void rec; return false;
  }
  /** Possession proof for claiming a guest receipt: derived from the guest's own subject, so only the guest session can show it. */
  private claimCodeOf(rec: Pick<SiteOrderRecord, 'requestId' | 'ownerSub' | 'correlationId'>): string {
    return createHash('sha256').update(`ph-claim-v1|${rec.requestId}|${rec.ownerSub}|${rec.correlationId}`).digest('base64url').slice(0, 12);
  }

  /** Called by a job: refresh every open journey so late payments, rejections and deliveries are applied even if nobody opens the page. */
  async reconcile(limit = 100): Promise<{ checked: number; changed: number }> {
    let changed = 0; const open = await this.d.store.listOpen(limit);
    for (const rec of open) {
      const t = await this.d.backend.scope({ siteId: rec.siteId, organizationId: rec.organizationId, branchId: rec.branchId });
      if (!t.branchIds.length) continue;
      const after = await this.refresh(t, rec);
      if (after.version !== rec.version) changed++;
    }
    return { checked: open.length, changed };
  }

  /** V6-B03 site worklist, view only. The caller has already authorised the staff member. */
  async staffList(siteId: string, organizationId: string, limit: number): Promise<StaffRequestRow[]> {
    const rows = (await this.d.store.listBySite(siteId, limit)).filter((r) => r.organizationId === organizationId);
    return Promise.all(rows.map(async (r0) => {
      let r = r0; let stale = false;
      try { r = await this.refresh(await this.d.backend.scope({ siteId: r0.siteId, organizationId: r0.organizationId, branchId: r0.branchId }), r0); } catch { stale = true; }
      const j = r.journey;
      return { requestId: r.requestId, correlationId: r.correlationId, siteId: r.siteId, organizationId: r.organizationId, branchId: r.branchId, product: 'PHARMACY' as const, kind: r.path === 'RX' ? 'PRESCRIPTION' : 'ORDER', request: j.request, payment: j.payment, fulfillment: j.fulfillment, startsAt: r.scheduledFor, holdExpiresAt: null, createdAt: r.createdAt, updatedAt: r.updatedAt, actions: [], note: stale ? 'MAY_BE_STALE' as const : 'ACT_IN_PHARMACY' as const };
    }));
  }

  // ───────────── status ─────────────
  async status(ctx: CallContext, requestId: string): Promise<(StatusView & { pharmacy: PharmacyStatusExtra }) | null> {
    let rec: SiteOrderRecord;
    try { rec = await this.owned(ctx, requestId); } catch (e) { if (e instanceof PharmacySiteError && e.code === 'REQUEST_NOT_FOUND') return null; throw e; }
    const t = await this.target(ctx);
    rec = await this.refresh(t, rec);
    const snap = rec.backendOrderId ? await this.d.backend.snapshot(t, rec.ownerSub, rec.backendOrderId) : null;
    return this.view(rec, snap);
  }
  private view(rec: SiteOrderRecord, snap: OrderSnapshot | null): StatusView & { pharmacy: PharmacyStatusExtra } {
    const j = rec.journey; const guest = rec.ownerKind === 'GUEST';
    const reviewAccepted = snap?.review.state === 'ACCEPTED';
    const hasReceipt = !!rec.receiptNo;
    const accepted = snap ? snap.lines : [];
    const receipt = hasReceipt && snap ? {
      receiptNo: rec.receiptNo!, claimCode: guest && !rec.claimedAt ? this.claimCodeOf(rec) : null, claimed: !!rec.claimedAt,
      lines: snap.lines.filter((l) => l.qtyFulfilled > 0).map((l) => ({ name: l.name, qty: l.qtyFulfilled, unitPriceMinor: l.unitPriceMinor })),
      totalMinor: snap.lines.reduce((s, l) => s + l.qtyFulfilled * l.unitPriceMinor, 0) + (snap.lines.some((l) => l.qtyFulfilled > 0) ? snap.deliveryFeeMinor : 0), refundMinor: snap.refundMinor,
    } : null;
    return {
      requestId: rec.requestId, request: j.request, payment: j.payment, fulfillment: j.fulfillment, release: j.release, updatedAt: rec.updatedAt,
      pharmacy: {
        path: rec.path, stage: rec.stage, method: rec.method, scheduledFor: rec.scheduledFor, branchRef: refOf({ kind: 'BRANCH', branchId: rec.pharmacyBranchId }), paymentMethod: rec.paymentMethod,
        source: { channel: rec.source, commercialSource: rec.commercialSource },
        lines: snap && accepted.length ? accepted.map((l) => ({ name: l.name, qty: l.qty, qtyAccepted: ['PAID', 'SUBMITTED', 'PENDING_PAYMENT'].includes(snap.status) ? null : l.qtyAccepted, qtyFulfilled: ['DISPENSED', 'PARTIALLY_FULFILLED'].includes(snap.status) ? l.qtyFulfilled : null, unitPriceMinor: l.unitPriceMinor })) : rec.lines.map((l) => ({ name: l.nameEn, qty: l.qty, qtyAccepted: null, qtyFulfilled: null, unitPriceMinor: l.unitPriceMinor })),
        quotedTotalMinor: rec.quotedTotalMinor,
        review: snap && snap.review.state !== 'NONE' ? { state: snap.review.state, question: snap.review.question, proposals: snap.review.proposals, revisionId: snap.review.revisionId, revisedTotalMinor: snap.review.revisedTotalMinor } : null,
        totals: snap ? { subtotalMinor: snap.subtotalMinor, deliveryFeeMinor: snap.deliveryFeeMinor, totalMinor: snap.totalMinor, refundMinor: snap.refundMinor, currency: snap.currency } : null,
        receipt, actions: availableActions(rec.stage, { payment: j.payment, path: rec.path, receiptClaimed: !!rec.claimedAt || !guest, hasReceipt, reviewAccepted }),
        reservation: j.reservation, cancellationTerms: CANCELLATION_TERMS,
      },
    };
  }

  // ───────────── patient actions ─────────────
  async cancel(ctx: CallContext, input: { requestId: string; reason?: string }): Promise<StatusView & { pharmacy: PharmacyStatusExtra }> {
    let rec = await this.owned(ctx, input.requestId); const t = await this.target(ctx);
    rec = await this.refresh(t, rec);
    if (rec.stage === 'CANCELLED') return (await this.status(ctx, rec.requestId))!;
    if (!CANCELLABLE.includes(rec.stage)) fail('NOT_CANCELLABLE', 'The pharmacy already started preparing this order: contact the branch', { stage: rec.stage });
    try { await this.d.backend.cancel(t, rec.ownerSub, rec.backendOrderId!, (input.reason ?? 'PATIENT_CANCELLED').slice(0, 80)); }
    catch (e) { if (e instanceof PharmacyBackendError) fail(e.code === 'ORDER_NOT_CANCELLABLE' ? 'NOT_CANCELLABLE' : e.code, e.message, e.detail); throw e; }
    return (await this.status(ctx, rec.requestId))!;
  }

  /** Steps: ANSWER_CLARIFICATION, CONFIRM_ALTERNATIVE, DECLINE_ALTERNATIVE, ACCEPT_REVISED_QUOTE, DECLINE_REVISED_QUOTE, REDELIVER, CLAIM_RECEIPT. */
  async step(ctx: CallContext, i: { requestId: string; step: string; payload?: Record<string, unknown> }): Promise<StatusView & { pharmacy: PharmacyStatusExtra }> {
    if (i.step === 'CLAIM_RECEIPT') return this.claimReceipt(ctx, i.requestId, i.payload?.claimCode);
    let rec = await this.owned(ctx, i.requestId); const t = await this.target(ctx);
    rec = await this.refresh(t, rec);
    const snap = rec.backendOrderId ? await this.d.backend.snapshot(t, rec.ownerSub, rec.backendOrderId) : null;
    if (!snap) return fail('REQUEST_NOT_FOUND', 'Request not found');
    const caps = this.d.backend.capabilities();
    const need = (s: Stage) => { if (rec.stage !== s) fail('STEP_NOT_AVAILABLE', 'This step is not available now', { stage: rec.stage }); };
    const str = (v: unknown, n = 200) => (typeof v === 'string' && v.trim() ? v.replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n) : fail('INPUT_REQUIRED', 'A value is required'));
    const dialogue = () => { if (!caps.reviewDialogue) fail('UNSUPPORTED', 'The pharmacy does not take answers here yet: contact the branch'); };
    try {
      switch (i.step) {
        case 'ANSWER_CLARIFICATION': need('CLARIFICATION_NEEDED'); dialogue(); await this.d.backend.answerClarification(t, rec.ownerSub, snap.orderId, str(i.payload?.answer, 500)); break;
        case 'CONFIRM_ALTERNATIVE': case 'DECLINE_ALTERNATIVE': {
          need('ALTERNATIVE_PROPOSED'); dialogue();
          const pid = str(i.payload?.proposalId, 80);
          // Only an alternative the pharmacist proposed can be confirmed; nothing is substituted unless the patient says yes to that exact proposal.
          if (!snap.review.proposals.some((p) => p.proposalId === pid)) fail('PROPOSAL_NOT_FOUND', 'Unknown proposal');
          await this.d.backend.decideAlternative(t, rec.ownerSub, snap.orderId, pid, i.step === 'CONFIRM_ALTERNATIVE'); break;
        }
        case 'ACCEPT_REVISED_QUOTE': case 'DECLINE_REVISED_QUOTE': {
          need('REVISED_QUOTE'); dialogue();
          const rid = str(i.payload?.revisionId, 80);
          if (snap.review.revisionId !== rid) fail('REVISION_STALE', 'The quote was revised again: review the new one', { revisionId: snap.review.revisionId });
          await this.d.backend.decideRevision(t, rec.ownerSub, snap.orderId, rid, i.step === 'ACCEPT_REVISED_QUOTE'); break;
        }
        case 'REDELIVER': need('DELIVERY_FAILED'); await this.d.backend.retryDelivery(t, rec.ownerSub, snap.orderId); break;
        default: fail('STEP_UNKNOWN', 'Unknown step', { allowed: ['ANSWER_CLARIFICATION', 'CONFIRM_ALTERNATIVE', 'DECLINE_ALTERNATIVE', 'ACCEPT_REVISED_QUOTE', 'DECLINE_REVISED_QUOTE', 'REDELIVER', 'CLAIM_RECEIPT'] });
      }
    } catch (e) { if (e instanceof PharmacyBackendError) fail(e.code, e.message, e.detail); throw e; }
    return (await this.status(ctx, rec.requestId))!;
  }

  /** A guest keeps the receipt by proving possession of the claim code while signed in with Passport. Wrong code, other site and unknown request all answer the same. */
  private async claimReceipt(ctx: CallContext, requestId: string, code: unknown): Promise<StatusView & { pharmacy: PharmacyStatusExtra }> {
    if (ctx.actor.kind === 'GUEST' || !ctx.actor.subjectId) fail('SIGN_IN_REQUIRED', 'Sign in with your Kiorly account to keep this receipt');
    const sub = ctx.actor.subjectId!;
    const rec = await this.d.store.getOrder(ctx.siteId, requestId);
    const ok = !!rec && rec.organizationId === ctx.organizationId && typeof code === 'string' && !!rec.receiptClaimHash && claimHash(code) === rec.receiptClaimHash;
    if (!rec || !ok) return fail('CLAIM_INVALID', 'The receipt could not be claimed');
    if (rec.claimedAt) { if (rec.ownerSub === sub) return (await this.status(ctx, requestId))!; return fail('CLAIM_INVALID', 'The receipt could not be claimed'); }
    const t = await this.target(ctx);
    const moved = await this.d.backend.claimGuest(t, rec.ownerSub, sub, rec.backendOrderId ? [rec.backendOrderId] : []);
    if (moved < 1) fail('CLAIM_FAILED', 'The receipt could not be moved to your account');
    await this.d.store.updateOrder(rec.requestId, rec.version, { ownerSub: sub, ownerKind: 'PASSPORT', guestSessionHash: null, claimedAt: this.d.now().toISOString() });
    return (await this.status(ctx, requestId))!;
  }

  async paymentReference(ctx: CallContext, input: { requestId: string }) {
    let rec = await this.owned(ctx, input.requestId); const t = await this.target(ctx);
    rec = await this.refresh(t, rec);
    if (rec.paymentMethod === 'COD') fail('PAYMENT_NOT_REQUIRED_NOW', 'This order is paid on delivery');
    const snap = rec.backendOrderId ? await this.d.backend.snapshot(t, rec.ownerSub, rec.backendOrderId) : null;
    if (!snap) return fail('REQUEST_NOT_FOUND', 'Request not found');
    if (rec.journey.payment !== 'PENDING' && rec.journey.payment !== 'FAILED') fail('PAYMENT_NOT_PENDING', 'Nothing to pay on this order', { payment: rec.journey.payment });
    // A prescription order is paid only after the pharmacist approved it; the amount is the pharmacist's reviewed total.
    if (rec.path === 'RX' && snap.review.state !== 'ACCEPTED') fail('PAYMENT_NOT_YET', 'You can pay after the pharmacist approves your request');
    const c = await this.d.backend.checkout(t, rec.ownerSub, snap.orderId);
    return { reference: c.reference, expiresAt: c.expiresAt, provider: 'KIORLY_PAY' };
  }

  async portalHandoff(ctx: CallContext, input: { requestId?: string }): Promise<Handoff> {
    if (!this.handoff) return fail('UNSUPPORTED', 'The portal link is not available');
    const facts = await this.d.siteFacts(ctx.siteId);
    const passport = ctx.actor.kind !== 'GUEST' && ctx.actor.subjectId ? ctx.actor.subjectId : null;
    let returnPath = '/patient';
    if (input.requestId) { const rec = await this.owned(ctx, input.requestId); returnPath = `/patient/pharmacy/${rec.requestId}`; }
    const out = await this.handoff({ siteId: ctx.siteId, intent: passport ? 'PORTAL' : 'SIGN_IN', returnPath, facts: { siteServes: !!facts?.siteServes, canonicalHost: facts?.canonicalHost ?? null, callerSub: passport } });
    if (!out.ok) return fail((out as { code: string }).code, 'The portal link could not be issued');
    const ok = out as Extract<typeof out, { ok: true }>;
    return { url: ok.url, expiresAt: ok.expiresAt, audience: { siteId: ctx.siteId, branchId: ctx.branchId } };
  }

  isOpen(rec: SiteOrderRecord): boolean { return isOpenJourney(rec.journey); }
}
