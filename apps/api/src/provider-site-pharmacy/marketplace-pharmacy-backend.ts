import { createHash } from 'node:crypto';
import { cfg } from '@kiorly/platform/common/config';
import { PayService } from '@kiorly/platform/pay/pay-public';
import { PharmacyService } from '../pharmacy/pharmacy-public';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { BackendLine, BackendStatus, BranchFacts, ItemFacts, OrderSnapshot } from './pharmacy-site-core';
import { PharmacyBackendError, type Capabilities, type PharmacyBackend, type PharmacyTarget, type PlaceCartInput, type SiteScope, type SubmitRxInput } from './pharmacy-site.ports';

/** Deterministic order id from the site request: a retry after a lost response finds the order that already exists. */
export const orderIdOfRef = (requestRef: string): string => `kx_ph_${createHash('sha256').update(`site|${requestRef}`).digest('base64url').slice(0, 20)}`;

type Present = Awaited<ReturnType<PharmacyService['present']>>;
const STATUS: Record<string, BackendStatus> = { PENDING_PAYMENT: 'PENDING_PAYMENT', PAID: 'PAID', SUBMITTED: 'SUBMITTED', READY: 'READY', OUT_FOR_DELIVERY: 'OUT_FOR_DELIVERY', DISPENSED: 'DISPENSED', PARTIALLY_FULFILLED: 'PARTIALLY_FULFILLED', PARTIAL_REVIEW: 'SUBMITTED', REJECTED: 'REJECTED', CANCELLED: 'CANCELLED' };

/**
 * The production backend of the Pharmacy provider site: ONE inventory and ONE payment system, reached through the existing marketplace pharmacy code.
 *  - Scope: the site's organisation is mapped to a pharmacy organisation (identity mapping KIORLY_PHARMACY) with a live partner connection; no mapping or no connection means no branches (fail closed).
 *  - Catalogue, availability-to-promise, authoritative quote and price: PharmacyService.search/pharmacies over the pharmacy partner API. Controlled items never leave the service.
 *  - Order: PharmacyService.putCart, setDelivery and createOrder (payment intent, hand-over to the pharmacy after payment, pharmacist validation, reservation at acceptance, dispensing, refunds, partial settlement).
 *  - Direct orders pass `direct: true` (no marketplace take rate) and a deterministic order id (retry safe).
 * What the pharmacy partner API has no endpoint for yet is declared in `capabilities()` as false and refused, never faked: cash on delivery, prescription intake without a signed vault prescription,
 * the pharmacist dialogue (clarification, approved alternative, revised quote) and scheduled preparation. The adapter and its tests already cover them against the fixture pharmacy.
 */
export class MarketplacePharmacyBackend implements PharmacyBackend {
  constructor(private readonly db: PrismaService, private readonly pharmacy: PharmacyService, private readonly pay: PayService) {}
  capabilities(): Capabilities { return { cod: false, rxIntake: false, reviewDialogue: false, scheduledPreparation: false }; }

  async scope(site: SiteScope): Promise<PharmacyTarget> {
    const none: PharmacyTarget = { registrationId: null, branchIds: [] };
    const org = await this.db.identityMapping.findFirst({ where: { product: 'KIORLY_PHARMACY', entityType: 'ORGANIZATION', canonicalId: site.organizationId, status: 'ACTIVE' }, select: { localId: true } });
    if (!org) return none;
    const conn = await this.db.partnerConnection.findFirst({ where: { kind: 'PHARMACY', orgRef: org.localId, status: 'LIVE', registrationId: { not: null } }, select: { registrationId: true } });
    if (!conn?.registrationId) return none;
    let wanted: string | null = null;
    if (site.branchId) {
      const m = await this.db.identityMapping.findFirst({ where: { product: 'KIORLY_PHARMACY', entityType: 'BRANCH', canonicalId: site.branchId, sourceOrgRef: org.localId, status: 'ACTIVE' }, select: { localId: true } });
      if (!m) return none;
      wanted = m.localId;
    }
    const list = await this.pharmacy.pharmacies(conn.registrationId).catch(() => []);
    return { registrationId: conn.registrationId, branchIds: list.map((p) => p.id).filter((id) => !wanted || id === wanted) };
  }
  private async list(t: PharmacyTarget) { return t.registrationId ? (await this.pharmacy.pharmacies(t.registrationId).catch(() => [])).filter((p) => t.branchIds.includes(p.id)) : []; }
  private async facts(t: PharmacyTarget, p: Awaited<ReturnType<PharmacyService['pharmacies']>>[number]): Promise<BranchFacts> {
    const allowed = await this.pharmacy.onlineOrdersAllowed(t.registrationId);
    return {
      branchId: p.id, nameEn: p.name, nameAr: null, addressEn: null, addressAr: null, phone: null, market: cfg().defaultMarket,
      // Where the capability switch is off the market permission is not established: regulated sale stays off (never enabled by default).
      onlineSale: allowed ? 'ENABLED' : 'UNKNOWN', open: true, pickup: p.pickup, deliveryEnabled: p.deliveryEnabled,
      zones: p.deliveryEnabled ? [{ ref: 'all', nameEn: 'Delivery area of the pharmacy', nameAr: null, feeMinor: p.deliveryFeeMinor }] : [], prepMinutes: p.prepMinutes ?? 30, currency: 'EGP', codEligible: false,
    };
  }
  async branches(t: PharmacyTarget) { const out: BranchFacts[] = []; for (const p of await this.list(t)) out.push(await this.facts(t, p)); return out; }
  async branch(t: PharmacyTarget, branchId: string) { const p = (await this.list(t)).find((x) => x.id === branchId); return p ? this.facts(t, p) : null; }

  async items(t: PharmacyTarget, branchId: string, q: { search?: string; skus?: string[] }): Promise<ItemFacts[]> {
    if (!t.branchIds.includes(branchId) || !t.registrationId) return [];
    const r = await this.pharmacy.search({ ...(q.search ? { q: q.search } : {}), pharmacyId: branchId, partnerId: t.registrationId });
    return r.items.filter((i) => i.pharmacyId === branchId && (!q.skus || q.skus.includes(i.sku))).map((i) => ({
      branchId, sku: i.sku, nameEn: i.name, nameAr: i.nameAr ?? null, activeIngredient: i.activeIngredient ?? null, strength: i.strength ?? null, form: i.form ?? null,
      // The partner catalogue has no pack, unit, category or promotion field yet: absent, never invented.
      pack: null, unit: null, category: null, priceMinor: i.priceMinor, rxRequired: i.rxRequired, controlled: false, available: i.available, sellableQty: null, promotion: null,
    }));
  }

  private snap(o: Present): OrderSnapshot {
    const status = STATUS[o.status] ?? 'SUBMITTED';
    const ps = o.payment?.status;
    const refunded = (o.refund?.totalMinor ?? 0) > 0;
    const full = status === 'DISPENSED'; const partial = status === 'PARTIALLY_FULFILLED';
    const lines: BackendLine[] = o.items.map((i) => {
      const refundLine = (o.refund?.lines as Array<{ sku: string; qtyFulfilled?: number }> | undefined)?.find((l) => l.sku === i.sku);
      const fulfilled = full ? i.qty : partial ? refundLine?.qtyFulfilled ?? 0 : 0;
      return { sku: i.sku, name: i.name, qty: i.qty, qtyAccepted: ['READY', 'OUT_FOR_DELIVERY'].includes(o.status) ? i.qty : fulfilled, qtyFulfilled: fulfilled, unitPriceMinor: i.unitPriceMinor };
    });
    // A payment that is only created or authorised is still pending for the patient; money counts as paid once captured.
    let paymentStatus: OrderSnapshot['paymentStatus'] = ps === 'REFUNDED' ? 'REFUNDED' : ps === 'CAPTURED' || ps === 'PARTIALLY_REFUNDED' ? 'PAID' : ps === 'FAILED' ? 'FAILED' : 'CREATED';
    if (refunded) paymentStatus = o.refund?.status === 'SETTLED' ? 'REFUNDED' : 'REFUND_REQUESTED';
    const stamp = [o.status, ps, o.refund?.status, o.refund?.totalMinor, o.readyAt, o.outForDeliveryAt, o.dispensedAt, o.rxStatus].join('|');
    return {
      orderId: o.id, status, paymentStatus, paymentMethod: 'ONLINE', lines, subtotalMinor: o.subtotalMinor, deliveryFeeMinor: o.deliveryFeeMinor, totalMinor: o.totalMinor, currency: o.currency,
      review: { state: o.rxStatus === 'PENDING' ? 'PENDING' : 'NONE', question: null, proposals: [], revisionId: null, revisedTotalMinor: null, reason: o.rejectionReason ?? null },
      // The pharmacy reserves stock at acceptance and releases it itself on reject or cancel; there is no early reservation from the website.
      reservation: { held: false, expiresAt: null }, deliveryFailed: false, refundMinor: o.refund?.totalMinor ?? 0,
      version: parseInt(createHash('sha256').update(stamp).digest('hex').slice(0, 8), 16), updatedAt: o.dispensedAt ?? o.outForDeliveryAt ?? o.readyAt ?? o.createdAt,
    };
  }

  async placeCart(t: PharmacyTarget, i: PlaceCartInput): Promise<OrderSnapshot> {
    const id = orderIdOfRef(i.requestRef);
    const existing = await this.pharmacy.get(i.sub, id).catch(() => null);
    if (existing) return this.snap(existing);
    if (!t.registrationId || !t.branchIds.includes(i.branchId)) throw new PharmacyBackendError('BRANCH_NOT_FOUND', 'Branch not found');
    if (i.paymentMethod !== 'ONLINE') throw new PharmacyBackendError('COD_NOT_ELIGIBLE', 'Cash on delivery is not available');
    try {
      await this.pharmacy.putCart(i.sub, { pharmacyId: i.branchId, partnerId: t.registrationId, items: i.lines });
      await this.pharmacy.setDelivery(i.sub, i.method === 'PICKUP' ? { method: 'PICKUP' } : { method: 'DELIVERY', address: { line1: i.address?.line1 ?? '', ...(i.address?.area ? { area: i.address.area } : {}), ...(i.address?.notes ? { notes: i.address.notes } : {}), phone: i.address?.phone ?? i.contact.phone } });
      return this.snap(await this.pharmacy.createOrder(i.sub, {}, { orderId: id, direct: true }));
    } catch (e) { throw this.refusal(e); }
  }
  /** The partner's refusals keep their stable codes; nothing else leaks. */
  private refusal(e: unknown): Error {
    const x = e as { code?: string; message?: string; getResponse?: () => unknown };
    const body = typeof x.getResponse === 'function' ? (x.getResponse() as Record<string, unknown>) : {};
    const code = (typeof body?.code === 'string' ? body.code : x.code) ?? 'PHARMACY_UNAVAILABLE';
    if (code === 'ITEM_UNAVAILABLE' || code === 'CONTROLLED_NOT_ORDERABLE' || code === 'RX_REQUIRED' || code === 'DELIVERY_NOT_AVAILABLE' || code === 'PICKUP_NOT_AVAILABLE' || code === 'FEATURE_DISABLED' || code === 'PRICE_CHANGED') return new PharmacyBackendError(code, x.message ?? code);
    return new PharmacyBackendError('PHARMACY_UNAVAILABLE', 'The pharmacy could not take the order now');
  }
  async submitRx(_t: PharmacyTarget, _i: SubmitRxInput): Promise<OrderSnapshot> { throw new PharmacyBackendError('UNSUPPORTED', 'The pharmacy partner API has no prescription intake with pharmacist review yet'); }

  async snapshot(t: PharmacyTarget, sub: string, orderId: string) {
    const o = await this.pharmacy.get(sub, orderId).catch(() => null);
    return o && o.partnerId !== undefined && (!t.registrationId || o.partnerId === t.registrationId) && t.branchIds.includes(o.pharmacyId) ? this.snap(o) : null;
  }
  async cancel(t: PharmacyTarget, sub: string, orderId: string, _reason: string) {
    if (!(await this.snapshot(t, sub, orderId))) throw new PharmacyBackendError('ORDER_NOT_FOUND', 'Order not found');
    try { return this.snap(await this.pharmacy.cancel(sub, orderId)); } catch (e) { const code = (e as { code?: string }).code; throw new PharmacyBackendError(code === 'ORDER_NOT_CANCELLABLE' ? 'ORDER_NOT_CANCELLABLE' : 'PHARMACY_UNAVAILABLE', (e as Error).message); }
  }
  /** Idempotent per payment and reason inside PayService (refunds only a captured, unreleased payment). */
  async refund(_t: PharmacyTarget, orderId: string, reason: string): Promise<'REFUNDED' | 'NOTHING_TO_REFUND'> {
    const o = await this.db.pharmacyOrder.findUnique({ where: { id: orderId }, select: { paymentId: true } });
    if (!o?.paymentId) return 'NOTHING_TO_REFUND';
    await this.pay.refundOrder(o.paymentId, reason.slice(0, 60));
    return 'REFUNDED';
  }
  /** The reservation lives in the pharmacy system and is released there when it rejects or cancels. Nothing is held on the website side. */
  async releaseReservation(): Promise<void> { return; }
  async checkout(t: PharmacyTarget, sub: string, orderId: string) {
    const o = await this.pharmacy.get(sub, orderId).catch(() => null);
    if (!o || !t.branchIds.includes(o.pharmacyId) || !o.payment) throw new PharmacyBackendError('ORDER_NOT_FOUND', 'Order not found');
    return { reference: o.payment.paymentId, amountMinor: o.totalMinor, currency: o.currency, expiresAt: new Date(Date.now() + 30 * 60_000).toISOString() };
  }
  private no(): never { throw new PharmacyBackendError('UNSUPPORTED', 'The pharmacy partner API does not take this yet'); }
  async answerClarification(): Promise<OrderSnapshot> { return this.no(); }
  async decideAlternative(): Promise<OrderSnapshot> { return this.no(); }
  async decideRevision(): Promise<OrderSnapshot> { return this.no(); }
  async retryDelivery(): Promise<OrderSnapshot> { return this.no(); }
  async claimGuest(_t: PharmacyTarget, guestSub: string, sub: string, orderIds: string[]): Promise<number> {
    if (!orderIds.length) return 0;
    return (await this.db.pharmacyOrder.updateMany({ where: { id: { in: orderIds }, sub: guestSub }, data: { sub } })).count;
  }
}
