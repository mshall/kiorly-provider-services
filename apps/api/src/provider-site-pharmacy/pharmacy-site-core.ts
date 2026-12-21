import { createHash } from 'node:crypto';
import { transitionsOf, type Axis, type JourneyState } from '../provider-sites/provider-sites-public';

/**
 * V6-F pure rules of the Pharmacy provider site. No I/O. The pharmacy system owns prices, stock, eligibility and dispensing; this file only decides what a site may show,
 * how a quote is priced from facts the server read, how the pharmacy's own order status maps to the typed journey axes, and which actions a patient may take.
 */
export const PHARMACY_PRODUCT = 'PHARMACY' as const;
export const GUEST_PREFIX = 'guest:ph:';
export const QUOTE_TTL_MS = 10 * 60_000;
export const PAGE_SIZE = 24;
export const MAX_LINES = 30;
export const MAX_QTY = 20;
export const MAX_RX_ITEMS = 20;

// ───────────── refs ─────────────
const ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,79}$/;
export type Ref = { kind: 'ITEM'; branchId: string; sku: string } | { kind: 'BRANCH'; branchId: string };
export const refOf = (r: Ref): string => (r.kind === 'ITEM' ? `ph-item:${r.branchId}/${r.sku}` : `ph-branch:${r.branchId}`);
export function parseRef(ref: unknown): Ref | null {
  if (typeof ref !== 'string') return null;
  const m = /^(ph-item|ph-branch):(.+)$/.exec(ref);
  if (!m) return null;
  if (m[1] === 'ph-branch') return ID.test(m[2]!) ? { kind: 'BRANCH', branchId: m[2]! } : null;
  const [branchId, sku, ...rest] = m[2]!.split('/');
  return rest.length === 0 && branchId && sku && ID.test(branchId) && ID.test(sku) ? { kind: 'ITEM', branchId, sku } : null;
}

// ───────────── facts the server read from the pharmacy system ─────────────
/** Whether regulated (prescription) sale may be carried out through the site in this branch's market. Unknown is treated as disabled. */
export type OnlineSale = 'ENABLED' | 'REVIEW_ONLY' | 'DISABLED' | 'UNKNOWN';
export interface DeliveryZone { ref: string; nameEn: string | null; nameAr: string | null; feeMinor: number }
export interface BranchFacts {
  branchId: string; nameEn: string | null; nameAr: string | null; addressEn: string | null; addressAr: string | null; phone: string | null;
  market: string; onlineSale: OnlineSale; open: boolean; pickup: boolean; deliveryEnabled: boolean; zones: DeliveryZone[]; prepMinutes: number; currency: string; codEligible: boolean;
}
export interface ItemFacts {
  branchId: string; sku: string; nameEn: string; nameAr: string | null; activeIngredient: string | null; strength: string | null; form: string | null; pack: string | null; unit: string | null; category: string | null;
  priceMinor: number; rxRequired: boolean; controlled: boolean; available: boolean; sellableQty: number | null;
  promotion: { ref: string; priceMinor: number; endsAt: string | null } | null;
}
/** What the site controls (V6-C) say right now. Presentation only: the pharmacy system still enforces everything. */
export interface SiteControlsFacts { leadTimeMinutes: number; maxAdvanceDays: number; pickup: boolean; delivery: boolean; deliveryAreaRefs: string[]; paymentMethodRefs: string[]; promotionRefs: string[] }

// ───────────── eligibility (server side, never from the client) ─────────────
export type CartRefusal = 'ITEM_CONTROLLED' | 'ITEM_PRESCRIPTION_ONLY' | 'ONLINE_SALE_NOT_PERMITTED' | 'NOT_FOR_CART';
export function cartEligibility(item: ItemFacts, branch: BranchFacts): { ok: true } | { ok: false; code: CartRefusal } {
  if (item.controlled) return { ok: false, code: 'ITEM_CONTROLLED' };
  if (item.rxRequired) return { ok: false, code: 'ITEM_PRESCRIPTION_ONLY' };
  if (branch.onlineSale !== 'ENABLED') return { ok: false, code: 'ONLINE_SALE_NOT_PERMITTED' };
  return { ok: true };
}
/** A prescription request may be received where review is permitted. Unknown or disabled routes only to the branch's permitted contact. */
export const rxRequestAllowed = (b: BranchFacts): boolean => b.onlineSale === 'ENABLED' || b.onlineSale === 'REVIEW_ONLY';
/** Items shown publicly: never prescription-only, never controlled; availability is shown as a state, never as a count the site could go stale on. */
export const publiclyListable = (i: ItemFacts): boolean => !i.rxRequired && !i.controlled;

// ───────────── pricing ─────────────
export interface PricedLine { sku: string; nameEn: string; nameAr: string | null; qty: number; unitPriceMinor: number; listPriceMinor: number; promotionRef: string | null; lineTotalMinor: number }
/** A promotion applies only when the site's controls permit it and it has not ended. */
export function effectiveUnit(i: ItemFacts, permittedPromos: readonly string[], now: Date): { unitMinor: number; promotionRef: string | null } {
  const p = i.promotion;
  if (p && permittedPromos.includes(p.ref) && (!p.endsAt || Date.parse(p.endsAt) > now.getTime()) && p.priceMinor >= 0 && p.priceMinor < i.priceMinor) return { unitMinor: p.priceMinor, promotionRef: p.ref };
  return { unitMinor: i.priceMinor, promotionRef: null };
}
export function priceLines(lines: Array<{ item: ItemFacts; qty: number }>, permittedPromos: readonly string[], now: Date): { lines: PricedLine[]; subtotalMinor: number } {
  const out = lines.map(({ item, qty }) => { const e = effectiveUnit(item, permittedPromos, now); return { sku: item.sku, nameEn: item.nameEn, nameAr: item.nameAr, qty, unitPriceMinor: e.unitMinor, listPriceMinor: item.priceMinor, promotionRef: e.promotionRef, lineTotalMinor: e.unitMinor * qty }; });
  return { lines: out, subtotalMinor: out.reduce((s, l) => s + l.lineTotalMinor, 0) };
}
export type Method = 'PICKUP' | 'DELIVERY';
export type FulfilmentChoice = { ok: true; method: Method; feeMinor: number; zone: DeliveryZone | null } | { ok: false; code: 'METHOD_INVALID' | 'PICKUP_NOT_AVAILABLE' | 'DELIVERY_NOT_AVAILABLE' | 'AREA_REQUIRED' | 'AREA_NOT_SERVED' | 'BRANCH_CLOSED' };
export function chooseFulfilment(b: BranchFacts, c: SiteControlsFacts, method: unknown, areaRef: unknown): FulfilmentChoice {
  if (method !== 'PICKUP' && method !== 'DELIVERY') return { ok: false, code: 'METHOD_INVALID' };
  if (!b.open) return { ok: false, code: 'BRANCH_CLOSED' };
  if (method === 'PICKUP') return b.pickup && c.pickup ? { ok: true, method, feeMinor: 0, zone: null } : { ok: false, code: 'PICKUP_NOT_AVAILABLE' };
  if (!b.deliveryEnabled || !c.delivery) return { ok: false, code: 'DELIVERY_NOT_AVAILABLE' };
  if (typeof areaRef !== 'string' || !areaRef) return { ok: false, code: 'AREA_REQUIRED' };
  const z = b.zones.find((x) => x.ref === areaRef);
  // The site may serve fewer areas than the branch delivers to, never more.
  if (!z || (c.deliveryAreaRefs.length > 0 && !c.deliveryAreaRefs.includes(areaRef))) return { ok: false, code: 'AREA_NOT_SERVED' };
  return { ok: true, method, feeMinor: z.feeMinor, zone: z };
}
/** Scheduled preparation: not before the lead time, not beyond the advance window. null = as soon as possible. */
export function checkSchedule(s: unknown, c: SiteControlsFacts, prepMinutes: number, now: Date): { ok: true; at: string | null } | { ok: false; code: 'SCHEDULE_INVALID' | 'SCHEDULE_TOO_SOON' | 'SCHEDULE_TOO_FAR' } {
  if (s === undefined || s === null || s === '') return { ok: true, at: null };
  const t = typeof s === 'string' ? Date.parse(s) : NaN;
  if (!Number.isFinite(t)) return { ok: false, code: 'SCHEDULE_INVALID' };
  if (t < now.getTime() + Math.max(c.leadTimeMinutes, prepMinutes) * 60_000) return { ok: false, code: 'SCHEDULE_TOO_SOON' };
  if (t > now.getTime() + c.maxAdvanceDays * 86_400_000) return { ok: false, code: 'SCHEDULE_TOO_FAR' };
  return { ok: true, at: new Date(t).toISOString() };
}

// ───────────── payment ─────────────
export type PaymentMethod = 'ONLINE' | 'COD';
/** Cash on delivery only where the pharmacy says it is eligible, the site allows it, the order is a delivery and the cart path (no regulated item) is used. */
export function choosePayment(want: unknown, b: BranchFacts, c: SiteControlsFacts, method: Method, path: 'CART' | 'RX', codSupportedByBackend: boolean): { ok: true; method: PaymentMethod } | { ok: false; code: 'PAYMENT_METHOD_INVALID' | 'COD_NOT_ELIGIBLE' } {
  const w = want ?? 'ONLINE';
  if (w !== 'ONLINE' && w !== 'COD') return { ok: false, code: 'PAYMENT_METHOD_INVALID' };
  if (w === 'ONLINE') return { ok: true, method: 'ONLINE' };
  const siteAllows = c.paymentMethodRefs.length === 0 || c.paymentMethodRefs.includes('COD');
  if (path !== 'CART' || method !== 'DELIVERY' || !b.codEligible || !siteAllows || !codSupportedByBackend) return { ok: false, code: 'COD_NOT_ELIGIBLE' };
  return { ok: true, method: 'COD' };
}

// ───────────── prescription request intake ─────────────
export interface RxItemInput { name: string; strength?: string; quantity?: number }
const BLOCKED_KEYS = /(image|photo|picture|scan|file|attachment|base64|dataurl|upload|document)/i;
/** The site never carries prescription images or documents. Those go through the secure upload on a trusted Kiorly origin (portal handoff) or a vault record the patient owns. */
export function hasImagePayload(v: unknown, depth = 0): boolean {
  if (depth > 5 || v === null || typeof v !== 'object') return typeof v === 'string' && /^data:/i.test(v);
  if (Array.isArray(v)) return v.some((x) => hasImagePayload(x, depth + 1));
  return Object.entries(v as Record<string, unknown>).some(([k, x]) => (BLOCKED_KEYS.test(k) && k !== 'vaultRecordRef') || hasImagePayload(x, depth + 1));
}
const clean = (s: unknown, max: number): string => (typeof s === 'string' ? s.replace(/<[^>]*>/g, ' ').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
export function parseRxItems(raw: unknown): { ok: true; items: RxItemInput[] } | { ok: false; code: 'RX_ITEMS_REQUIRED' | 'RX_ITEMS_INVALID' } {
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, code: 'RX_ITEMS_REQUIRED' };
  if (raw.length > MAX_RX_ITEMS) return { ok: false, code: 'RX_ITEMS_INVALID' };
  const items: RxItemInput[] = [];
  for (const r of raw) {
    const o = r as Record<string, unknown>;
    const name = clean(o?.name, 120);
    const q = o?.quantity;
    if (!name || (q !== undefined && (!Number.isInteger(q) || (q as number) < 1 || (q as number) > 99))) return { ok: false, code: 'RX_ITEMS_INVALID' };
    const strength = clean(o.strength, 40);
    items.push({ name, ...(strength ? { strength } : {}), ...(q !== undefined ? { quantity: q as number } : {}) });
  }
  return { ok: true, items };
}
export const cleanNote = (s: unknown): string => clean(s, 500);
export const validContact = (c: unknown): c is { name: string; phone: string } => {
  const o = c as Record<string, unknown> | undefined;
  return !!o && typeof o.name === 'string' && o.name.trim().length >= 2 && o.name.length <= 80 && typeof o.phone === 'string' && /^\+?[0-9]{8,15}$/.test(o.phone.replace(/[\s-]/g, ''));
};
export const phoneHash = (siteId: string, phone: string): string => createHash('sha256').update(`${siteId}|${phone.replace(/[\s-]/g, '')}`).digest('hex');
export const guestSessionHash = (siteId: string, sessionId: string): string => createHash('sha256').update(`${siteId}|${sessionId}`).digest('hex');
export const actorKeyOf = (kind: string, id: string): string => `${kind}:${createHash('sha256').update(id).digest('hex').slice(0, 24)}`;
export const claimHash = (code: string): string => createHash('sha256').update(`ph-claim|${code}`).digest('hex');

// ───────────── the pharmacy system's order, as the site sees it ─────────────
export const BACKEND_STATUSES = ['PENDING_PAYMENT', 'PAID', 'SUBMITTED', 'ACCEPTED', 'PARTIALLY_ACCEPTED', 'READY', 'OUT_FOR_DELIVERY', 'DISPENSED', 'PARTIALLY_FULFILLED', 'REJECTED', 'CANCELLED', 'EXPIRED'] as const;
export type BackendStatus = (typeof BACKEND_STATUSES)[number];
export type ReviewState = 'NONE' | 'PENDING' | 'CLARIFICATION_REQUESTED' | 'ALTERNATIVE_PROPOSED' | 'REVISED_QUOTE' | 'ACCEPTED' | 'REJECTED';
export interface BackendLine { sku: string | null; name: string; qty: number; qtyAccepted: number; qtyFulfilled: number; unitPriceMinor: number }
export interface OrderSnapshot {
  orderId: string; status: BackendStatus; paymentStatus: 'NOT_REQUIRED' | 'CREATED' | 'PAID' | 'FAILED' | 'REFUND_REQUESTED' | 'REFUNDED'; paymentMethod: PaymentMethod;
  lines: BackendLine[]; subtotalMinor: number; deliveryFeeMinor: number; totalMinor: number; currency: string;
  review: { state: ReviewState; question: string | null; proposals: Array<{ proposalId: string; text: string; priceMinor: number | null }>; revisionId: string | null; revisedTotalMinor: number | null; reason: string | null };
  reservation: { held: boolean; expiresAt: string | null };
  deliveryFailed: boolean; refundMinor: number; version: number; updatedAt: string;
}

export interface Derived { request: string; payment: string; fulfillment: string; release: string; stage: Stage }
export type Stage = 'AWAITING_PAYMENT' | 'WITH_PHARMACIST' | 'CLARIFICATION_NEEDED' | 'ALTERNATIVE_PROPOSED' | 'REVISED_QUOTE' | 'ACCEPTED' | 'PARTIALLY_ACCEPTED' | 'PREPARING' | 'READY_FOR_PICKUP' | 'OUT_FOR_DELIVERY' | 'DELIVERY_FAILED' | 'COMPLETED' | 'PARTIALLY_FULFILLED' | 'REJECTED' | 'CANCELLED' | 'EXPIRED';
/** The one place the pharmacy order status becomes journey axes. The axes never imply each other: paid is not prepared, prepared is not handed over, handed over is not receipt released. */
export function deriveAxes(o: OrderSnapshot): Derived {
  const paid = o.paymentStatus === 'PAID';
  let payment: string = o.paymentMethod === 'COD' && o.paymentStatus === 'NOT_REQUIRED' ? 'NOT_REQUIRED' : paid ? 'PAID' : o.paymentStatus === 'FAILED' ? 'FAILED' : o.paymentStatus === 'NOT_REQUIRED' ? 'NOT_REQUIRED' : 'PENDING';
  if (o.paymentStatus === 'REFUND_REQUESTED') payment = 'REFUND_PENDING';
  if (o.paymentStatus === 'REFUNDED') payment = 'REFUNDED';
  const rv = o.review.state;
  const base = (stage: Stage, request: string, fulfillment: string, release = 'NOT_RELEASED'): Derived => ({ request, payment, fulfillment, release, stage });
  switch (o.status) {
    case 'PENDING_PAYMENT': return base('AWAITING_PAYMENT', 'RECEIVED', 'NOT_STARTED');
    case 'PAID': case 'SUBMITTED':
      if (rv === 'CLARIFICATION_REQUESTED') return base('CLARIFICATION_NEEDED', 'UNDER_REVIEW', 'NOT_STARTED');
      if (rv === 'ALTERNATIVE_PROPOSED') return base('ALTERNATIVE_PROPOSED', 'UNDER_REVIEW', 'NOT_STARTED');
      if (rv === 'REVISED_QUOTE') return base('REVISED_QUOTE', 'UNDER_REVIEW', 'NOT_STARTED');
      return base('WITH_PHARMACIST', o.status === 'PAID' && rv === 'NONE' ? 'RECEIVED' : 'UNDER_REVIEW', 'NOT_STARTED');
    case 'ACCEPTED': return base('PREPARING', 'CONFIRMED', 'IN_PROGRESS');
    case 'PARTIALLY_ACCEPTED': return base('PARTIALLY_ACCEPTED', 'CONFIRMED', 'IN_PROGRESS');
    case 'READY': return base('READY_FOR_PICKUP', 'CONFIRMED', 'PREPARED');
    case 'OUT_FOR_DELIVERY': return o.deliveryFailed ? base('DELIVERY_FAILED', 'CONFIRMED', 'FAILED') : base('OUT_FOR_DELIVERY', 'CONFIRMED', 'PREPARED');
    case 'DISPENSED': return base('COMPLETED', 'CONFIRMED', 'COMPLETED', 'RELEASED');
    case 'PARTIALLY_FULFILLED': return base('PARTIALLY_FULFILLED', 'CONFIRMED', 'COMPLETED', 'RELEASED');
    case 'REJECTED': return base('REJECTED', 'DECLINED', 'NOT_STARTED');
    case 'CANCELLED': return base('CANCELLED', 'CANCELLED', 'NOT_STARTED');
    case 'EXPIRED': return base('EXPIRED', 'EXPIRED', 'NOT_STARTED');
  }
}
/** Shortest legal path along one axis, so a pulled snapshot that jumped ahead (READY seen first, then DISPENSED) is applied through every intermediate state and never trips the guards. */
export function pathAlong(axis: Axis, from: string, to: string): string[] {
  if (from === to) return [];
  const t = transitionsOf(axis);
  const prev = new Map<string, string | null>([[from, null]]); const q = [from];
  while (q.length) {
    const c = q.shift()!;
    for (const n of t[c] ?? []) if (!prev.has(n)) { prev.set(n, c); q.push(n); }
  }
  if (!prev.has(to)) return [];
  const path: string[] = []; for (let c: string | null = to; c && c !== from; c = prev.get(c) ?? null) path.unshift(c);
  return path;
}
/** Open = something may still change: a live request, or money not yet settled after a terminal request. */
export function isOpenJourney(j: JourneyState): boolean {
  const terminal = ['DECLINED', 'EXPIRED', 'CANCELLED'].includes(j.request);
  if (terminal) return j.payment === 'PAID' || j.payment === 'REFUND_PENDING';
  if (j.fulfillment === 'COMPLETED') return j.payment === 'PENDING' || j.payment === 'AUTHORIZED' || j.payment === 'REFUND_PENDING';
  return true;
}

// ───────────── what the patient may do now ─────────────
export type PatientAction = 'CANCEL' | 'ANSWER_CLARIFICATION' | 'CONFIRM_ALTERNATIVE' | 'DECLINE_ALTERNATIVE' | 'ACCEPT_REVISED_QUOTE' | 'DECLINE_REVISED_QUOTE' | 'REDELIVER' | 'PAY' | 'CLAIM_RECEIPT' | 'REORDER';
export function availableActions(stage: Stage, o: { payment: string; path: 'CART' | 'RX'; receiptClaimed: boolean; hasReceipt: boolean; reviewAccepted: boolean }): PatientAction[] {
  const a: PatientAction[] = [];
  if (['AWAITING_PAYMENT', 'WITH_PHARMACIST', 'CLARIFICATION_NEEDED', 'ALTERNATIVE_PROPOSED', 'REVISED_QUOTE'].includes(stage)) a.push('CANCEL');
  if (stage === 'CLARIFICATION_NEEDED') a.push('ANSWER_CLARIFICATION');
  if (stage === 'ALTERNATIVE_PROPOSED') a.push('CONFIRM_ALTERNATIVE', 'DECLINE_ALTERNATIVE');
  if (stage === 'REVISED_QUOTE') a.push('ACCEPT_REVISED_QUOTE', 'DECLINE_REVISED_QUOTE');
  if (stage === 'DELIVERY_FAILED') a.push('REDELIVER', 'CANCEL');
  if (o.path === 'RX' && o.reviewAccepted && o.payment === 'PENDING') a.push('PAY');
  if (o.hasReceipt && !o.receiptClaimed) a.push('CLAIM_RECEIPT');
  if (['COMPLETED', 'PARTIALLY_FULFILLED'].includes(stage)) a.push('REORDER');
  return a;
}
export const reorderPermitted = (stage: Stage): boolean => stage === 'COMPLETED' || stage === 'PARTIALLY_FULFILLED';
export const receiptNoOf = (requestId: string): string => `RCP-${createHash('sha256').update(requestId).digest('hex').slice(0, 10).toUpperCase()}`;
