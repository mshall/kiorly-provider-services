import { CommissionRateService } from '@kiorly/platform/commissions/commissions-public';
import { MARKETPLACE_OWNED_READS, type MarketplaceOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { Inject, Injectable, OnModuleInit, Optional } from '@nestjs/common';
import { PRODUCT_GROWTH, type ProductGrowthPort } from '@kiorly/platform/common/ports/growth.port';
import { LabBooking, Prisma } from '@kiorly/prisma-client';
import { createHash } from 'node:crypto';
import { cfg } from '@kiorly/platform/common/config';
import { badRequest, conflict, forbidden, notFound, unavailable, unprocessable } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { PartnerHttpError, PartnerTransientError } from '@kiorly/platform/common/partner-http';
import { PartnerRegistry, PartnerRouting } from '@kiorly/platform/partners/partners-public';
import { EngagementService } from '@kiorly/platform/engagement/engagement-public';
import { PatientService } from '@kiorly/platform/patient/patient-public';
import { PayService } from '@kiorly/platform/pay/pay-public';
import { PrismaService, Tx } from '@kiorly/platform/prisma/prisma.service';
import { RECORDS_RELAY, type RecordsRelayPort } from '@kiorly/platform/common/ports/records-relay.port';
import { LabClient, LabOrderIntent } from './lab.client';
import { LabOrderRelayService } from './lab-order-relay.service';
import { consentTokenFor } from '@kiorly/platform/common/lab-order-token';
import { isLabOrigin, labFeeMinor, type LabOrigin } from './lab-fee';
import { legacyLocale } from '@kiorly/platform/common/locales';

/** Per-partner (ORG scope) capability flag (see pharmacy.service): the global launch-locked kiorly.lab_bookings stays the route guard. */
const FLAG = 'lab.kiorly_bookings';
export interface LabBookInput { labId: string; partnerId?: string; testCodes: string[]; collectionType: 'HOME' | 'WALK_IN'; /** Electronic lab order this booking fulfils (diagnostics, ADR-079). The tests must be exactly the ordered ones. */ labOrderId?: string; slot: { startsAt: string; endsAt: string }; address?: { line1: string; area?: string; governorate?: string; notes?: string; phone?: string } }
const FINAL = new Set(['RESULT_RELEASED', 'REJECTED', 'CANCELLED']);

/**
 * Lab bookings (KX-03 §08, launch-locked kiorly.lab_bookings). Kiorly owns catalogue search, booking, home-collection slot and
 * payment; Kiorly Lab owns accession, collection, QC and result release. Results arrive as LabResultReleased and land in the
 * patient vault as a signed secure link only (KLCRIT03). Take rate: NEEDS_HUMAN config LAB_TAKE_RATE_BPS (0 while unset).
 */
@Injectable()
export class LabService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly client: LabClient,
    private readonly pay: PayService,
    @Inject(RECORDS_RELAY) private readonly records: RecordsRelayPort,
    private readonly patients: PatientService,
    private readonly engagement: EngagementService,
    private readonly routing: PartnerRouting,
    private readonly registry: PartnerRegistry,
    private readonly rates: CommissionRateService,
    private readonly relay: LabOrderRelayService,
    @Inject(MARKETPLACE_OWNED_READS) private readonly marketOwned: MarketplaceOwnedReads,
    @Optional() @Inject(PRODUCT_GROWTH) private readonly growth?: ProductGrowthPort,
    // GRW-P4-B2: product decision (optional: absent = exactly as before)
  ) {}

  onModuleInit() {
    this.pay.onOrderCaptured('LAB', (p) => this.onPaid(p.orderRef));
    this.patients.registerExport('labBookings', async (sub) => (await this.prisma.labBooking.findMany({ where: { sub } })).map((b) => ({ id: b.id, status: b.status, tests: b.tests, slotStartsAt: b.slotStartsAt, totalMinor: b.totalMinor })));
    this.patients.registerAnonymizer('labBookings', async (sub) => {
      await this.prisma.labBooking.updateMany({ where: { sub }, data: { address: Prisma.DbNull, sub: `deleted:${createHash('sha256').update(sub).digest('hex').slice(0, 10)}` } });
    });
  }

  /** Structured results name the lab that actually performed the tests; when it is not the booked lab a REFERENCE_LAB settlement line is produced (no price is invented). */
  /** V6-G: provider sites follow the lab's own order status. Listeners run after the registration check; one that fails never changes how the lab event is handled. */
  private readonly statusListeners: Array<(e: { bookingId: string; nextStatus: string }) => Promise<void>> = [];
  addStatusListener(fn: (e: { bookingId: string; nextStatus: string }) => Promise<void>): void { this.statusListeners.push(fn); }

  async notePerformingLab(orderId: string, performingLabId: string) {
    await this.prisma.labBooking.updateMany({ where: { OR: [{ partnerOrderId: orderId }, { id: orderId }], performingLabId: null }, data: { performingLabId } });
  }

  private async partner<T>(fn: () => Promise<{ data: T }>): Promise<T> {
    try { return (await fn()).data; } catch (e) {
      if (e instanceof PartnerTransientError) throw unavailable('LAB_SYSTEM_BUSY', 'Lab system busy, try again shortly', { retryable: true });
      // the partner switched the capability OFF on its side (e.g. the pharmacy orders flag): surface the universal FEATURE_DISABLED {key,scope}
      if (e instanceof PartnerHttpError && e.status === 403 && e.code === 'FEATURE_DISABLED') throw forbidden('FEATURE_DISABLED', 'This capability is temporarily unavailable at the partner', { key: typeof e.body?.key === 'string' ? e.body.key : e.body?.key, scope: e.body?.scope, partner: 'Lab'.toLowerCase() });
      if (e instanceof PartnerHttpError) throw unprocessable(e.code ?? 'LAB_REJECTED', 'Lab rejected the request');
      throw e;
    }
  }

  /** Lab ids one registration serves (location lookup for routing): the labs that appear in its test catalogue. */
  private readonly lister = async (registrationId: string) => [...new Set((await this.client.tests({}, registrationId)).data.items.map((t) => t.labId))];

  async searchTests(q: { q?: string; labId?: string; partnerId?: string }) {
    const regs: ({ id: string } | null)[] = q.partnerId ? [await this.routing.byPartnerId('LAB', FLAG, q.partnerId)]
      : q.labId ? [await this.routing.resolve('LAB', FLAG, q.labId, undefined, this.lister)]
        : await (async () => { const live = await this.routing.live('LAB', FLAG); return live.length || (await this.routing.hasAny('LAB')) ? live : [null]; })();
    const settled = await Promise.allSettled(regs.map(async (r) => ({ id: r?.id ?? null, items: (await this.client.tests({ q: q.q, labId: q.labId }, r?.id ?? null)).data.items })));
    const ok = settled.flatMap((x) => (x.status === 'fulfilled' ? [x.value] : []));
    if (!ok.length && settled.length) await this.partner(() => Promise.reject((settled.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason)); // a failing partner is skipped; all failing is an error
    return { items: ok.flatMap((g) => g.items.map((i) => ({ ...i, partnerId: g.id }))) };
  }

  async slots(labId: string, collectionType: string, from: Date, to: Date, tests?: string, partnerId?: string) {
    if (!['HOME', 'WALK_IN'].includes(collectionType)) throw badRequest('INVALID_COLLECTION_TYPE', 'collectionType must be HOME or WALK_IN');
    const reg = await this.routing.resolve('LAB', FLAG, labId, partnerId, this.lister);
    const d = await this.partner(() => this.client.slots(labId, { collectionType, from: from.toISOString(), to: to.toISOString(), tests }, reg?.id ?? null));
    return { labId, partnerId: reg?.id ?? null, collectionType, slots: d.slots };
  }

  /** Public wrapper for the comparison service: the lab's authoritative quote (prices + collection fee). */
  async quoteFor(labId: string, testCodes: string[], collectionType: 'HOME' | 'WALK_IN', partnerId?: string | null) {
    const reg = await this.routing.resolve('LAB', FLAG, labId, partnerId ?? undefined, this.lister);
    return this.partner(() => this.client.quote({ labId, testCodes, collectionType }, reg?.id ?? null));
  }

  /** `via.origin` is set by trusted server code only (a partner-signed storefront route); the patient body never carries it. Default MARKETPLACE = found and booked on Kiorly. */
  async book(sub: string, i: LabBookInput, via: { continuityId?: string | null; origin?: LabOrigin } = {}) {
    const origin: LabOrigin = isLabOrigin(via.origin) ? via.origin : 'MARKETPLACE';
    if (!i.testCodes?.length || new Set(i.testCodes).size !== i.testCodes.length || i.testCodes.length > 20) throw badRequest('INVALID_TESTS', '1-20 distinct test codes');
    const start = new Date(i.slot.startsAt);
    if (Number.isNaN(start.getTime()) || start <= new Date()) throw badRequest('INVALID_SLOT', 'slot must be in the future');
    if (i.collectionType === 'HOME' && !i.address?.line1?.trim()) throw badRequest('ADDRESS_REQUIRED', 'Home collection needs an address');
    const reg = await this.routing.resolve('LAB', FLAG, i.labId, i.partnerId, this.lister); // the registration that owns this lab (null = env default)
    const registrationId = reg?.id ?? null;
    // the slot must still be offered by the lab (it is the system of record for capacity)
    const offered = await this.partner(() => this.client.slots(i.labId, { collectionType: i.collectionType, from: new Date(start.getTime() - 60_000).toISOString(), to: new Date(start.getTime() + 3600_000).toISOString(), tests: i.testCodes.join(',') }, registrationId));
    if (!offered.slots.some((s) => new Date(s.startsAt).getTime() === start.getTime())) throw conflict('SLOT_TAKEN', 'That collection slot is no longer available', { alternatives: offered.slots.slice(0, 3) });
    if (i.labOrderId) await this.assertOrderBookable(sub, i.labOrderId, i.testCodes);
    const quote = await this.partner(() => this.client.quote({ labId: i.labId, testCodes: i.testCodes, collectionType: i.collectionType }, registrationId)); // price authority: the lab that owns this booking
    if (quote.tests.length !== i.testCodes.length) throw unprocessable('TEST_NOT_AVAILABLE', 'A selected test is not offered by this lab');
    const subtotal = quote.tests.reduce((s, t) => s + t.priceMinor, 0);
    const fee = i.collectionType === 'HOME' ? quote.collectionFeeMinor ?? 0 : 0;
    const id = newId('kx_lb');
    const b = await this.prisma.labBooking.create({
      data: { id, sub, labId: i.labId, registrationId, tests: quote.tests as object[], collectionType: i.collectionType, slotStartsAt: start, slotEndsAt: new Date(i.slot.endsAt), address: i.collectionType === 'HOME' ? (i.address as object) : undefined, status: 'PENDING_PAYMENT', subtotalMinor: subtotal, collectionFeeMinor: fee, totalMinor: subtotal + fee, origin, labOrderId: i.labOrderId, takeRateBps: origin === 'MARKETPLACE' ? cfg().labTakeRateBps : 0, rateSnapshot: origin === 'MARKETPLACE' ? ((await this.rates.snapshotForOrder(registrationId, 'LAB')) ?? undefined) as object | undefined : undefined },
    });
    if (i.labOrderId) await this.prisma.labOrder.updateMany({ where: { id: i.labOrderId }, data: { labBookingId: id } });
    const p = await this.pay.createOrderIntent({ orderRef: id, purpose: 'LAB', sub, partnerId: `lab:${i.labId}`, amountMinor: b.totalMinor, currency: b.currency });
    await this.prisma.labBooking.update({ where: { id }, data: { paymentId: p.id } });
    // GRW-P4-B2: one decision after the booking exists, never blocking it
    await this.growth?.decide({ product: 'LAB', factKind: 'LAB_BOOKING', factId: id, sub, orgRef: await this.registry.orgRefOf(registrationId), createdAt: b.createdAt, continuity: { entryId: via.continuityId ?? null } }); // GRW-P4-A
    return this.present(await this.prisma.labBooking.findUniqueOrThrow({ where: { id } }));
  }

  async present(b: LabBooking) {
    const p = b.paymentId ? await this.pay.getIntent(b.paymentId) : null;
    return {
      id: b.id, status: b.status, labId: b.labId, partnerId: b.registrationId, tests: b.tests as unknown as { code: string; name: string; priceMinor: number }[], collectionType: b.collectionType, slotStartsAt: b.slotStartsAt.toISOString(), slotEndsAt: b.slotEndsAt.toISOString(),
      subtotalMinor: b.subtotalMinor, collectionFeeMinor: b.collectionFeeMinor, totalMinor: b.totalMinor, currency: b.currency, resultRecordId: b.resultRecordId, labOrderId: b.labOrderId, origin: b.origin, rejectionReason: b.rejectionReason,
      payment: p ? { paymentId: p.id, status: p.status, checkoutUrl: p.status === 'CREATED' ? p.checkoutUrl : null, orchestrated: !!p.product && !!p.idempotencyKey } : null, // WS5: an orchestrated payment is paid on /payments/:id (any checkout action)
      createdAt: b.createdAt.toISOString(),
    };
  }
  private async owned(sub: string, id: string) {
    const b = await this.prisma.labBooking.findUnique({ where: { id } });
    if (!b || b.sub !== sub) throw notFound('LAB_BOOKING_NOT_FOUND', 'Lab booking not found');
    return b;
  }
  async list(sub: string) { return Promise.all((await this.prisma.labBooking.findMany({ where: { sub }, orderBy: { createdAt: 'desc' }, take: 100 })).map((b) => this.present(b))); }
  get(sub: string, id: string) { return this.owned(sub, id).then((b) => this.present(b)); }
  async opsList(status?: string, partnerId?: string) { const names = new Map((await this.marketOwned.partnerRegistration.findMany({ where: { kind: 'LAB' }, select: { id: true, name: true } })).map((r) => [r.id, r.name])); return Promise.all((await this.prisma.labBooking.findMany({ where: { ...(status ? { status } : {}), ...(partnerId ? { registrationId: partnerId } : {}) }, orderBy: { createdAt: 'desc' }, take: 200 })).map(async (b) => ({ ...(await this.present(b)), partnerName: (b.registrationId && names.get(b.registrationId)) || null, sub: b.sub, platformFeeMinor: b.platformFeeMinor, takeRateBps: b.takeRateBps }))); }

  private async move(b: LabBooking, from: string[], to: string, patch: Record<string, unknown> = {}, db: Tx | PrismaService = this.prisma) {
    return (await db.labBooking.updateMany({ where: { id: b.id, status: { in: from } }, data: { status: to, ...patch } })).count > 0;
  }

  async onPaid(bookingId: string) {
    const b = await this.prisma.labBooking.findUnique({ where: { id: bookingId } });
    if (!b) return;
    if (b.status === 'CANCELLED' || b.status === 'REJECTED') { // WS5 late success: paid after the booking was closed; refunded in full once, never submitted
      if (!b.paymentId) return;
      await this.pay.refundOrder(b.paymentId, 'PAID_AFTER_ORDER_CLOSED');
      if (!(await this.prisma.auditLog.count({ where: { action: 'lab.payment_for_closed_booking', resourceId: b.id } }))) await this.prisma.auditLog.create({ data: { actor: 'system', action: 'lab.payment_for_closed_booking', resource: 'LabBooking', resourceId: b.id, metadata: { paymentId: b.paymentId, bookingStatus: b.status } } });
      return;
    }
    if (b.status === 'PENDING_PAYMENT') await this.move(b, ['PENDING_PAYMENT'], 'PAID');
    await this.submit(bookingId);
  }

  async submit(bookingId: string) {
    const b = await this.prisma.labBooking.findUniqueOrThrow({ where: { id: bookingId } });
    if (b.status !== 'PAID') {
      if (b.status === 'SUBMITTED') await this.confirmationNotice(b); // V6 B17: a retry after a failed notify step sends it (deduplicated per booking), never a second order
      return b.status;
    }
    const prof = await this.patients.profileBySub(b.sub);
    const addr = (b.address ?? {}) as { line1?: string; area?: string; governorate?: string; notes?: string; phone?: string };
    const home = b.collectionType === 'HOME';
    const gender = /^f/i.test(prof?.gender ?? '') ? 'F' : /^m/i.test(prof?.gender ?? '') ? 'M' : undefined;
    const intent: LabOrderIntent = {
      sourceRef: b.id, labId: b.labId,
      patient: { fullName: prof?.nameEn ?? prof?.nameAr ?? 'Kiorly patient', phone: prof?.phone ?? undefined, externalId: b.sub, dateOfBirth: prof?.dateOfBirth?.toISOString().slice(0, 10), sex: gender, preferredLocale: legacyLocale(prof?.preferredLocale) },
      testCodes: (b.tests as unknown as { code: string }[]).map((t) => t.code),
      collection: { type: home ? 'HOME' : 'IN_LAB', address: home ? [addr.line1, addr.area, addr.governorate, addr.notes].filter(Boolean).join(', ') : undefined, windowStart: b.slotStartsAt.toISOString(), windowEnd: b.slotEndsAt.toISOString(), contactPhone: addr.phone ?? prof?.phone ?? undefined },
      consentChannels: ['KIORLY_VAULT'], vaultConsentToken: consentTokenFor(`vault|${b.id}`, b.sub), // the booking itself is the patient's request to receive the result in the Kiorly vault (secure link only)
    };
    if (b.labOrderId) {
      // contracts 1.18.0: the order goes to the lab the patient chose, as its issuer signed it, and the booking names it so the lab can verify it (fail closed: a lab that refuses it refuses the booking and the payment is refunded)
      const order = await this.prisma.labOrder.findUnique({ where: { id: b.labOrderId } });
      if (!order || order.status !== 'ISSUED' || (order.validUntil && order.validUntil <= new Date())) return this.reject(b, 'LAB_ORDER_NOT_ACTIVE');
      try { intent.electronicOrder = await this.relay.sendOrderToLab(order, b.registrationId); }
      catch (e) { if (e instanceof PartnerHttpError && e.status !== 401) return this.reject(b, e.code ?? `LAB_ORDER_${e.status}`); throw e; }
    }
    const acquisition = await this.growth?.acquisitionBlock({ product: 'LAB', factKind: 'LAB_BOOKING', factId: b.id, sub: b.sub, orgRef: await this.registry.orgRefOf(b.registrationId), createdAt: b.createdAt });
    if (acquisition) intent.acquisition = acquisition; // GRW-P4-B2: optional, same value on every retry
    try {
      const { data } = await this.client.createOrder(b.id, intent, b.registrationId);
      if (data.status === 'CANCELLED') return this.reject(b, 'LAB_CANCELLED');
      await this.move(b, ['PAID'], 'SUBMITTED', { partnerOrderId: data.orderId });
      await this.confirmationNotice(b);
      return 'SUBMITTED';
    } catch (e) {
      if (e instanceof PartnerHttpError && e.status !== 401) return this.reject(b, e.code ?? `LAB_${e.status}`); // 401 = our credentials: never auto-refund
      throw e; // transient: outbox retry, same Idempotency-Key
    }
  }

  private confirmationNotice(b: LabBooking) {
    return this.engagement.notify(b.sub, { kind: 'LAB_BOOKING_CONFIRMED', params: { time: b.slotStartsAt.toISOString() }, dedupeKey: `LAB_BOOKING_CONFIRMED:${b.id}` });
  }

  /** An electronic order is booked once, for exactly its tests, by its own patient, while ISSUED and unexpired. Nothing is added automatically. */
  private async assertOrderBookable(sub: string, labOrderId: string, testCodes: string[]) {
    const o = await this.prisma.labOrder.findUnique({ where: { id: labOrderId } });
    if (!o || o.sub !== sub) throw notFound('LAB_ORDER_NOT_FOUND', 'Lab order not found');
    if (o.status !== 'ISSUED') throw conflict('LAB_ORDER_NOT_ACTIVE', `Lab order is ${o.status}`);
    if (o.validUntil && o.validUntil <= new Date()) throw conflict('LAB_ORDER_EXPIRED', 'This lab order has expired');
    const want = (o.tests as { code?: string }[]).map((t) => t.code).filter((c): c is string => !!c).sort();
    const got = [...testCodes].sort();
    if (!want.length || want.length !== got.length || want.some((c, k) => c !== got[k])) throw unprocessable('ORDER_TESTS_MISMATCH', 'The booking must contain exactly the tests on the lab order', { orderTests: want });
    if (o.labBookingId) {
      const cur = await this.prisma.labBooking.findUnique({ where: { id: o.labBookingId }, select: { status: true } });
      if (cur && !['REJECTED', 'CANCELLED'].includes(cur.status)) throw conflict('LAB_ORDER_ALREADY_BOOKED', 'This lab order already has an active booking');
    }
  }
  /** A booking that ended without a result frees its order; a released result completes it. */
  private async settleOrder(b: LabBooking, to: 'ISSUED' | 'FULFILLED') {
    if (!b.labOrderId) return;
    await this.prisma.labOrder.updateMany({ where: { id: b.labOrderId, status: { in: ['ISSUED', 'FULFILLED'] } }, data: to === 'FULFILLED' ? { status: 'FULFILLED', labBookingId: b.id } : { labBookingId: null } });
  }

  /** Status change + refund in ONE transaction: a reader that sees the final status also sees the refunded payment. */
  private async moveAndRefund(b: LabBooking, from: string[], to: 'REJECTED' | 'CANCELLED', patch: Record<string, unknown> = {}): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const moved = await this.move(b, from, to, patch, tx);
      if (moved && b.paymentId) await this.pay.refundOrder(b.paymentId, to, tx);
      if (moved) await this.settleOrder(b, 'ISSUED');
      return moved;
    });
  }

  private async reject(b: LabBooking, reason: string) {
    await this.moveAndRefund(b, ['PAID', 'SUBMITTED'], 'REJECTED', { rejectionReason: reason.slice(0, 120) });
    return 'REJECTED';
  }

  async cancel(sub: string, id: string) {
    const b = await this.owned(sub, id);
    if (b.status === 'PENDING_PAYMENT') { await this.moveAndRefund(b, ['PENDING_PAYMENT'], 'CANCELLED'); return this.get(sub, id); }
    if (!['PAID', 'SUBMITTED'].includes(b.status)) throw conflict('LAB_BOOKING_NOT_CANCELLABLE', `Booking is ${b.status}`);
    if (b.partnerOrderId) {
      try { await this.client.cancelOrder(b.id, 'PATIENT_CANCELLED', b.registrationId); } catch (e) {
        if (e instanceof PartnerHttpError) throw conflict('LAB_BOOKING_NOT_CANCELLABLE', 'The lab already collected or started processing this order');
        throw unavailable('LAB_SYSTEM_BUSY', 'Lab system busy, try again shortly', { retryable: true });
      }
    }
    await this.moveAndRefund(b, ['PAID', 'SUBMITTED'], 'CANCELLED');
    return this.get(sub, id);
  }
  async resubmit(id: string) { return { status: await this.submit(id) }; }

  /** The event was verified against ONE registration's webhook secret: it may only touch that registration's own bookings (a second lab cannot release or cancel another's). */
  private async foreign(b: LabBooking, ctx: { registrationId?: string | null }, type: string): Promise<boolean> {
    if (!ctx.registrationId || !b.registrationId || ctx.registrationId === b.registrationId) return false;
    await this.prisma.auditLog.create({ data: { actor: 'lab', action: 'lab.event_from_other_registration', resource: 'LabBooking', resourceId: b.id, metadata: { type, from: ctx.registrationId, owner: b.registrationId } } });
    return true;
  }

  /** LabOrderStatusChanged (draft contract): COLLECTED is shown to the patient; a lab-side CANCELLED before collection refunds in full. Other states are ignored. */
  async onStatusChanged(d: { orderId?: string; sourceRef?: string | null; nextStatus?: string }, ctx: { registrationId?: string | null } = {}): Promise<'APPLIED' | 'IGNORED' | 'UNKNOWN_ORDER'> {
    const b = await this.prisma.labBooking.findFirst({ where: { OR: [...(d.orderId ? [{ partnerOrderId: d.orderId }] : []), ...(d.sourceRef ? [{ id: d.sourceRef }] : [])] } });
    if (!b) return 'UNKNOWN_ORDER';
    if (await this.foreign(b, ctx, 'LabOrderStatusChanged')) return 'IGNORED';
    if (d.nextStatus) for (const l of this.statusListeners) await l({ bookingId: b.id, nextStatus: d.nextStatus }).catch(() => undefined);
    if (FINAL.has(b.status)) return 'IGNORED';
    if (d.nextStatus === 'COLLECTED') return (await this.move(b, ['PAID', 'SUBMITTED'], 'COLLECTED')) ? 'APPLIED' : 'IGNORED';
    if (d.nextStatus === 'CANCELLED') { await this.reject(b, 'LAB_CANCELLED'); return 'APPLIED'; }
    return 'IGNORED';
  }

  /** LabResultReleased: vault entry (secure link only) + release the held payment minus Kiorly's take. Walk-in results (no Kiorly booking) still reach a consenting vault. */
  async onResultReleased(d: { reportId: string; orderId: string; labId: string; patientRef: string; reportVersion: number; signedAt: string; secureLink: string; channels?: string[] }, ctx: { registrationId?: string | null } = {}): Promise<'APPLIED' | 'IGNORED' | 'UNMAPPED_PATIENT'> {
    const b = await this.prisma.labBooking.findFirst({ where: { OR: [{ partnerOrderId: d.orderId }, { id: d.orderId }] } });
    if (b && (await this.foreign(b, ctx, 'LabResultReleased'))) return 'IGNORED';
    const outcome = await this.records.storeLabResult({ ...d, patientRef: b?.sub ?? d.patientRef });
    if (!b || FINAL.has(b.status)) return outcome;
    const rec = outcome === 'APPLIED' ? await this.marketOwned.sharedRecord.findFirst({ where: { sub: b.sub, kind: 'LAB_RESULT', sourceRef: d.reportId } }) : null;
    if (await this.move(b, ['PAID', 'SUBMITTED', 'COLLECTED'], 'RESULT_RELEASED', { resultRecordId: rec?.id ?? null })) {
      const fee = labFeeMinor(b); // only MARKETPLACE-origin bookings carry the commission (ADR-078); take on booking (tests) value, rate snapshotted at booking time (COM-2: default or the partner's own rate)
      await this.prisma.labBooking.update({ where: { id: b.id }, data: { platformFeeMinor: fee } });
      if (b.paymentId) await this.pay.releaseOrder(b.paymentId, { feeMinor: fee });
      await this.settleOrder(b, 'FULFILLED');
    }
    return outcome === 'UNMAPPED_PATIENT' ? 'APPLIED' : outcome;
  }

  /** Contracts 1.18.0: the lab's events about an order a Clinic issued go back to that Clinic (type and ids resolved here; see LabOrderRelayService). Never touches the booking or the payment. */
  forwardToClinic(type: string, data: Record<string, any>, eventId?: string) { return this.relay.forwardToClinic(type, data, eventId); }
  onClinicOrderEvent(type: 'LabOrderIssued' | 'LabOrderCancelled' | 'LabOrderSuperseded', env: Record<string, any>) { return this.relay.onClinicOrderEvent(type, env); }
  relayCriticalAck(env: Record<string, any>) { return this.relay.relayCriticalAck(env); }
}
