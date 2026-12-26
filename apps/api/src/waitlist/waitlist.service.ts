import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { KiorlyClient, KiorlyHttpError, KiorlyTransientError } from '@kiorly/platform/kiorly-link/kiorly-public';
import { Provider, WaitlistEntry, WaitlistOffer } from '@kiorly/prisma-client';
import { cfg } from '@kiorly/platform/common/config';
import { ApiError, badRequest, conflict, notFound, unavailable } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { BookingService } from '../booking/booking-public';
import { CatalogService } from '../catalog/catalog-public';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { EngagementService } from '@kiorly/platform/engagement/engagement-public';
import { ProviderMarketGate } from '../provider-availability/provider-market.gate';
import { BOOKING_INTERNAL_CAPABILITY, productForProvider } from '../provider-availability/provider-market.gate.core';
import { PatientService } from '@kiorly/platform/patient/patient-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';

/** G-P0-03: the `data` of a Clinic WAITLIST_OFFER / WAITLIST_OFFER_CREATED / WAITLIST_OFFER_EXPIRED (contracts 1.1.0 and 1.12.0). */
export interface ClinicOfferEnvelope { eventId?: string; tenantId?: string; data?: Record<string, any> }
export type ClinicOfferOutcome = 'APPLIED' | 'IGNORED' | 'UNKNOWN_BOOKING' | 'SCOPE_MISMATCH';

export interface JoinInput { providerId: string; typeId: string; preferredFrom?: string; preferredTo?: string; dependantId?: string; replacesBookingId?: string; /** Optional booking channel; omitted/unknown stays Marketplace mode (spec 6.3). */ channel?: string }

/**
 * KXM-BK-12 waitlist. Kiorly's own waitlist (FS03, `clinic.waitlist_autofill`) is staff/WhatsApp driven and exposes NO
 * marketplace endpoint or event for Kiorly patients (see Docs/NEEDS_HUMAN.md #19). Until it does, Kiorly keeps the waitlist
 * and uses the contracts that exist: slots API + SLOTS_CHANGED event -> offer -> hold (same BookingService as marketplace).
 * The Kiorly org flag `clinic.waitlist_autofill` is honoured: OFF => entries are kept, no automatic offers.
 */
@Injectable()
export class WaitlistService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('waitlist');
  private timer?: NodeJS.Timeout;
  constructor(
    private readonly prisma: PrismaService, private readonly catalog: CatalogService, private readonly booking: BookingService, private readonly flags: FlagsService,
    private readonly engagement: EngagementService, private readonly marketGate: ProviderMarketGate, private readonly patients: PatientService, @Optional() private readonly kiorly?: KiorlyClient,
  ) {}

  onModuleInit() {
    if (!cfg().jobsEnabled) return;
    this.timer = setInterval(() => void this.scan().catch((e) => this.log.warn(e.message)), 60_000);
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private presentOffer(o: WaitlistOffer) {
    return { id: o.id, startsAt: o.startsAt.toISOString(), endsAt: o.endsAt.toISOString(), status: o.status, expiresAt: o.expiresAt.toISOString(), bookingId: o.bookingId, source: o.source };
  }
  private presentEntry(e: WaitlistEntry & { offers: WaitlistOffer[] }, p?: Provider | null) {
    const raw: any = p?.raw ?? {};
    const doctor = p ? { id: p.id, nameEn: p.nameEn, nameAr: p.nameAr, specialty: p.specialty, photoUrl: raw.provider?.photoUrl ?? raw.provider?.photoRelativePath ?? null } : null;
    return { id: e.id, doctor, clinicNameEn: p?.clinicNameEn ?? null, clinicNameAr: p?.clinicNameAr ?? null, providerId: e.providerId, typeId: e.typeId, preferredFrom: e.preferredFrom?.toISOString() ?? null, preferredTo: e.preferredTo?.toISOString() ?? null, status: e.status, replacesBookingId: e.replacesBookingId ?? null, expiresAt: e.expiresAt.toISOString(), offers: e.offers.map((o) => this.presentOffer(o)) };
  }

  async join(sub: string, i: JoinInput) {
    const p = await this.prisma.provider.findUnique({ where: { id: i.providerId } });
    if (!p) throw notFound('PROVIDER_NOT_FOUND', 'Provider not found');
    // AH-C3 slice 2 (D-AR PMA): C4 waitlist join follows the booking channel split; unknown channel stays Marketplace mode.
    await this.marketGate.assertBookingChannel({
      market: p.market, product: productForProvider(p), channel: i.channel,
      providerOrgId: p.tenantId ?? undefined, branchId: p.clinicId ?? undefined,
      capability: (i.channel ?? '').toUpperCase() === 'CLINIC_LINK' ? BOOKING_INTERNAL_CAPABILITY : undefined,
    });
    if (p.status !== 'LIVE') throw conflict('LISTING_NOT_LIVE', 'Only live listings have a waitlist');
    if (i.dependantId) await this.patients.assertGuardian(sub, i.dependantId);
    if (!(await this.patients.profileBySub(sub))) throw notFound('PROFILE_NOT_FOUND', 'Complete your profile first');
    const from = i.preferredFrom ? new Date(i.preferredFrom) : null;
    const to = i.preferredTo ? new Date(i.preferredTo) : null;
    if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) throw badRequest('INVALID_WINDOW', 'invalid preferred window');
    if (from && to && to <= from) throw badRequest('INVALID_WINDOW', 'preferredTo must be after preferredFrom');
    if (to && to <= new Date()) throw badRequest('INVALID_WINDOW', 'preferredTo is in the past');
    let swap: { id: string; startsAt: Date } | null = null;
    if (i.replacesBookingId) {
      // Slice C: a patient who already holds a booking may wait for an EARLIER slot with the same doctor; the original is never touched until the Clinic accepts the move.
      const ob = await this.prisma.bookingIntent.findUnique({ where: { id: i.replacesBookingId } });
      if (!ob || ob.sub !== sub) throw notFound('BOOKING_NOT_FOUND', 'Booking not found');
      if (ob.status !== 'CONFIRMED' || ob.startsAt <= new Date()) throw conflict('BOOKING_NOT_CHANGEABLE', `Booking is ${ob.status}`);
      if (ob.providerId !== p.id || ob.typeId !== i.typeId) throw badRequest('SWAP_MISMATCH', 'An earlier slot can only be waited for with the same doctor and visit type');
      if (i.dependantId === undefined) i = { ...i, dependantId: ob.dependantId ?? undefined }; // the entry is for whoever the booking is for
      if ((i.dependantId ?? null) !== (ob.dependantId ?? null)) throw badRequest('SWAP_MISMATCH', 'The waiting entry must be for the same patient as the booking');
      swap = { id: ob.id, startsAt: ob.startsAt };
    }
    const existing = await this.prisma.waitlistEntry.findFirst({ where: { sub, providerId: p.id, typeId: i.typeId, dependantId: i.dependantId ?? null, replacesBookingId: swap?.id ?? null, status: { in: ['WAITING', 'OFFERED'] } }, include: { offers: true } });
    if (existing) return this.presentEntry(existing, p);
    // KXM-BK-12 / KX-03: the waitlist is for FULL schedules. If the doctor already has open slots in the patient's window the
    // patient must book directly; otherwise the autofill scan would immediately "offer" the pre-existing open slots.
    const nowDt = new Date();
    const slots = await this.catalog.slots(p, i.typeId, nowDt, new Date(nowDt.getTime() + cfg().waitlistHorizonDays * 86400_000), { fresh: true }).catch(() => []);
    const open = slots.filter((s) => new Date(s.startsAt) > nowDt && (!swap || new Date(s.startsAt) < swap.startsAt) && this.fits({ preferredFrom: from, preferredTo: to } as WaitlistEntry, new Date(s.startsAt)));
    if (open.length) throw conflict('SLOTS_AVAILABLE', 'This doctor has open slots: book directly instead of joining the waitlist', { nextSlots: open.slice(0, 3), openSlotCount: open.length });
    const horizon = new Date(Date.now() + cfg().waitlistHorizonDays * 86400_000);
    const e = await this.prisma.waitlistEntry.create({
      data: { id: newId('kx_wl'), sub, dependantId: i.dependantId, replacesBookingId: swap?.id ?? null, providerId: p.id, clinicId: p.clinicId, clinicianId: p.clinicianId, tenantId: p.tenantId, typeId: i.typeId, preferredFrom: from, preferredTo: to, expiresAt: to && to < horizon ? to : horizon },
      include: { offers: true },
    });
    await this.mirrorJoin(sub, e, p, i.dependantId);
    await this.catalog.track('waitlist_joined', { providerId: p.id, specialtyCode: p.specialty ?? undefined });
    return this.presentEntry(e, p);
  }

  /** Wave 9 (GC-2 consumer): tell the Clinic about the entry so its own waitlist autofill sees the patient. Best effort and off by default (`KIORLY_WAITLIST_MIRROR`): the Kiorly waitlist stays authoritative. */
  private async mirrorJoin(sub: string, e: WaitlistEntry, p: Provider, dependantId?: string): Promise<void> {
    if (!cfg().kiorlyWaitlistMirror || !this.kiorly) return;
    try {
      const id = await this.patients.bookingIdentity(sub, dependantId);
      await this.kiorly.waitlistJoin({
        externalRef: e.id, clinicId: p.clinicId, clinicianId: p.clinicianId ?? undefined, typeId: e.typeId, preferredFrom: e.preferredFrom?.toISOString(), preferredTo: e.preferredTo?.toISOString(),
        patient: { phone: id.phone, firstNameEn: id.firstNameEn, lastNameEn: id.lastNameEn, gender: id.gender, nationalId: id.nationalId, email: id.email }, marketplaceConsentGranted: await this.patients.hasConsent(sub, 'MARKETPLACE_PROCESSING'),
      });
    } catch (err) { this.log.warn(`clinic waitlist mirror failed for ${e.id}: ${(err as Error).message}`); }
  }
  private async mirrorLeave(entryId: string): Promise<void> {
    if (!cfg().kiorlyWaitlistMirror || !this.kiorly) return;
    try { await this.kiorly.waitlistLeave(entryId); } catch (err) { this.log.warn(`clinic waitlist leave failed for ${entryId}: ${(err as Error).message}`); }
  }

  async list(sub: string) {
    const rows = await this.prisma.waitlistEntry.findMany({ where: { sub, status: { not: 'CANCELLED' } }, include: { offers: { orderBy: { createdAt: 'desc' } } }, orderBy: { createdAt: 'desc' }, take: 100 });
    const provs = new Map((await this.prisma.provider.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.providerId))] } } })).map((p) => [p.id, p]));
    return rows.map((e) => this.presentEntry(e, provs.get(e.providerId)));
  }

  async cancel(sub: string, id: string) {
    const r = await this.prisma.waitlistEntry.updateMany({ where: { id, sub, status: { in: ['WAITING', 'OFFERED'] } }, data: { status: 'CANCELLED' } });
    if (!r.count) throw notFound('WAITLIST_ENTRY_NOT_FOUND', 'Waitlist entry not found');
    await this.mirrorLeave(id);
    await this.prisma.waitlistOffer.updateMany({ where: { entryId: id, status: 'OFFERED' }, data: { status: 'DECLINED', respondedAt: new Date() } });
    return { ok: true };
  }

  // ───────────── autofill ─────────────

  private fits(e: WaitlistEntry, startsAt: Date) {
    const t = startsAt.getTime();
    return (!e.preferredFrom || e.preferredFrom.getTime() <= t) && (!e.preferredTo || e.preferredTo.getTime() >= t);
  }

  /** Expire stale offers (slot goes back on the market), then offer open slots to the oldest fitting waiting entries. */
  async scan(opts: { clinicianId?: string } = {}) {
    const now = new Date();
    let offersExpired = 0, offersCreated = 0;
    const stale = await this.prisma.waitlistOffer.findMany({ where: { status: 'OFFERED', expiresAt: { lt: now } } });
    for (const o of stale) {
      const c = await this.prisma.waitlistOffer.updateMany({ where: { id: o.id, status: 'OFFERED' }, data: { status: 'EXPIRED', respondedAt: now } });
      if (c.count) { offersExpired++; await this.prisma.waitlistEntry.updateMany({ where: { id: o.entryId, status: 'OFFERED' }, data: { status: 'WAITING' } }); }
    }
    await this.prisma.waitlistEntry.updateMany({ where: { status: { in: ['WAITING', 'OFFERED'] }, expiresAt: { lt: now } }, data: { status: 'EXPIRED' } });
    // Slice C: a swap entry whose original booking is gone (cancelled, moved, past) has nothing left to improve
    const swaps = await this.prisma.waitlistEntry.findMany({ where: { status: { in: ['WAITING', 'OFFERED'] }, replacesBookingId: { not: null } }, select: { id: true, replacesBookingId: true } });
    for (const w of swaps) {
      const ob = await this.prisma.bookingIntent.findUnique({ where: { id: w.replacesBookingId! }, select: { status: true, startsAt: true } });
      if (!ob || ob.status !== 'CONFIRMED' || ob.startsAt <= now) await this.prisma.waitlistEntry.updateMany({ where: { id: w.id, status: { in: ['WAITING', 'OFFERED'] } }, data: { status: 'CANCELLED' } });
    }
    const entries = await this.prisma.waitlistEntry.findMany({ where: { status: 'WAITING', ...(opts.clinicianId ? { clinicianId: opts.clinicianId } : {}) }, orderBy: { createdAt: 'asc' }, take: 500 });
    const byProvider = new Map<string, WaitlistEntry[]>();
    for (const e of entries) byProvider.set(`${e.providerId}|${e.typeId}`, [...(byProvider.get(`${e.providerId}|${e.typeId}`) ?? []), e]);
    for (const [key, list] of byProvider) {
      const provider = await this.prisma.provider.findUnique({ where: { id: key.split('|')[0] } });
      if (!provider || provider.status !== 'LIVE') continue;
      if (!(await this.autofillOn(provider))) continue; // clinic.waitlist_autofill OFF: waitlist kept, no automatic offers
      let slots: { startsAt: string; endsAt: string }[];
      try { slots = await this.catalog.slots(provider, list[0].typeId, now, new Date(now.getTime() + cfg().waitlistHorizonDays * 86400_000), { fresh: true }); } catch { continue; } // never the 60 s read cache: a slot freed a moment ago (a cancellation) must be offered at once, and this is a background job, not the patient hot path
      for (const s of slots) {
        const startsAt = new Date(s.startsAt);
        if (startsAt <= now) continue;
        if (await this.prisma.waitlistOffer.findFirst({ where: { providerId: provider.id, startsAt, status: 'OFFERED' } })) continue; // already offered to someone
        for (const e of list) {
          if (e.status !== 'WAITING' || !this.fits(e, startsAt)) continue;
          if (e.replacesBookingId && !(await this.isEarlierThanOriginal(e.replacesBookingId, startsAt))) continue; // a swap entry is only ever offered a slot earlier than the booking it keeps
          const created = await this.offer(e, provider, s);
          if (created) { e.status = 'OFFERED'; offersCreated++; break; } // oldest fitting entry wins the slot
        }
      }
    }
    return { offersCreated, offersExpired };
  }

  private async isEarlierThanOriginal(bookingId: string, startsAt: Date): Promise<boolean> {
    const ob = await this.prisma.bookingIntent.findUnique({ where: { id: bookingId }, select: { status: true, startsAt: true } });
    return !!ob && ob.status === 'CONFIRMED' && startsAt < ob.startsAt;
  }

  private async autofillOn(p: Provider) {
    return this.flags.isEnabled('clinic.waitlist_autofill', { market: p.market, orgId: p.tenantId ?? undefined });
  }

  private async offer(e: WaitlistEntry, p: Provider, s: { startsAt: string; endsAt: string }) {
    const startsAt = new Date(s.startsAt);
    if (await this.prisma.waitlistOffer.findUnique({ where: { entryId_startsAt: { entryId: e.id, startsAt } } })) return null; // never re-offer a slot the patient already saw
    const expiresAt = new Date(Math.min(Date.now() + cfg().waitlistOfferMinutes * 60_000, startsAt.getTime()));
    // Slice C T06: the slot-level check in scan() is a read; two scans at once (two instances, a webhook and the timer) could both pass it and offer one slot to two patients.
    // The authoritative check runs here under a per-slot lock, in the same transaction that claims the entry and creates the offer.
    const o = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`waitlist-slot:${p.id}:${startsAt.toISOString()}`}))`;
      if (await tx.waitlistOffer.findFirst({ where: { providerId: p.id, startsAt, status: 'OFFERED' }, select: { id: true } })) return null; // somebody else was offered this slot a moment ago
      const claimed = await tx.waitlistEntry.updateMany({ where: { id: e.id, status: 'WAITING' }, data: { status: 'OFFERED' } });
      if (!claimed.count) return null;
      return tx.waitlistOffer.create({ data: { id: newId('kx_wo'), entryId: e.id, sub: e.sub, providerId: p.id, startsAt, endsAt: new Date(s.endsAt), expiresAt, source: 'KIORLY' } });
    });
    if (!o) return null;
    await this.engagement.notify(e.sub, { kind: 'WAITLIST_OFFER', params: { doctor: p.nameAr ?? p.nameEn ?? '', time: startsAt.toISOString(), until: expiresAt.toISOString() }, dedupeKey: `WAITLIST_OFFER:${o.id}` });
    return o;
  }

  async accept(sub: string, offerId: string) {
    const o = await this.prisma.waitlistOffer.findUnique({ where: { id: offerId }, include: { entry: true } });
    if (!o || o.sub !== sub) throw notFound('OFFER_NOT_FOUND', 'Offer not found');
    if (o.status !== 'OFFERED') throw conflict('OFFER_NOT_OPEN', `Offer is ${o.status}`, { status: o.status });
    if (o.expiresAt < new Date()) { await this.scan(); throw new ApiError(410, 'OFFER_EXPIRED', 'This offer expired; the slot was offered onward'); }
    if (o.source === 'CLINIC') return this.acceptClinicOffer(o);
    // Slice C T06: the offer is claimed BEFORE anything is asked of the Clinic. A double tap (or two devices) used to send several holds; the losers then failed with SLOT_TAKEN
    // (the winner's own hold) and marked the offer EXPIRED and the entry WAITING behind the winner's booking. Now exactly one request owns the offer.
    const claimed = await this.prisma.waitlistOffer.updateMany({ where: { id: o.id, status: 'OFFERED' }, data: { status: 'ACCEPTED', respondedAt: new Date() } });
    if (!claimed.count) throw conflict('OFFER_NOT_OPEN', 'Offer is no longer open', { status: 'ACCEPTED' });
    try {
      if (o.entry.replacesBookingId) {
        // Slice C: the patient already holds a booking. The Clinic moves THAT booking to the earlier slot in one step (its reschedule is atomic), so the original reservation
        // stays exactly as it was until the move has succeeded; no second hold, no second deposit, no moment with zero or two bookings.
        if (!(await this.isEarlierThanOriginal(o.entry.replacesBookingId, o.startsAt))) {
          await this.prisma.waitlistOffer.updateMany({ where: { id: o.id, bookingId: null }, data: { status: 'EXPIRED', respondedAt: new Date() } });
          await this.prisma.waitlistEntry.updateMany({ where: { id: o.entryId, status: 'OFFERED' }, data: { status: 'CANCELLED' } });
          throw conflict('ORIGINAL_NOT_ACTIVE', 'The booking this change was for is no longer active or the slot is not earlier than it');
        }
        const moved = await this.booking.reschedule(sub, o.entry.replacesBookingId, { startsAt: o.startsAt.toISOString(), endsAt: o.endsAt.toISOString() });
        await this.prisma.waitlistOffer.update({ where: { id: o.id }, data: { bookingId: o.entry.replacesBookingId } });
        await this.prisma.waitlistEntry.update({ where: { id: o.entryId }, data: { status: 'BOOKED' } });
        return moved;
      }
      const b = await this.booking.createIntent(sub, { providerId: o.providerId, typeId: o.entry.typeId, startsAt: o.startsAt.toISOString(), endsAt: o.endsAt.toISOString(), dependantId: o.entry.dependantId ?? undefined });
      await this.prisma.waitlistOffer.update({ where: { id: o.id }, data: { bookingId: b.id } });
      await this.prisma.waitlistEntry.update({ where: { id: o.entryId }, data: { status: 'BOOKED' } });
      return b;
    } catch (e) {
      if (e instanceof ApiError && e.code === 'SLOT_TAKEN') { // someone else got it: the offer is dead, the patient keeps waiting
        await this.prisma.waitlistOffer.updateMany({ where: { id: o.id, bookingId: null }, data: { status: 'EXPIRED', respondedAt: new Date() } });
        await this.prisma.waitlistEntry.updateMany({ where: { id: o.entryId, status: 'OFFERED' }, data: { status: 'WAITING' } });
      } else {
        // anything else (Clinic down, patient not ready): nothing was booked, so the patient may press Accept again while the offer lives
        await this.prisma.waitlistOffer.updateMany({ where: { id: o.id, status: 'ACCEPTED', bookingId: null }, data: { status: 'OFFERED', respondedAt: null } });
      }
      throw e;
    }
  }

  async decline(sub: string, offerId: string) {
    const o = await this.prisma.waitlistOffer.findUnique({ where: { id: offerId } });
    if (!o || o.sub !== sub) throw notFound('OFFER_NOT_FOUND', 'Offer not found');
    if (o.status !== 'OFFERED') throw conflict('OFFER_NOT_OPEN', `Offer is ${o.status}`, { status: o.status });
    await this.prisma.waitlistOffer.update({ where: { id: o.id }, data: { status: 'DECLINED', respondedAt: new Date() } });
    await this.reopenEntry(o.entryId);
    if (o.source === 'CLINIC' && o.clinicOfferId && this.kiorly) { // the Clinic holds the slot: tell it so the slot goes to the next person (best effort; its own hold expiry is the backstop)
      const entry = await this.prisma.waitlistEntry.findUnique({ where: { id: o.entryId }, select: { clinicId: true } });
      await this.kiorly.waitlistOfferRespond(o.clinicOfferId, 'decline', entry?.clinicId).catch((e: Error) => this.log.warn(`clinic waitlist decline failed for ${o.id}: ${e.message}`));
    }
    return { ok: true };
  }

  /** The entry goes back to WAITING only when no other offer of it is still open. */
  private async reopenEntry(entryId: string) {
    if (await this.prisma.waitlistOffer.count({ where: { entryId, status: 'OFFERED' } })) return;
    await this.prisma.waitlistEntry.updateMany({ where: { id: entryId, status: 'OFFERED' }, data: { status: 'WAITING' } });
  }

  // ───────────── G-P0-03: Clinic-originated offers ─────────────

  /**
   * WAITLIST_OFFER and WAITLIST_OFFER_CREATED (same payload): the Clinic's FS-03 autofill offered a slot to the Kiorly entry named by `waitlistRef`
   * (the Kiorly entry id, sent as externalRef by the mirror). The signature and the eventId receipt are checked by the webhook route before this.
   * Here: flag, scope (clinic, clinician and organisation of the entry), offerId dedupe (whichever of the two names arrives first creates the offer;
   * the other is IGNORED), out-of-order EXPIRED tombstone, late arrival kept as EXPIRED, then one E38 notification. Never throws for business reasons.
   */
  async onClinicOffer(env: ClinicOfferEnvelope): Promise<ClinicOfferOutcome> {
    if (!cfg().kiorlyWaitlistOffersInbound) return 'IGNORED'; // default: acknowledged as before (Kiorly's own scan keeps offering)
    const d = env.data ?? {};
    const offerId = typeof d.offerId === 'string' ? d.offerId : '';
    const startsAt = new Date(d.startsAt); const expiresAt = new Date(d.expiresAt);
    if (!offerId || typeof d.waitlistRef !== 'string' || Number.isNaN(startsAt.getTime()) || Number.isNaN(expiresAt.getTime())) return 'IGNORED'; // schema drift: logged by the route, nothing to act on
    if (await this.prisma.waitlistOffer.findUnique({ where: { clinicOfferId: offerId } })) return 'IGNORED'; // the twin event already created it
    const e = await this.prisma.waitlistEntry.findUnique({ where: { id: d.waitlistRef } });
    if (!e) return 'UNKNOWN_BOOKING';
    if (!this.inScope(e, d, env.tenantId) || (d.clinicianId && e.clinicianId !== d.clinicianId)) { this.log.warn(`clinic waitlist offer ${offerId} outside the scope of entry ${e.id}`); return 'SCOPE_MISMATCH'; }
    if (e.status !== 'WAITING' && e.status !== 'OFFERED') return 'IGNORED'; // the patient left, booked or the entry lapsed (the mirror told the Clinic)
    const endsAt = d.endsAt && !Number.isNaN(new Date(d.endsAt).getTime()) ? new Date(d.endsAt) : new Date(startsAt.getTime() + 30 * 60_000);
    const withdrawnFirst = await this.prisma.webhookReceipt.findFirst({ where: { type: 'WAITLIST_OFFER_EXPIRED', OR: [{ aggregateId: offerId }, { payload: { path: ['data', 'offerId'], equals: offerId } }] }, select: { eventId: true } });
    const lapsed = !!withdrawnFirst || expiresAt <= new Date() || startsAt <= new Date();
    const now = new Date();
    // The same slot may already have been offered to this entry by the Kiorly scan: that offer becomes the Clinic's (the Clinic holds the slot now), no second notice.
    const same = await this.prisma.waitlistOffer.findUnique({ where: { entryId_startsAt: { entryId: e.id, startsAt } } });
    if (same) {
      await this.prisma.waitlistOffer.update({ where: { id: same.id }, data: { source: 'CLINIC', clinicOfferId: offerId, expiresAt, ...(lapsed && same.status === 'OFFERED' ? { status: 'EXPIRED', respondedAt: now } : {}) } }).catch(() => undefined);
      if (lapsed) await this.reopenEntry(e.id);
      return 'APPLIED';
    }
    let o: WaitlistOffer;
    try {
      o = await this.prisma.waitlistOffer.create({ data: { id: newId('kx_wo'), entryId: e.id, sub: e.sub, providerId: e.providerId, startsAt, endsAt, expiresAt, source: 'CLINIC', clinicOfferId: offerId, ...(lapsed ? { status: 'EXPIRED', respondedAt: now } : {}) } });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') return 'IGNORED'; // the twin event won a concurrent race
      throw err;
    }
    if (lapsed) return 'APPLIED'; // recorded for the patient's history; a delayed or withdrawn offer is never announced
    await this.prisma.waitlistEntry.updateMany({ where: { id: e.id, status: { in: ['WAITING', 'OFFERED'] } }, data: { status: 'OFFERED' } });
    const p = await this.prisma.provider.findUnique({ where: { id: e.providerId } });
    await this.engagement.notify(e.sub, { kind: 'WAITLIST_OFFER', params: { doctor: p?.nameAr ?? p?.nameEn ?? '', time: startsAt.toISOString(), until: expiresAt.toISOString() }, dedupeKey: `WAITLIST_OFFER:${o.id}` });
    return 'APPLIED';
  }

  /** WAITLIST_OFFER_EXPIRED: the Clinic's offer lapsed, was withdrawn or the slot was taken. Closes the open offer (scope checked); the entry keeps waiting. */
  async onClinicOfferExpired(env: ClinicOfferEnvelope): Promise<ClinicOfferOutcome> {
    if (!cfg().kiorlyWaitlistOffersInbound) return 'IGNORED';
    const d = env.data ?? {};
    if (typeof d.offerId !== 'string' || !d.offerId) return 'IGNORED';
    const o = await this.prisma.waitlistOffer.findUnique({ where: { clinicOfferId: d.offerId }, include: { entry: true } });
    if (!o) return 'IGNORED'; // not seen yet (out of order): the receipt is the tombstone onClinicOffer reads
    if ((d.waitlistRef && d.waitlistRef !== o.entryId) || !this.inScope(o.entry, d, env.tenantId)) { this.log.warn(`clinic waitlist expiry ${d.offerId} outside the scope of entry ${o.entryId}`); return 'SCOPE_MISMATCH'; }
    const c = await this.prisma.waitlistOffer.updateMany({ where: { id: o.id, status: 'OFFERED' }, data: { status: 'EXPIRED', respondedAt: new Date() } });
    if (!c.count) return 'IGNORED';
    await this.reopenEntry(o.entryId);
    return 'APPLIED';
  }

  private inScope(e: WaitlistEntry, d: Record<string, any>, tenantId?: string) {
    if (d.clinicId !== e.clinicId) return false;
    if (tenantId && e.tenantId && tenantId !== e.tenantId) return false;
    return true;
  }

  /** Accept of a CLINIC offer: the Clinic holds the slot, so the answer goes to it (never a second Kiorly hold); BOOKED becomes a CONFIRMED Kiorly booking. */
  private async acceptClinicOffer(o: WaitlistOffer & { entry: WaitlistEntry }) {
    if (!this.kiorly || !o.clinicOfferId) throw unavailable('CLINIC_SYSTEM_BUSY', 'Clinic system unavailable', { retryable: true });
    const claimed = await this.prisma.waitlistOffer.updateMany({ where: { id: o.id, status: 'OFFERED' }, data: { status: 'ACCEPTED', respondedAt: new Date() } }); // the claim is the lock: a double tap answers 409
    if (!claimed.count) throw conflict('OFFER_NOT_OPEN', 'Offer is no longer open');
    let res: { outcome: string; appointmentId: string | null };
    try {
      res = (await this.kiorly.waitlistOfferRespond(o.clinicOfferId, 'accept', o.entry.clinicId)).data;
    } catch (e) {
      if (e instanceof KiorlyHttpError && e.status < 500) res = { outcome: 'UNAVAILABLE', appointmentId: null }; // the Clinic no longer knows the offer
      else {
        await this.prisma.waitlistOffer.updateMany({ where: { id: o.id, status: 'ACCEPTED', bookingId: null }, data: { status: 'OFFERED', respondedAt: null } }); // the patient may retry while the offer lives
        if (e instanceof KiorlyTransientError || e instanceof KiorlyHttpError) throw unavailable('CLINIC_SYSTEM_BUSY', 'Clinic system busy, try again shortly', { retryable: true });
        throw e;
      }
    }
    if (res.outcome !== 'BOOKED' || !res.appointmentId) {
      await this.prisma.waitlistOffer.update({ where: { id: o.id }, data: { status: 'EXPIRED' } });
      await this.reopenEntry(o.entryId);
      throw new ApiError(409, 'SLOT_TAKEN', 'Slot taken', { alternatives: [] });
    }
    const b = await this.booking.createConfirmedFromWaitlist({ sub: o.sub, dependantId: o.entry.dependantId, providerId: o.providerId, typeId: o.entry.typeId, appointmentId: res.appointmentId, startsAt: o.startsAt, endsAt: o.endsAt, offerId: o.id });
    await this.prisma.waitlistOffer.update({ where: { id: o.id }, data: { bookingId: b.id } });
    await this.prisma.waitlistEntry.update({ where: { id: o.entryId }, data: { status: 'BOOKED' } });
    await this.prisma.waitlistOffer.updateMany({ where: { entryId: o.entryId, status: 'OFFERED' }, data: { status: 'EXPIRED', respondedAt: new Date() } }); // any sibling offer is void now
    return this.booking.present(b);
  }

  /** SLOTS_CHANGED (aggregateId = clinicianId) and cancellations free capacity: try to fill from the waitlist. Never fails the webhook. */
  async onSlotsChanged(clinicianId?: string) {
    try { return await this.scan({ clinicianId }); } catch (e) { this.log.warn(`autofill scan failed: ${(e as Error).message}`); return { offersCreated: 0, offersExpired: 0 }; }
  }
}
