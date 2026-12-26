import { SVC, type ServiceHandles } from '@kiorly/platform/common/ports/service-handles';
import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { MARKETPLACE_OWNED_READS, type MarketplaceOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { BookingIntent, Prisma, Provider } from '@kiorly/prisma-client';
import { createHash } from 'node:crypto';
import { cfg } from '@kiorly/platform/common/config';
import { ApiError, badRequest, conflict, forbidden, notFound, unavailable, unprocessable } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { CatalogService } from '../catalog/catalog-public';
import { passportScaleOn } from '@kiorly/platform/common/passport-scale-flags';
import { isPortRemote, PortClients } from '@kiorly/platform/service-ports/service-ports-public';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { ownerPatientMarket, PATIENT_MARKET_UNKNOWN, patientMarketOwnerReadOn, patientMarketStrict, resolvePatientMarket, type PatientIdentityReader } from './patient-market';
import { providerSitesOn, PROVIDER_SITES_VAR } from '../provider-sites/provider-sites-public';
import { EngagementService } from '@kiorly/platform/engagement/engagement-public';
import { ProviderMarketGate } from '../provider-availability/provider-market.gate';
import { BOOKING_INTERNAL_CAPABILITY, productForProvider } from '../provider-availability/provider-market.gate.core';
import { KiorlyClient, KiorlyHttpError, KiorlyTransientError } from '@kiorly/platform/kiorly-link/kiorly-public';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { ReviewInviteService } from './review-invite.service';
import { PatientService } from '@kiorly/platform/patient/patient-public';
import { PayService } from '@kiorly/platform/pay/pay-public';
import { BOOKING_GROWTH, REWARDS_PORT, SPONSORED_DISCOUNT_PORT, type BookingGrowthContext, type BookingGrowthPort, type RewardsPort, type SponsoredDiscountPort } from '@kiorly/platform/common/ports/growth.port';
import { VISIT_TIMES_KIND, visitTimesDetail } from '@kiorly/platform/common/visit-facts';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { AddressService, VisitAddress } from '@kiorly/platform/address/address-public';
import { ReliabilityService, type Urgency } from '@kiorly/platform/reliability/reliability-public';
import { addressForLog, normalizeDistrict } from '@kiorly/platform/common/district';
import { isTelehealthEvent, parseTelehealth, presentTelehealth, safeJoinUrl, TELE_EVENT_STATE, TeleBlock, TeleState } from './telehealth';
import { BookingStatus, fromKiorlyStatus, HomeState, isHomeEvent, isTerminal, nextHomeState, nextStatus } from './booking-state';
import { analyticsTotal, ANALYTICS_AGGREGATE_DEFAULT_NAMES, type AnalyticsAggregateAnswer } from '@kiorly/contracts';

export interface CreateIntentInput {
  providerId: string; typeId: string; startsAt: string; endsAt?: string; dependantId?: string; channel?: 'MARKETPLACE' | 'CLINIC_LINK' | 'WHATSAPP'; bookingPageSlug?: string;
  /** Rev 2.3 (KXMHV02/03): HOME visits carry the patient's address-book entry; the fee entry of `typeId` decides the location, this only guards mismatches. */
  serviceLocation?: 'IN_CLINIC' | 'HOME'; addressId?: string; carePlanId?: string;
  /** GRW-P1-C: signed in-session provider link token (`lt`) the request carried. Verified by the attribution function, never trusted here. */
  lt?: string;
  /** Patient reliability: ROUTINE (default) | URGENT | EMERGENCY. URGENT and EMERGENCY are never asked for a reliability deposit. */
  urgency?: Urgency;
}
/** Home sub-state change delivered to listeners (family share, KXMHV07). Carries NO address. */
export type HomeStatusKind = 'ASSIGNED' | 'EN_ROUTE' | 'ARRIVED' | 'FINISHED' | 'ABORTED_UNSAFE' | 'CONFIRMED';
export type HomeListener = (b: BookingIntent, kind: HomeStatusKind) => Promise<void>;
export interface ConfirmInput { marketplaceConsent: boolean; remindersConsent?: boolean; notes?: string }

interface KiorlyEventCtx { type: string; aggregateId?: string; data: Record<string, any> }

/** Gap closure: a confirm claim older than this is taken over (the instance that held it is gone); a waiting instance gives up after CONFIRM_WAIT_MS. */
export type CalendarBooking = Pick<BookingIntent, 'id' | 'sub' | 'providerId' | 'status' | 'startsAt' | 'endsAt' | 'holdExpiresAt'>;
/** The practitioner calendar plugs in here (registered by its own module, so booking does not depend on it). */
export interface BookingCalendarPort {
  /** Before the Clinic is asked for a hold; throwing refuses the booking. */
  reserve(b: CalendarBooking, market: string): Promise<void>;
  /** After a booking changed; never allowed to fail the booking. */
  sync(b: CalendarBooking): Promise<void>;
}
export const CONFIRM_LEASE_MS = 45_000;
export const CONFIRM_WAIT_MS = 10_000;

@Injectable()
export class BookingService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('booking');
  private timer?: NodeJS.Timeout;
  private homeListeners: HomeListener[] = [];
  constructor(
    private readonly prisma: PrismaService,
    private readonly kiorly: KiorlyClient,
    private readonly catalog: CatalogService,
    private readonly flags: FlagsService,
    private readonly patients: PatientService,
    private readonly pay: PayService,
    private readonly engagement: EngagementService,
    private readonly outbox: OutboxService,
    private readonly reviewInvite: ReviewInviteService,
    private readonly marketGate: ProviderMarketGate,
    private readonly addresses: AddressService,
    @Inject(BOOKING_GROWTH) private readonly growth: BookingGrowthPort,
    @Inject(MARKETPLACE_OWNED_READS) private readonly marketOwned: MarketplaceOwnedReads,
    @Optional() @Inject(REWARDS_PORT) private readonly rewards?: RewardsPort,
    /** GRW-P2-S: provider-sponsored discounts (flag growth.sponsored_promotions, launch-locked). Absent or OFF: the booking call is byte-identical to before. */
    @Optional() @Inject(SPONSORED_DISCOUNT_PORT) private readonly sponsored?: SponsoredDiscountPort,
    /** Patient reliability (kiorly.patient_reliability): protection only. It may ADD a deposit to a ROUTINE booking; it never blocks one and never touches urgent or emergency visits. */
    @Optional() private readonly reliability?: ReliabilityService,
    /** Depth Master 04: the single availability decision,
    applied again at submission time (a pause or a closed mode stops new holds and confirms; existing bookings are untouched). */
    @Optional() @Inject(SVC.availability) private readonly availability?: ServiceHandles['availability'],
    /** PASSPORT_SCALE_01 s23: the launch gate for NEW marketplace bookings only (provider links, existing bookings, refunds and recovery are never gated). Absent or OFF: nothing changes. */
    @Optional() @Inject(SVC.passportLaunch) private readonly launchGate?: ServiceHandles['passportLaunch'],
    /** D09 wave 3: the marketplace-owned analytics aggregate (signed port); absent/denied → zeros flagged degraded. */
    @Optional() @Inject(SVC.analyticsAggregate) private readonly analyticsAggregate?: ServiceHandles['analyticsAggregate'],
    /** W573: resolves the signed `patient-identity` client lazily (BookingModule does not import ServicePortsModule); absent: no owner lookup, the guard behaves as in F2. */
    @Optional() private readonly moduleRef?: ModuleRef
  ) {}

  private identityReader(): PatientIdentityReader | undefined {
    try { return this.moduleRef?.get(PortClients, { strict: false })?.get('patient-identity') as unknown as PatientIdentityReader | undefined; } catch { return undefined; }
  }

  /** Other modules (family share) subscribe to home status changes without this module importing them. */
  onHomeStatus(fn: HomeListener) { this.homeListeners.push(fn); }
  private calendar?: BookingCalendarPort;
  registerCalendar(port: BookingCalendarPort) { this.calendar = port; }
  private async syncCalendar(b: BookingIntent) {
    await this.calendar?.sync(b).catch((e) => this.log.warn(`calendar sync failed for ${b.id}: ${(e as Error).message}`));
  }
  private async emitHome(b: BookingIntent, kind: HomeStatusKind) {
    for (const fn of this.homeListeners) await fn(b, kind).catch((e) => this.log.warn(`home listener failed for ${b.id}: ${(e as Error).message}`));
  }

  onModuleInit() {
    this.catalog.onSupplyStopped((id, status) => this.resolveSupplyStopped(id, status).then(() => undefined));
    this.outbox.register('pay.deposit_captured', (e) => this.onDepositCaptured(e.payload));
    this.outbox.register('pay.review_resolved', (e) => this.onReviewResolved(e.payload)); // KXMPAY07 ops decision -> booking deposit status
    this.patients.registerExport('bookings', async (sub) => (await this.prisma.bookingIntent.findMany({ where: { sub } })).map((b) => ({ id: b.id, status: b.status, startsAt: b.startsAt, providerId: b.providerId, depositStatus: b.depositStatus })));
    this.patients.registerAnonymizer('bookings', async (sub) => {
      const h = createHash('sha256').update(sub).digest('hex').slice(0, 10);
      await this.prisma.bookingIntent.updateMany({ where: { sub }, data: { patientSnapshot: undefined as never, sub: `deleted:${h}`, dependantId: null } });
    });
    if (cfg().jobsEnabled) {
      this.timer = setInterval(() => void this.expireHolds().catch((e) => this.log.warn(e.message)), 30_000);
      this.timer.unref();
      const nightly = setInterval(() => { if (new Date().getUTCHours() === 2) void this.reconcileNightly().catch(() => undefined); }, 3600_000);
      nightly.unref();
    }
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  // ───────────── helpers ─────────────

  private async ev(bookingId: string, kind: string, detail?: unknown, from?: string, to?: string) {
    await this.prisma.bookingEvent.create({ data: { bookingId, kind, fromStatus: from, toStatus: to, detail: (detail ?? undefined) as any } });
  }

  private async owned(sub: string, id: string): Promise<BookingIntent> {
    const b = await this.prisma.bookingIntent.findUnique({ where: { id } });
    if (!b || b.sub !== sub) throw notFound('BOOKING_NOT_FOUND', 'Booking not found');
    return b;
  }

  /** Guarded transition (optimistic): only moves if status is still `from`. Returns the new row or null. */
  private async move(b: BookingIntent, to: BookingStatus, patch: Record<string, unknown> = {}, detail?: unknown): Promise<BookingIntent | null> {
    const r = await this.prisma.bookingIntent.updateMany({ where: { id: b.id, status: b.status }, data: { ...patch, status: to, version: { increment: 1 }, ...(isTerminal(to) ? { terminalAt: new Date() } : {}) } });
    if (!r.count) return null;
    await this.ev(b.id, 'STATE', detail, b.status, to);
    await this.growthFact(b, to, detail);
    if (isTerminal(to) && b.serviceLocation === 'HOME') await this.addresses.scheduleMask(b.id); // KXMHV10: doorstep lines hidden 24 h after the visit
    const next = await this.prisma.bookingIntent.findUniqueOrThrow({ where: { id: b.id } });
    await this.syncCalendar(next);
    return next;
  }

  /** KX-32 section 06 mapping: BookingConfirmed from CONFIRMED, BookingAttended from CHECKED_IN or COMPLETED, BookingCancelled from CANCELLED. Duplicate facts are suppressed by the growth stream. */
  private async growthFact(b: BookingIntent, to: BookingStatus, detail?: unknown) {
    const d = (detail ?? {}) as { newPatient?: boolean; via?: string };
    if (to === 'CONFIRMED') await this.growth.fact('BookingConfirmed', b, 'EG');
    else if (to === 'CHECKED_IN' || to === 'COMPLETED') { if (to === 'COMPLETED') await this.growth.onCompleted(b.id); await this.growth.fact('BookingAttended', b, 'EG', d.newPatient === undefined ? {} : { bucket: d.newPatient ? 'new' : 'returning' }); }
    else if (to === 'CANCELLED') await this.growth.fact('BookingCancelled', b, 'EG', { reason: d.via === 'CANCELLED_BY_PATIENT' ? 'patient' : d.via === 'CANCELLED_BY_CLINIC' ? 'clinic' : 'other' });
  }

  private doctorParams(p: Provider | null, b: BookingIntent) {
    return { doctor: p?.nameAr ?? p?.nameEn ?? '', time: b.startsAt.toISOString() };
  }
  private async provider(b: BookingIntent): Promise<Provider | null> {
    return this.prisma.provider.findUnique({ where: { id: b.providerId } });
  }

  async present(b: BookingIntent) {
    const p = await this.provider(b);
    const raw: any = p?.raw ?? {};
    const timeline = (await this.prisma.bookingEvent.findMany({ where: { bookingId: b.id, kind: 'STATE' }, orderBy: { createdAt: 'asc' } })).map((e) => ({ status: e.toStatus, at: e.createdAt }));
    const pay = b.depositStatus !== 'NONE' ? await this.pay.intentForBooking(b.id) : null;
    const disruption = ['PENDING_CLINIC', 'CONFIRMED'].includes(b.status) && b.startsAt > new Date() ? await this.disruptionOf(b.id) : null;
    return {
      id: b.id, status: b.status, providerId: b.providerId, clinicId: b.clinicId, typeId: b.typeId, startsAt: b.startsAt, endsAt: b.endsAt, dependantId: b.dependantId, channel: b.channel,
      holdExpiresAt: b.status === 'HELD' ? b.holdExpiresAt : null, confirmationDueAt: b.confirmationDueAt, cancelledBy: b.cancelledBy, cancellationReason: b.cancellationReason, failureCode: b.failureCode,
      callState: b.callState, depositStatus: b.depositStatus, depositAmountMinor: b.depositAmountMinor, currency: b.currency, depositRefundable: b.depositRefundable,
      deposit: pay ? { paymentId: pay.id, status: pay.status, checkoutUrl: pay.status === 'CREATED' ? pay.checkoutUrl : null, orchestrated: !!pay.product && !!pay.idempotencyKey } : null,
      doctor: p ? { nameEn: p.nameEn, nameAr: p.nameAr, specialty: p.specialty } : null,
      clinic: raw.clinic ? { nameEn: raw.clinic.nameEn, nameAr: raw.clinic.nameAr, addressEn: raw.clinic.addressEn, addressAr: raw.clinic.addressAr, phone: raw.clinic.phone, latitude: raw.clinic.latitude, longitude: raw.clinic.longitude } : null,
      cancellationPolicy: raw.provider?.cancellationPolicy ?? null,
      timeline, createdAt: b.createdAt, disruption,
      serviceLocation: b.serviceLocation, careType: b.careType, visitDistrict: b.visitDistrict, feeMinor: b.feeMinor,
      home: b.serviceLocation === 'HOME' ? await this.presentHome(b, p) : null,
      telehealth: presentTelehealth((b.telehealth as TeleBlock | null) ?? null, b),
    };
  }

  /**
   * Status timeline of a home visit WITHOUT any address/fee/payment data (shared by the patient view and the family share link):
   * Confirmed → On the way → Arrived → Finished (KXMHV06), assignee (KXMHV05), estimate only if the provider shares it.
   */
  async homeProgress(b: BookingIntent, p?: Provider | null) {
    p = p === undefined ? await this.provider(b) : p;
    const evs = await this.prisma.bookingEvent.findMany({ where: { bookingId: b.id, kind: 'STATE' }, orderBy: { createdAt: 'asc' } });
    const at = (to: string) => evs.find((e) => e.toStatus === to)?.createdAt ?? null;
    const done = b.status === 'COMPLETED';
    const arrived = b.homeState === 'ARRIVED' || b.status === 'CHECKED_IN' || done;
    const trackingOn = await this.flags.isEnabled('kiorly.visit_tracking', { market: p?.market ?? 'EG' });
    const aborted = b.homeState === 'ABORTED_UNSAFE';
    const confirmed = ['CONFIRMED', 'CHECKED_IN', 'COMPLETED'].includes(b.status) || evs.some((e) => e.toStatus === 'CONFIRMED');
    const a: any = b.assignee ?? null;
    return {
      subState: b.homeState, trackingEnabled: trackingOn,
      steps: [
        { key: 'CONFIRMED', reached: confirmed, at: at('CONFIRMED') },
        { key: 'ON_THE_WAY', reached: !aborted && (!!b.enRouteAt || arrived), at: b.enRouteAt },
        { key: 'ARRIVED', reached: !aborted && arrived, at: b.arrivedAt ?? at('CHECKED_IN') },
        { key: 'FINISHED', reached: !aborted && done, at: done ? b.terminalAt : null },
      ],
      eta: b.homeState === 'EN_ROUTE' && b.etaMinutes != null && trackingOn ? { minutes: b.etaMinutes, shared: true } : { minutes: null, shared: false },
      assignee: a ? { displayName: a.displayName ?? null, photoUrl: a.photoUrl ?? null, badge: a.badge ?? null, profession: a.profession ?? null } : null,
      assignmentPending: !!p?.assignsClinician && !a && !isTerminal(b.status),
      aborted: aborted,
    };
  }

  /** KXMHV04-06/09/10: fee, agency assignment, status timeline with home sub-states, safety info, masked address. */
  private async presentHome(b: BookingIntent, p: Provider | null) {
    const prog = await this.homeProgress(b, p);
    const addr = await this.addresses.forBooking(b.id);
    return {
      district: b.visitDistrict, subState: prog.subState, steps: prog.steps, trackingEnabled: prog.trackingEnabled, eta: prog.eta, assignee: prog.assignee, assignmentPending: prog.assignmentPending,
      fee: { visitFeeMinor: b.feeMinor, homeSurchargeMinor: b.homeSurchargeMinor, totalMinor: (b.feeMinor ?? 0) + b.homeSurchargeMinor, currency: b.currency, depositRequired: b.depositAmountMinor > 0 },
      aborted: prog.aborted ? { abortedAt: b.abortedAt, noShow: false, depositUnderReview: b.depositStatus === 'HOLD_FOR_REVIEW' } : null,
      address: addr ?? { district: b.visitDistrict, governorate: null, masked: true, maskedAt: null, address: null },
      safety: { reportProblemSlaMinutes: Math.round(cfg().homeComplaintSlaMinutes), emergencyNumber: '123' },
    };
  }

  // ───────────── create intent + hold (KXM-BK-02) ─────────────

  /** Founder decision 19 Dec 2026: a CLINIC_LINK booking (the Clinic's own site) answers to the provider-sites switch (PROVIDER_SITES_ENABLED, fail closed) instead of kiorly.marketplace. Every other or missing channel keeps the marketplace flag. */
  private async assertChannelGate(channel: string | null | undefined, market: string): Promise<void> {
    if (channel === 'CLINIC_LINK') {
      if (!providerSitesOn()) throw forbidden('FEATURE_DISABLED', 'Feature temporarily unavailable', { key: PROVIDER_SITES_VAR, scope: 'GLOBAL' });
      return;
    }
    await this.flags.assertEnabled('kiorly.marketplace', { market });
  }

  async createIntent(sub: string, i: CreateIntentInput, g: BookingGrowthContext = {}, owner: { patientMarket?: string } = {}) {
    const p = await this.prisma.provider.findUnique({ where: { id: i.providerId } });
    if (!p) throw notFound('PROVIDER_NOT_FOUND', 'Provider not found');
    // AH-C3 slice 2 (D-AR PMA): channel-derived market gate. CLINIC_LINK (direct/standalone) is decided by the provider-owned
    // policy with no Marketplace call; Marketplace channels keep MarketService.assertLive and PMA only narrows when configured.
    await this.marketGate.assertBookingChannel({
      market: p.market, product: productForProvider(p), channel: i.channel,
      providerOrgId: p.tenantId ?? undefined, branchId: p.clinicId ?? undefined,
      capability: (i.channel ?? '').toUpperCase() === 'CLINIC_LINK' ? BOOKING_INTERNAL_CAPABILITY : undefined,
    });
    // SAFETY: the launch gate state (PAUSED, KILL ...) belongs to the marketplace. When the marketplace handles are remote this service never decides on its OWN env switch (a provider process that missed
    // PASSPORT_LAUNCH_READINESS_ENABLED would otherwise skip the gate and book into a paused market): the handle is always asked, and an unreachable marketplace refuses (typed 503), never opens.
    if ((passportScaleOn('LAUNCH') || isPortRemote('service-handle-marketplace' as never, process.env)) && (i.channel ?? 'MARKETPLACE') !== 'CLINIC_LINK') {
      const city = p.governorate?.toLowerCase() || undefined;
      await this.launchGate?.assertAllowed({ country: p.market, governorate: city, city, area: normalizeDistrict(p.area) ?? undefined, specialty: p.specialty?.toLowerCase() || undefined, providerType: (p.profession ?? 'PHYSICIAN').toLowerCase() }, 'NEW_MARKETPLACE_BOOKING');
    }
    if ((i.channel ?? 'MARKETPLACE') !== 'CLINIC_LINK') await this.availability?.assertBookingOpen(p.market, { district: normalizeDistrict(p.area) ?? undefined, mode: 'MARKETPLACE_BOOKING', operationClass: 'C4' }); // D01: a Clinic direct booking never asks the Marketplace availability handle // the market and district decision only: a named provider IS the supply, and its own status and category flags keep their specific answers (409 / FEATURE_DISABLED) below
    // Founder decision A (27 Nov 2026): a booking associates a patient with a provider of the SAME market only (the provider belongs to its country for life).
    // F2 (W540): fail closed. The market comes from the owner (signed port input) or the local profile; when neither is known the booking is refused (the guard used to be skipped, and the profile the auth layer creates later defaults to EG).
    const profileMarket = (await this.prisma.patientProfile.findUnique({ where: { sub }, select: { market: true } }))?.market;
    let patientMarket = resolvePatientMarket(owner.patientMarket, profileMarket);
    // W573: a patient with no market from the signed port input and no local profile row (a brand-new patient on a split deployment): ask the identity owner over the signed read. Never when an owner value was supplied (even an unusable one stays unknown).
    if (!patientMarket && (owner.patientMarket === undefined || owner.patientMarket === null) && profileMarket === undefined && patientMarketStrict() && patientMarketOwnerReadOn()) patientMarket = await ownerPatientMarket(this.identityReader(), sub);
    if (!patientMarket && patientMarketStrict()) throw forbidden('CROSS_MARKET_BOOKING', 'The patient market could not be established; a booking cannot be created until it is known', { providerMarket: p.market, reason: PATIENT_MARKET_UNKNOWN });
    if (patientMarket && patientMarket !== p.market) throw forbidden('CROSS_MARKET_BOOKING', 'This provider belongs to another country market; a booking cannot cross markets', { providerMarket: p.market, patientMarket });
    await this.assertChannelGate(i.channel, p.market);
    if (p.tenantId && (await this.flags.evaluate('clinic.kiorly_listing', { market: p.market, orgId: p.tenantId })).reason === 'OFF_ORG') throw forbidden('FEATURE_DISABLED', 'Listing paused', { key: 'clinic.kiorly_listing', scope: 'ORG' });
    if (p.status !== 'LIVE') throw conflict('LISTING_NOT_LIVE', 'Unverified or paused listings are not bookable');
    // KXMDS01: physiotherapy / home nursing are separate launch categories (kiorly.category.*): new bookings need the category effective
    const cat = await this.catalog.careTypeEnabled(p.careType as any, p.market);
    if (!cat.enabled && cat.key) await this.flags.assertEnabled(cat.key, { market: p.market });
    // The fee entry of the visit type decides where the visit happens; HOME needs kiorly.home_visits + an address from the address book (KXMHV02/03).
    const fee = ((p.raw as any)?.provider?.fees ?? []).find((x: any) => x.appointmentTypeId === i.typeId);
    const location = (fee ? this.catalog.feeLocation(p, fee) : i.serviceLocation ?? 'IN_CLINIC') as 'IN_CLINIC' | 'HOME';
    if (i.serviceLocation && i.serviceLocation !== location) throw badRequest('SERVICE_LOCATION_MISMATCH', `This visit type is ${location}`, { serviceLocation: location });
    const home = location === 'HOME';
    let visit: VisitAddress | undefined;
    let addressRow: Awaited<ReturnType<AddressService['resolveForBooking']>>['row'] | undefined;
    if (home) {
      await this.flags.assertEnabled('kiorly.home_visits', { market: p.market });
      if (!this.catalog.isHomeEnabled(p)) throw conflict('HOME_NOT_OFFERED', 'This provider does not offer home visits');
      if (!i.addressId) throw badRequest('ADDRESS_REQUIRED', 'Home visits need an address from your address book (addressId)');
      const r = await this.addresses.resolveForBooking(sub, i.addressId);
      visit = r.visit; addressRow = r.row;
      if (!this.catalog.coversDistrict(p, r.row.district)) throw await this.catalog.outOfCoverage(p, r.row.district);
    }
    if (i.dependantId) await this.patients.assertGuardian(sub, i.dependantId);
    if (this.kiorly.isCircuitOpen(p.clinicId)) throw unavailable('CLINIC_SYSTEM_BUSY', 'Clinic system busy; new holds are paused for this clinic', { retryable: true });
    const start = new Date(i.startsAt);
    if (Number.isNaN(start.getTime()) || start <= new Date()) throw badRequest('INVALID_START', 'startsAt must be a future time');
    const urgency: Urgency = i.urgency === 'URGENT' || i.urgency === 'EMERGENCY' ? i.urgency : 'ROUTINE';
    if (this.reliability) await this.reliability.assertMayBook(sub, urgency); // an ops suspension (conduct, appealable) stops ROUTINE bookings only
    const depositsOn = await this.flags.isEnabled('kiorly.pay_deposits', { market: p.market });
    let dep: { required: boolean; amountMinor: number; policy?: string } = depositsOn ? this.catalog.depositFor(p, i.typeId, { home }) : { required: false, amountMinor: 0 };
    // Reliability deposit rule (kiorly.reliability_deposit_rule): only adds a deposit to a ROUTINE booking through the existing deposit flow; with deposits OFF it is recorded, not asked.
    const advice = !dep.required && this.reliability ? await this.reliability.depositAdvice(sub, urgency) : null;
    if (advice && depositsOn && advice.amountMinor > 0) dep = { required: true, amountMinor: advice.amountMinor, policy: 'RELIABILITY_NO_SHOWS' };
    const id = newId('kx_bk');
    const end = i.endsAt ? new Date(i.endsAt) : new Date(start.getTime() + 30 * 60_000);
    const surcharge = home && fee?.homeSurcharge ? Math.round(Number(fee.homeSurcharge) * 100) : 0; // BR56: a separate invoice line, outside S and C
    let b = await this.prisma.bookingIntent.create({
      data: { id, sub, dependantId: i.dependantId, providerId: p.id, clinicId: p.clinicId, clinicianId: p.clinicianId, tenantId: p.tenantId, typeId: i.typeId, startsAt: start, endsAt: end, status: 'INTENT', channel: i.channel ?? 'MARKETPLACE', currency: p.currency, feeMinor: this.catalog.feeFor(p, i.typeId), depositStatus: dep.required ? 'REQUIRED' : 'NONE', depositAmountMinor: dep.amountMinor, holdExternalRef: `${id}:hold`, patientSnapshot: i.bookingPageSlug || i.lt ? ({ ...(i.bookingPageSlug ? { bookingPageSlug: i.bookingPageSlug } : {}), ...(i.lt ? { growthLt: i.lt.slice(0, 600) } : {}) } as any) : undefined,
        serviceLocation: location, careType: p.careType, visitDistrict: addressRow?.district, homeSurchargeMinor: surcharge, carePlanId: i.carePlanId, urgency: urgency === 'ROUTINE' ? null : urgency },
    });
    if (advice) await this.ev(id, 'RELIABILITY', { depositAdvised: true, asked: dep.policy === 'RELIABILITY_NO_SHOWS', simulated: dep.policy !== 'RELIABILITY_NO_SHOWS' });
    if (home && addressRow) await this.addresses.snapshot(id, sub, addressRow); // KXMHV03: the address lives under the patient + this encrypted snapshot, never on the provider projection
    await this.ev(id, 'INTENT', { providerId: p.id, typeId: i.typeId, serviceLocation: location, ...(home ? { address: addressForLog({ district: addressRow?.district, governorate: addressRow?.governorate }) } : {}), ...((dep as any).policy ? { depositPolicy: (dep as any).policy } : {}) });
    await this.growth.onIntent(b, p.market, { ...g, platform: i.channel === 'WHATSAPP' ? 'whatsapp' : g.platform }); // SlotSelected + BookingInitiated (idempotent facts)
    await this.catalog.track('hold_created', { providerId: p.id, specialtyCode: p.specialty ?? undefined, careType: p.careType, serviceLocation: location, district: addressRow?.district });
    try {
      await this.calendar?.reserve(b, p.market);
    } catch (e) {
      await this.move(b, 'EXPIRED', { failureCode: (e as { code?: string }).code ?? 'CALENDAR_UNAVAILABLE' });
      throw e;
    }
    try {
      const { data } = await this.kiorly.createHold({ clinicId: p.clinicId, clinicianId: p.clinicianId, typeId: i.typeId, startsAt: start.toISOString(), endsAt: end.toISOString(), externalRef: b.holdExternalRef!, market: p.market, ...(visit ? { visitAddress: visit } : {}) });
      await this.ev(id, 'KIORLY_CALL', { call: 'POST /holds', holdId: data.id });
      const exp = data.expiresAt ? new Date(data.expiresAt) : new Date(Date.now() + cfg().holdMinutes * 60_000);
      void this.rememberHoldMinutes(Math.round((exp.getTime() - Date.now()) / 60_000)).catch(() => undefined); // what the patient is promised is what the Clinic actually gave
      b = (await this.move(b, 'HELD', { holdId: data.id, holdExpiresAt: exp }, { holdId: data.id })) ?? b;
      await this.growth.decide(id, { ...g, lt: i.lt }); // GRW-P1-C: the decision is stored before any Clinic booking call, so a confirm retry reuses it
    } catch (e) {
      if (e instanceof KiorlyHttpError && e.status === 409) {
        await this.move(b, 'EXPIRED', { failureCode: 'SLOT_TAKEN' }, { alternatives: e.body?.alternatives });
        throw new ApiError(409, 'SLOT_TAKEN', 'Slot taken', { bookingId: id, alternatives: e.body?.alternatives ?? e.body?.message?.alternatives ?? [] });
      }
      if (e instanceof KiorlyHttpError && e.status === 422 && (e.code === 'OUT_OF_COVERAGE' || e.body?.code === 'OUT_OF_COVERAGE')) {
        await this.move(b, 'EXPIRED', { failureCode: 'OUT_OF_COVERAGE' }, { district: addressRow?.district });
        await this.catalog.track('home_out_of_coverage', { providerId: p.id, careType: p.careType, serviceLocation: 'HOME', district: addressRow?.district });
        throw await this.catalog.outOfCoverage(p, addressRow?.district, e.body?.alternatives);
      }
      if (e instanceof KiorlyTransientError) {
        await this.move(b, 'EXPIRED', { failureCode: 'CLINIC_SYSTEM_BUSY' }, { error: e.kind });
        throw unavailable('CLINIC_SYSTEM_BUSY', 'Clinic system busy, try again shortly', { retryable: true });
      }
      if (e instanceof KiorlyHttpError) { await this.move(b, 'EXPIRED', { failureCode: e.code ?? `KIORLY_${e.status}` }, e.body); throw unprocessable(e.code ?? 'HOLD_REJECTED', 'Clinic rejected the hold'); }
      throw e;
    }
    return this.present(b);
  }

  async release(sub: string, id: string) {
    const b = await this.owned(sub, id);
    if (b.status !== 'HELD') return this.present(b);
    if (b.holdId) await this.kiorly.releaseHold(b.clinicId, b.holdId).catch(() => undefined); // 404 = already expired
    return this.present((await this.move(b, 'EXPIRED', { failureCode: 'RELEASED_BY_PATIENT' })) ?? b);
  }

  // ───────────── idempotent confirm (KXM-BK-03/05/06) ─────────────

  /**
   * One confirm of a booking at a time per process: a duplicate click or a parallel retry waits for the first call and then finds the booking already moved on, instead of
   * racing it into Kiorly (where the second request can lose with SLOT_TAKEN against the first one's own insert and used to expire a booking the Clinic had confirmed).
   * It is an in-memory chain, not a database lock: a lock held on a pooled connection while the same call needs more connections would starve the pool under load.
   * Across instances (gap closure) the claim below is a database compare-and-set on `callState` (HELD and not IN_FLIGHT, or an IN_FLIGHT lease older than CONFIRM_LEASE_MS): only one
   * instance sends the booking to the Clinic; the others wait a bounded time (CONFIRM_WAIT_MS, polling, no connection held) for the first call's result and answer it, or answer 503
   * CONFIRM_IN_PROGRESS (retryable). The post-check in the catch block below stays as the last line of defence.
   */
  private readonly confirming = new Map<string, Promise<unknown>>();
  private async withBookingLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.confirming.get(id) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(fn);
    const tail = run.catch(() => undefined);
    this.confirming.set(id, tail);
    try { return await run; } finally { if (this.confirming.get(id) === tail) this.confirming.delete(id); }
  }

  /** Lease of an IN_FLIGHT claim (an instance that died mid-call): after this the claim may be taken again; the Clinic call is idempotent on the booking id. Public so a test can shorten it. */
  confirmLeaseMs = CONFIRM_LEASE_MS;
  confirmWaitMs = CONFIRM_WAIT_MS;
  private async answerOtherConfirm(id: string) {
    const until = Date.now() + this.confirmWaitMs;
    for (;;) {
      const cur = await this.prisma.bookingIntent.findUniqueOrThrow({ where: { id } });
      if (cur.status !== 'HELD') return this.present(cur); // the first call finished: same answer as a double click
      if (cur.callState !== 'IN_FLIGHT') throw unavailable('CONFIRM_IN_PROGRESS', 'Your booking is being confirmed; try again in a moment', { bookingId: id, retryable: true }); // the first call failed and released the claim: the patient may press Confirm again
      if (Date.now() >= until) throw unavailable('CONFIRM_IN_PROGRESS', 'Your booking is being confirmed; try again in a moment', { bookingId: id, retryable: true });
      await new Promise((r) => setTimeout(r, 150));
    }
  }

  async confirm(sub: string, id: string, c: ConfirmInput, g: BookingGrowthContext = {}) {
    return this.withBookingLock(id, () => this.confirmLocked(sub, id, c, g));
  }

  private async confirmLocked(sub: string, id: string, c: ConfirmInput, g: BookingGrowthContext = {}) {
    let b = await this.owned(sub, id);
    await this.assertChannelGate(b.channel, 'EG');
    if (b.status === 'HELD' && b.channel !== 'CLINIC_LINK') await this.availability?.assertBookingOpen((await this.prisma.provider.findUnique({ where: { id: b.providerId }, select: { market: true } }))?.market ?? 'EG', { mode: 'MARKETPLACE_BOOKING', operationClass: 'C4' }); // D01 // a pause stops a hold from being confirmed; an already confirmed booking just returns
    if (['PENDING_CLINIC', 'CONFIRMED', 'CHECKED_IN', 'COMPLETED'].includes(b.status)) return this.present(b); // double click: same result
    if (b.status !== 'HELD') throw conflict('BOOKING_NOT_CONFIRMABLE', `Booking is ${b.status}`, { status: b.status, failureCode: b.failureCode });
    if (!c.marketplaceConsent) throw badRequest('CONSENT_REQUIRED', 'Marketplace processing consent is required to book');
    if (b.callState === 'NONE' && b.holdExpiresAt && b.holdExpiresAt < new Date()) {
      await this.move(b, 'EXPIRED', { failureCode: 'HOLD_EXPIRED' });
      throw new ApiError(422, 'HOLD_EXPIRED', 'Hold expired', { bookingId: id, alternatives: await this.alternatives(b) });
    }
    await this.patients.setConsent(sub, 'MARKETPLACE_PROCESSING', true, 'booking');
    if (c.remindersConsent !== undefined) await this.patients.setConsent(sub, 'REMINDERS', c.remindersConsent, 'booking');
    // BK-05: if a previous attempt's outcome is unknown, ask Kiorly by reference FIRST (never mint a new key).
    if (b.callState === 'UNCERTAIN') {
      const found = await this.lookup(b);
      if (found === 'ADOPTED') return this.present(await this.prisma.bookingIntent.findUniqueOrThrow({ where: { id } }));
      if (found === 'UNAVAILABLE') throw unavailable('CLINIC_SYSTEM_BUSY', 'Clinic system busy; your booking is pending and will be retried', { bookingId: id, status: 'HELD', retryable: true });
    }
    const identity = await this.patients.bookingIdentity(sub, b.dependantId ?? undefined);
    const claim = await this.prisma.bookingIntent.updateMany({ where: { id, status: 'HELD', OR: [{ callState: { not: 'IN_FLIGHT' } }, { updatedAt: { lt: new Date(Date.now() - this.confirmLeaseMs) } }] }, data: { callState: 'IN_FLIGHT', patientSnapshot: { ...((b.patientSnapshot as Record<string, unknown> | null) ?? {}), forDependant: identity.forDependant } as any } });
    if (claim.count === 0) return this.answerOtherConfirm(id); // another instance holds the claim: wait for its result, never send a second request to the Clinic
    const gx = await this.growth.forConfirm(id, { ...g, lt: (b.patientSnapshot as { growthLt?: string } | null)?.growthLt ?? g.lt }); // {} when growth.attribution is OFF: the request is then byte-identical to before
    const provMarket = (await this.prisma.provider.findUnique({ where: { id: b.providerId }, select: { market: true } }))?.market; // the Clinic refuses a booking whose market is not its organisation's own (409 CROSS_MARKET_BOOKING)
    const body = {
      ...(provMarket ? { market: provMarket } : {}), clinicId: b.clinicId, clinicianId: b.clinicianId, typeId: b.typeId, startsAt: b.startsAt.toISOString(), endsAt: b.endsAt.toISOString(), holdId: b.holdId ?? undefined, holdExternalRef: b.holdExternalRef ?? undefined,
      patient: { phone: identity.phone, firstNameEn: identity.firstNameEn, lastNameEn: identity.lastNameEn, gender: identity.gender, nationalId: identity.nationalId, email: identity.email },
      notes: c.notes, marketplaceConsentGranted: true, remindersConsentGranted: !!c.remindersConsent, attribution: { source: b.channel === 'WHATSAPP' ? 'kiorly_whatsapp' : 'kiorly' },
      ...(gx.acquisition ? { acquisition: gx.acquisition } : {}), ...(gx.lt ? { lt: gx.lt } : {}), // GRW-P1-C: signed acquisition block (contracts 1.10.0) and the verified provider-link token
      ...(b.serviceLocation === 'HOME' ? { serviceLocation: 'HOME' } : {}), // the address itself is carried from the hold (KX-09 §03/§08): not re-sent
      // KXM-BK-11: Kiorly's marketplace API accepts MARKETPLACE|CLINIC_LINK today; KIORLY_WHATSAPP (legacy spelling until PARTNER_WIRE_NAMES=kiorly) is sent only once Kiorly accepts it (KIORLY_ACCEPTS_WHATSAPP_CHANNEL)
      channel: b.channel === 'CLINIC_LINK' ? 'CLINIC_LINK' : b.channel === 'WHATSAPP' && cfg().kiorlyAcceptsWhatsappChannel ? 'KIORLY_WHATSAPP' : 'MARKETPLACE', ...(b.channel === 'CLINIC_LINK' ? { bookingPageSlug: (b.patientSnapshot as any)?.bookingPageSlug } : {}),
    };
    const sd = await this.sponsored?.reserveForConfirm(b).catch(() => null); // GRW-P2-S: null unless a sponsored promotion applies and the Clinic holds its budget
    try {
      const { data } = await this.kiorly.createBooking(b.id, sd ? { ...body, sponsoredDiscount: sd } : body); // Idempotency-Key = Kiorly booking id
      await this.ev(id, 'KIORLY_CALL', { call: 'POST /bookings', status: data.status });
      if (sd) await this.sponsored?.onClinicAnswer(id, data?.sponsoredDiscount).catch(() => undefined);
      await this.adopt(id, data, { evidence: identity.nationalId ? 'PHONE_AND_NATIONAL_ID' : 'PHONE' });
    } catch (e) {
      // A duplicate confirm of the same booking can overtake the first one inside Kiorly (same Idempotency-Key, slot already taken by the first request's own insert) and get a
      // 409 SLOT_TAKEN while the first request has ALREADY adopted the appointment. Expiring the booking then would contradict the Clinic (CONFIRMED there, EXPIRED here):
      // a booking that has moved past HELD is returned as it is, exactly like a double click.
      const cur = await this.prisma.bookingIntent.findUniqueOrThrow({ where: { id } });
      if (['PENDING_CLINIC', 'CONFIRMED', 'CHECKED_IN', 'COMPLETED'].includes(cur.status)) return this.present(cur);
      if (sd) await this.sponsored?.releaseForBooking(id, 'BOOKING_CALL_FAILED').catch(() => undefined);
      await this.handleConfirmError(b, e);
    }
    return this.present(await this.prisma.bookingIntent.findUniqueOrThrow({ where: { id } }));
  }

  private async handleConfirmError(b: BookingIntent, e: unknown): Promise<never> {
    if (e instanceof KiorlyHttpError) {
      await this.prisma.bookingIntent.update({ where: { id: b.id }, data: { callState: 'NONE' } });
      const cur = await this.prisma.bookingIntent.findUniqueOrThrow({ where: { id: b.id } });
      if (e.status === 409 && (e.code === 'SLOT_TAKEN' || e.body?.code === 'SLOT_TAKEN')) {
        await this.move(cur, 'EXPIRED', { failureCode: 'SLOT_TAKEN' }, { alternatives: e.body?.alternatives });
        await this.catalog.track('booking_failed', { code: 'SLOT_TAKEN' });
        throw new ApiError(409, 'SLOT_TAKEN', 'Slot taken', { bookingId: b.id, alternatives: e.body?.alternatives ?? [] });
      }
      if (e.status === 422 && (e.code === 'OUT_OF_COVERAGE' || e.body?.code === 'OUT_OF_COVERAGE')) {
        // zone changed after the hold (KX-09 §08): release the hold and show in-zone alternatives
        if (cur.holdId) await this.kiorly.releaseHold(cur.clinicId, cur.holdId).catch(() => undefined);
        await this.move(cur, 'EXPIRED', { failureCode: 'OUT_OF_COVERAGE' }, { district: cur.visitDistrict });
        await this.catalog.track('home_out_of_coverage', { providerId: cur.providerId, careType: cur.careType, serviceLocation: 'HOME', district: cur.visitDistrict });
        const p = await this.provider(cur);
        throw p ? await this.catalog.outOfCoverage(p, cur.visitDistrict, e.body?.alternatives) : new ApiError(422, 'OUT_OF_COVERAGE', 'Out of coverage');
      }
      if (e.status === 409 && e.code === 'PATIENT_IDENTITY_CONFLICT') {
        await this.patients.recordIdentityConflict(b.sub, b.clinicId, 'PATIENT_IDENTITY_CONFLICT'); // never auto-merge (AC-07)
        await this.move(cur, 'EXPIRED', { failureCode: 'PATIENT_IDENTITY_CONFLICT' });
        throw conflict('PATIENT_IDENTITY_CONFLICT', 'Your details match more than one clinic record; support will review (no automatic merge)');
      }
      await this.move(cur, 'EXPIRED', { failureCode: e.code ?? `KIORLY_${e.status}` }, e.body);
      await this.catalog.track('booking_failed', { code: e.code ?? String(e.status) });
      throw new ApiError(422, e.code ?? 'BOOKING_REJECTED', 'Clinic could not accept the booking', { bookingId: b.id, alternatives: await this.alternatives(cur) });
    }
    // timeout / network / 5xx / circuit: outcome unknown → GET by ref before any retry; never a new key
    await this.prisma.bookingIntent.update({ where: { id: b.id }, data: { callState: 'UNCERTAIN' } });
    await this.ev(b.id, 'KIORLY_CALL', { call: 'POST /bookings', outcome: 'UNKNOWN', error: (e as Error).message });
    const found = await this.lookup(b);
    if (found === 'ADOPTED') return undefined as never;
    throw unavailable('CLINIC_SYSTEM_BUSY', 'Clinic system busy; your booking is pending and will be confirmed shortly', { bookingId: b.id, status: 'HELD', retryable: true });
  }

  /** GET /bookings/:ref. ADOPTED = Kiorly has it; NOT_CREATED = 404; UNAVAILABLE = could not ask. */
  private async lookup(b: BookingIntent): Promise<'ADOPTED' | 'NOT_CREATED' | 'UNAVAILABLE'> {
    try {
      const { data } = await this.kiorly.getBooking(b.id, b.clinicId);
      await this.ev(b.id, 'KIORLY_CALL', { call: 'GET /bookings/:ref', status: data.status });
      await this.adopt(b.id, data, { evidence: 'PHONE' });
      return 'ADOPTED';
    } catch (e) {
      if (e instanceof KiorlyHttpError && e.status === 404) return 'NOT_CREATED'; // stays UNCERTAIN: the original request may still be in flight
      return 'UNAVAILABLE';
    }
  }

  /** Persist Kiorly's answer (appointment id, status) and run side effects once. */
  private async adopt(id: string, data: any, o: { evidence: 'PHONE' | 'NATIONAL_ID' | 'PHONE_AND_NATIONAL_ID' }) {
    const b = await this.prisma.bookingIntent.findUniqueOrThrow({ where: { id } });
    const target = fromKiorlyStatus(data.status) ?? 'CONFIRMED';
    if (data.patientId) await this.patients.linkKiorlyPatient({ sub: b.sub, dependantId: b.dependantId ?? undefined, clinicId: b.clinicId, kiorlyPatientId: data.patientId, evidence: o.evidence });
    const patch = { kiorlyAppointmentId: data.appointmentId ?? b.kiorlyAppointmentId, kiorlyPatientId: data.patientId ?? b.kiorlyPatientId, confirmationDueAt: data.marketplaceConfirmationDueAt ? new Date(data.marketplaceConfirmationDueAt) : null, callState: 'NONE', failureCode: null, ...this.teleFromBookingData(b, data) };
    if (b.status === 'HELD' || b.status === 'INTENT') {
      const moved = await this.move(b, target === 'CONFIRMED' || target === 'PENDING_CLINIC' ? target : 'CONFIRMED', patch);
      if (moved) await this.sideEffects(moved, moved.status === 'CONFIRMED' ? 'APPOINTMENT_CONFIRMED' : 'PENDING', {});
      if (moved) await this.catalog.track('booking_confirmed', { providerId: moved.providerId });
      if (moved && target !== 'CONFIRMED' && target !== 'PENDING_CLINIC') await this.applyStatus(moved, target, 'RECONCILE', {});
    } else {
      await this.prisma.bookingIntent.update({ where: { id }, data: patch });
      await this.applyStatus(b, target, 'RECONCILE', {});
    }
  }

  private async alternatives(b: BookingIntent): Promise<{ startsAt: string; endsAt: string }[]> {
    try {
      const p = await this.provider(b);
      if (!p) return [];
      const from = new Date();
      this.catalog.invalidateSlots(p.clinicianId);
      const home = b.serviceLocation === 'HOME';
      return (await this.catalog.slots(p, b.typeId, from, new Date(from.getTime() + 7 * 86400_000), home ? { serviceLocation: 'HOME', district: b.visitDistrict ?? undefined } : {})).slice(0, 3);
    } catch { return []; }
  }

  // ───────────── cancel / reschedule (KXM-BK-07/08) ─────────────

  async cancel(sub: string, id: string, reason?: string, refundDestination?: 'ORIGINAL' | 'CREDIT') {
    const b = await this.owned(sub, id);
    if (b.status === 'HELD') return this.release(sub, id);
    if (!['PENDING_CLINIC', 'CONFIRMED'].includes(b.status)) throw unprocessable('BOOKING_NOT_CHANGEABLE', `Booking is ${b.status}`);
    // GRW-P2-B2: "keep as credit" is an OPTION the patient picks on the cancel request; absent means the original payment method. When the option is not available (a launch-locked switch is off) a request for it is refused
    // so nobody believes they chose credit and gets a card refund. The choice is parked on the booking timeline and read when the refund is created from the Clinic's cancellation event.
    if (refundDestination === 'CREDIT') {
      if (!this.rewards || !(await this.rewards.refundCreditAvailable())) throw unprocessable('REFUND_CREDIT_NOT_AVAILABLE', 'Keeping a refund as credit is not available');
      await this.ev(id, 'REFUND_CHOICE', { destination: 'CREDIT', source: 'PATIENT_CANCEL' });
    }
    try {
      const { data } = await this.kiorly.cancelBooking(b.id, reason, b.clinicId);
      await this.ev(id, 'KIORLY_CALL', { call: 'POST /cancel', depositRefundable: data?.depositRefundable });
      await this.applyEvent({ type: 'CANCELLED_BY_PATIENT', data: { externalReference: id, cancelledBy: 'PATIENT', cancellationReason: reason, depositRefundable: data?.depositRefundable } });
    } catch (e) {
      if (e instanceof KiorlyHttpError) throw new ApiError(e.status === 404 ? 404 : 422, e.code ?? e.body?.message?.code ?? (e.status === 404 ? 'BOOKING_NOT_FOUND' : 'CANCELLATION_REJECTED'), e.body?.message?.message ?? 'Cancellation rejected', { code: e.code });
      throw unavailable('CLINIC_SYSTEM_BUSY', 'Clinic system busy', { retryable: true });
    }
    return this.present(await this.prisma.bookingIntent.findUniqueOrThrow({ where: { id } }));
  }

  async reschedule(sub: string, id: string, i: { startsAt: string; endsAt?: string }) {
    const b = await this.owned(sub, id);
    if (b.status !== 'CONFIRMED') throw unprocessable('BOOKING_NOT_CHANGEABLE', `Booking is ${b.status}`);
    try {
      const { data } = await this.kiorly.rescheduleBooking(b.id, i, b.clinicId);
      await this.ev(id, 'KIORLY_CALL', { call: 'POST /reschedule' });
      await this.applyEvent({ type: 'RESCHEDULED', data: { externalReference: id, startsAt: data?.startsAt ?? i.startsAt, endsAt: data?.endsAt ?? i.endsAt } });
    } catch (e) {
      if (e instanceof KiorlyHttpError) {
        if (e.status === 409) throw new ApiError(409, 'SLOT_TAKEN', 'Slot taken', { alternatives: e.body?.alternatives ?? [] });
        throw new ApiError(422, e.code ?? e.body?.message?.code ?? 'RESCHEDULE_REJECTED', 'Reschedule rejected');
      }
      throw unavailable('CLINIC_SYSTEM_BUSY', 'Clinic system busy', { retryable: true });
    }
    return this.present(await this.prisma.bookingIntent.findUniqueOrThrow({ where: { id } }));
  }

  async depositCheckout(sub: string, id: string, o: { couponCode?: string; lotId?: string } = {}) {
    const b = await this.owned(sub, id);
    if (b.depositStatus !== 'REQUIRED') throw conflict('NO_DEPOSIT_DUE', 'No deposit is due for this booking');
    if (!['PENDING_CLINIC', 'CONFIRMED'].includes(b.status)) throw conflict('BOOKING_NOT_PAYABLE', `Booking is ${b.status}`);
    await this.flags.assertEnabled('kiorly.pay_deposits', { market: 'EG' });
    const prov = await this.provider(b);
    // GRW-P2-B2: credit first (a coupon on request, credit lots automatically when patient credit is effective), then the card for the rest; with rewards off this is the plain deposit intent
    const r = await this.pay.createDepositIntentWithRewards({ bookingId: b.id, sub, clinicId: b.clinicId, amountMinor: b.depositAmountMinor, currency: b.currency, serviceKind: b.serviceLocation === 'HOME' ? 'HOME_VISIT' : b.telehealth ? 'VIDEO' : 'IN_CLINIC', specialty: prov?.specialty ?? null, dependantId: b.dependantId, couponCode: o.couponCode, lotId: o.lotId });
    const p = r.intent;
    await this.ev(id, 'PAYMENT', { paymentId: p.id, ...(r.rewardMinor ? { rewardMinor: r.rewardMinor } : {}), ...(r.sponsoredMinor ? { sponsoredDiscountMinor: r.sponsoredMinor } : {}), ...(r.corporateMinor ? { corporateBenefitMinor: r.corporateMinor } : {}) });
    // GRW-P2-S: `sponsoredDiscountMinor` and the ordered `lines` (PRICE, SPONSORED_DISCOUNT, PATIENT_CREDIT, CARD) appear only when a credit or a sponsored discount reduced the deposit; otherwise the answer is unchanged
    return { paymentId: p.id, checkoutUrl: p.checkoutUrl, orchestrated: !!p.product && !!p.idempotencyKey, amountMinor: p.amountMinor, currency: p.currency, ...(r.rewardMinor ? { rewardMinor: r.rewardMinor } : {}), ...(r.sponsoredMinor ? { sponsoredDiscountMinor: r.sponsoredMinor } : {}), ...(r.corporateMinor ? { corporateBenefitMinor: r.corporateMinor } : {}), ...(r.rewardMinor || r.sponsoredMinor || r.corporateMinor ? { lines: r.lines } : {}), ...(r.couponProblem ? { couponProblem: r.couponProblem } : {}) };
  }

  async list(sub: string, status?: string) {
    const rows = await this.prisma.bookingIntent.findMany({ where: { sub, ...(status ? { status } : {}), NOT: { status: 'INTENT' } }, orderBy: { startsAt: 'desc' }, take: 100 });
    return Promise.all(rows.map((b) => this.present(b)));
  }
  async get(sub: string, id: string) { return this.present(await this.owned(sub, id)); }
  /** Slice C (CM12): the patient's own wait estimate from the Clinic, which owns the queue. Never throws for a Clinic problem: the patient sees an honest "ask the clinic", not an error page. */
  async queueEstimate(sub: string, id: string) {
    const b = await this.owned(sub, id);
    if (b.status !== 'CONFIRMED' && b.status !== 'CHECKED_IN') return { available: false, reason: 'NOT_ACTIVE' };
    if (Math.abs(b.startsAt.getTime() - Date.now()) > 24 * 3_600_000) return { available: false, reason: 'NOT_TODAY' };
    try {
      const { data } = await this.kiorly.getQueueEstimate(b.id, b.clinicId);
      return data ?? { available: false, reason: 'CLINIC_UNAVAILABLE' };
    } catch { return { available: false, reason: 'CLINIC_UNAVAILABLE' }; }
  }
  /** The patient's Clinic-owned video visits (bookings that carry a telehealth block), newest first. */
  async telehealthVisits(sub: string) {
    const rows = await this.prisma.bookingIntent.findMany({ where: { sub, telehealth: { not: Prisma.DbNull } }, orderBy: { startsAt: 'desc' }, take: 50 });
    return Promise.all(rows.map(async (b) => { const p = await this.provider(b); return { bookingId: b.id, status: b.status, startsAt: b.startsAt, endsAt: b.endsAt, doctor: p ? { nameEn: p.nameEn, nameAr: p.nameAr, specialty: p.specialty } : null, telehealth: presentTelehealth((b.telehealth as TeleBlock | null) ?? null, b)! }; }));
  }

  async ics(sub: string, id: string): Promise<string> {
    const b = await this.owned(sub, id);
    const p = await this.provider(b);
    const f = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Kiorly//Booking//EN', 'BEGIN:VEVENT', `UID:${b.id}@kiorly.com`, `DTSTAMP:${f(new Date())}`, `DTSTART:${f(b.startsAt)}`, `DTEND:${f(b.endsAt)}`, `SUMMARY:Kiorly visit ${p?.nameEn ?? ''}`.trim(), 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  }

  // ───────────── Kiorly events → transitions + side effects (KX-03 §05 table) ─────────────

  async applyEvent(ev: KiorlyEventCtx): Promise<'APPLIED' | 'IGNORED' | 'UNKNOWN_BOOKING'> {
    const ref: string | undefined = ev.data.externalReference ?? ev.data.metadata?.externalReference;
    let b = ref ? await this.prisma.bookingIntent.findUnique({ where: { id: ref } }) : null;
    const apptId = ev.data.appointmentId ?? (ev.type !== 'SLOTS_CHANGED' ? ev.aggregateId : undefined);
    if (!b && apptId) b = await this.prisma.bookingIntent.findFirst({ where: { kiorlyAppointmentId: apptId } });
    if (!b) return 'UNKNOWN_BOOKING';
    const meta = { ...(ev.data.metadata ?? {}), ...ev.data };
    if (ev.type === 'CHECKED_IN' || ev.type === 'COMPLETED') { const t = visitTimesDetail(ev.type, meta); if (t) await this.ev(b.id, VISIT_TIMES_KIND, t).catch(() => undefined); } // fraud signal input only (short visit); never blocks the transition
    if (isHomeEvent(ev.type)) return this.applyHomeEvent(b, ev.type, meta);
    const beforeTele = b; b = await this.applyTelehealthPayload(b, meta); const teleApplied = b !== beforeTele;
    if (ev.type === 'RESCHEDULED' || ev.type === 'APPOINTMENT_RESCHEDULED') {
      if (b.status !== 'CONFIRMED' && b.status !== 'PENDING_CLINIC') return 'IGNORED';
      const startsAt = meta.startsAt ? new Date(meta.startsAt) : b.startsAt;
      const endsAt = meta.endsAt ? new Date(meta.endsAt) : new Date(startsAt.getTime() + (b.endsAt.getTime() - b.startsAt.getTime()));
      const tb = (b.telehealth as TeleBlock | null) ?? null;
      const moved = tb && tb.state !== 'IN_PERSON' && startsAt.getTime() !== b.startsAt.getTime() ? { telehealth: { ...tb, movedFrom: tb.movedFrom ?? b.startsAt.toISOString() } as any } : {};
      const upd = await this.prisma.bookingIntent.update({ where: { id: b.id }, data: { startsAt, endsAt, ...moved, version: { increment: 1 } } });
      await this.syncCalendar(upd);
      await this.ev(b.id, 'WEBHOOK', { type: ev.type, startsAt, endsAt });
      await this.sideEffects(upd, 'RESCHEDULED', {});
      return 'APPLIED';
    }
    const to = nextStatus(b.status as BookingStatus, ev.type);
    if (!to) { await this.ev(b.id, 'WEBHOOK', { type: ev.type, ignored: !teleApplied }); return teleApplied ? 'APPLIED' : 'IGNORED'; }
    await this.applyStatus(b, to, ev.type, meta);
    return 'APPLIED';
  }

  // ───────────── Clinic-owned telehealth (P2P): store the block the Clinic sends; Kiorly mints nothing ─────────────

  /** `data.telehealth` on a booking read (GET /bookings/:ref) or event. Absent key => no change; null => changed to in-person. */
  private teleFromBookingData(b: BookingIntent, data: any): { telehealth?: any } {
    if (!data || typeof data !== 'object' || !('telehealth' in data)) return {};
    const prev = (b.telehealth as TeleBlock | null) ?? null;
    if (data.telehealth === null) return prev ? { telehealth: { ...prev, joinUrl: null, state: 'IN_PERSON' } } : {};
    const nb = parseTelehealth(data.telehealth, prev);
    return nb ? { telehealth: { ...nb, state: prev && prev.state !== 'IN_PERSON' ? prev.state : 'SCHEDULED' } } : {};
  }

  private async applyTelehealthPayload(b: BookingIntent, meta: Record<string, any>): Promise<BookingIntent> {
    let patch = this.teleFromBookingData(b, meta);
    const prev = (b.telehealth as TeleBlock | null) ?? null;
    if (!patch.telehealth && prev && prev.state !== 'IN_PERSON' && typeof meta.serviceLocation === 'string' && !['VIDEO', 'TELEHEALTH'].includes(meta.serviceLocation.toUpperCase())) patch = { telehealth: { ...prev, joinUrl: null, state: 'IN_PERSON' } }; // changed to in-person
    if (!patch.telehealth) return b;
    await this.ev(b.id, 'TELEHEALTH', { state: patch.telehealth.state, sessionId: patch.telehealth.sessionId }); // never the join URL
    return this.prisma.bookingIntent.update({ where: { id: b.id }, data: { telehealth: patch.telehealth } });
  }

  /**
   * Clinic `telehealth.session.*` events (plan section 4). Unknown event types and unknown bookings are acknowledged and ignored; states only move
   * forward (a late `started` after `ended` is dropped). The payload may be flat or nested under `telehealth`.
   */
  async applyTelehealthEvent(ev: { type: string; aggregateId?: string; data: Record<string, any> }): Promise<'APPLIED' | 'IGNORED' | 'UNKNOWN_BOOKING'> {
    const kind = TELE_EVENT_STATE[ev.type.toLowerCase()];
    if (!kind || !isTelehealthEvent(ev.type)) return 'IGNORED';
    const d = ev.data ?? {};
    const sessionId: string | undefined = d.telehealth?.sessionId ?? d.sessionId ?? ev.aggregateId;
    const ref: string | undefined = d.externalReference ?? d.metadata?.externalReference;
    let b = ref ? await this.prisma.bookingIntent.findUnique({ where: { id: ref } }) : null;
    if (!b && d.appointmentId) b = await this.prisma.bookingIntent.findFirst({ where: { kiorlyAppointmentId: d.appointmentId } });
    if (!b && sessionId) b = await this.prisma.bookingIntent.findFirst({ where: { telehealth: { path: ['sessionId'], equals: sessionId } } });
    if (!b) return 'UNKNOWN_BOOKING';
    const prev = (b.telehealth as TeleBlock | null) ?? null;
    const src = d.telehealth && typeof d.telehealth === 'object' ? { ...d, ...d.telehealth } : d;
    let next: TeleBlock | null = null;
    if (kind === 'SCHEDULED' || kind === 'WINDOW' || kind === 'LINK') {
      const pb = parseTelehealth(src, prev);
      if (!pb) return 'IGNORED';
      if (prev && prev.state !== 'SCHEDULED' && prev.state !== 'IN_PERSON' && kind !== 'SCHEDULED') return 'IGNORED'; // closed visit: window/link updates are stale
      const moved = kind === 'WINDOW' && d.startsAt && new Date(d.startsAt).getTime() !== b.startsAt.getTime() ? (prev?.movedFrom ?? b.startsAt.toISOString()) : prev?.movedFrom ?? null;
      next = { ...pb, state: kind === 'SCHEDULED' && (!prev || prev.state === 'IN_PERSON') ? 'SCHEDULED' : prev?.state ?? 'SCHEDULED', movedFrom: moved };
      if (kind === 'LINK') next.joinUrl = safeJoinUrl(src.joinUrl ?? src.patientJoinUrl) ?? prev?.joinUrl ?? null;
    } else {
      if (!prev) return 'IGNORED'; // a state change for a visit we never saw: wait for `created` / the confirmation
      const from = prev.state;
      const ok: Record<TeleState, TeleState[]> = { SCHEDULED: ['LIVE', 'ENDED', 'MISSED', 'CANCELLED', 'IN_PERSON'], LIVE: ['ENDED', 'CANCELLED', 'IN_PERSON'], ENDED: [], MISSED: ['IN_PERSON'], CANCELLED: [], IN_PERSON: [] };
      if (!ok[from].includes(kind)) { await this.ev(b.id, 'TELEHEALTH', { type: ev.type, ignored: true, from }); return 'IGNORED'; }
      next = { ...prev, state: kind, joinUrl: kind === 'LIVE' ? prev.joinUrl : null };
    }
    await this.prisma.bookingIntent.update({ where: { id: b.id }, data: { telehealth: next as any, version: { increment: 1 } } });
    await this.ev(b.id, 'TELEHEALTH', { type: ev.type, state: next.state, sessionId: next.sessionId });
    return 'APPLIED';
  }

  /**
   * Rev 2.3 home events (KX-03 §05): HOME_VISIT_ASSIGNED / _EN_ROUTE move the home sub-state, HOME_VISIT_ABORTED_UNSAFE cancels the booking as
   * UNSAFE (never a no-show, no patient penalty) and parks the deposit for ops review (KXMPAY07). Sub-states only move forward; stale or
   * out-of-order deliveries are ignored (the webhook layer already de-duplicates on eventId).
   */
  private async applyHomeEvent(b: BookingIntent, type: string, meta: Record<string, any>): Promise<'APPLIED' | 'IGNORED'> {
    if (b.serviceLocation !== 'HOME') { await this.ev(b.id, 'WEBHOOK', { type, ignored: true, reason: 'NOT_A_HOME_BOOKING' }); return 'IGNORED'; }
    const state = nextHomeState(b.homeState, b.status, type);
    if (!state) { await this.ev(b.id, 'WEBHOOK', { type, ignored: true, reason: 'STALE_OR_TERMINAL' }); return 'IGNORED'; }
    if (state === 'ABORTED_UNSAFE') {
      await this.applyStatus(b, 'CANCELLED', type, meta);
      return 'APPLIED';
    }
    const p = await this.provider(b);
    if (state === 'EN_ROUTE' && !(await this.flags.isEnabled('kiorly.visit_tracking', { market: p?.market ?? 'EG' }))) {
      await this.ev(b.id, 'HOME', { state, suppressed: 'kiorly.visit_tracking OFF' }); // timeline without on-the-way updates
      return 'IGNORED';
    }
    let upd: BookingIntent;
    if (state === 'ASSIGNED') {
      const a = meta.assignee ?? {};
      // whitelist: the contract forbids phone/email and carries no address; never persist anything else
      const assignee = { displayName: a.displayName ?? null, photoUrl: a.photoUrl ?? null, badge: a.badge ?? null, profession: a.profession ?? null, clinicianId: a.clinicianId ?? null };
      upd = await this.prisma.bookingIntent.update({ where: { id: b.id }, data: { assignee: assignee as any, homeState: 'ASSIGNED', version: { increment: 1 } } });
    } else {
      upd = await this.prisma.bookingIntent.update({ where: { id: b.id }, data: { homeState: 'EN_ROUTE', enRouteAt: meta.enRouteAt ? new Date(meta.enRouteAt) : new Date(), etaMinutes: typeof meta.etaMinutes === 'number' ? Math.max(0, Math.round(meta.etaMinutes)) : null, version: { increment: 1 } } });
    }
    await this.ev(b.id, 'HOME', { state });
    const kind = state === 'ASSIGNED' ? 'HOME_VISIT_ASSIGNED' : 'HOME_VISIT_EN_ROUTE';
    try {
      await this.engagement.notify(b.sub, { kind, bookingId: b.id, params: { ...this.doctorParams(p, upd), assignee: (upd.assignee as any)?.displayName ?? '', minutes: upd.etaMinutes ?? '' }, dedupeKey: `${kind.toLowerCase()}:${b.id}` });
    } catch (e) { this.log.warn(`home notification ${kind} for ${b.id} failed: ${(e as Error).message}`); }
    await this.emitHome(upd, state);
    return 'APPLIED';
  }

  /** Transition + side effects (used by events and reconciliation). */
  private async applyStatus(b: BookingIntent, to: BookingStatus, via: string, meta: Record<string, any>) {
    let cur = await this.prisma.bookingIntent.findUniqueOrThrow({ where: { id: b.id } });
    if (cur.status === to) return;
    const eventType = via === 'RECONCILE' ? ({ CONFIRMED: 'APPOINTMENT_CONFIRMED', CANCELLED: 'CANCELLED_BY_CLINIC', CHECKED_IN: 'CHECKED_IN', COMPLETED: 'COMPLETED', NO_SHOW: 'NO_SHOW', EXPIRED: 'MARKETPLACE_BOOKING_CONFIRM_TIMEOUT' } as Record<string, string>)[to] ?? via : via;
    if (via === 'RECONCILE') { const n = nextStatus(cur.status as BookingStatus, eventType); if (!n) return; to = n; }
    const patch: Record<string, unknown> = {};
    if (to === 'CANCELLED') { patch.cancelledBy = meta.cancelledBy ?? (eventType === 'CANCELLED_BY_PATIENT' ? 'PATIENT' : 'CLINIC'); patch.cancellationReason = meta.cancellationReason ?? null; patch.depositRefundable = typeof meta.depositRefundable === 'boolean' ? meta.depositRefundable : null; }
    if (eventType === 'HOME_VISIT_ABORTED_UNSAFE') { Object.assign(patch, { cancelledBy: 'SAFETY', cancellationReason: 'UNSAFE_ABORT', depositRefundable: null, homeState: 'ABORTED_UNSAFE', abortedAt: meta.abortedAt ? new Date(meta.abortedAt) : new Date() }); }
    const moved = await this.move(cur, to, patch, { via: eventType, ...(typeof meta.isNewPatientAtBooking === 'boolean' ? { newPatient: meta.isNewPatientAtBooking } : {}) });
    if (!moved) return;
    await this.sideEffects(moved, eventType, meta);
  }

  private async sideEffects(b: BookingIntent, type: string, meta: Record<string, any>) {
    const p = await this.provider(b);
    const params = this.doctorParams(p, b);
    const notify = (kind: any, key: string, extra: Record<string, unknown> = {}) => this.engagement.notify(b.sub, { kind, bookingId: b.id, params: { ...params, ...extra }, dedupeKey: `${key}:${b.id}` });
    try {
      switch (type) {
        case 'PENDING': await notify('BOOKING_PENDING_CLINIC', 'pending'); break;
        case 'APPOINTMENT_CONFIRMED':
          await this.pay.captureOnConfirmation(b.id).catch((e) => this.log.warn(`capture on confirmation for ${b.id} not queued: ${(e as Error).message}`)); // G9 (KX_PAY_CAPTURE_ON_CONFIRM, default off)
          try { await notify('BOOKING_CONFIRMED', 'confirmed'); }
          finally { await this.engagement.scheduleBookingReminders({ id: b.id, sub: b.sub, startsAt: b.startsAt }, params); } // V6 B17: a failed notice never drops the reminders; the error is still recorded below
          break;
        case 'RESCHEDULED':
          await this.engagement.cancelBookingMessages(b.id);
          await this.engagement.notify(b.sub, { kind: 'BOOKING_CHANGED', bookingId: b.id, params, dedupeKey: `changed:${b.id}:${b.startsAt.getTime()}` });
          await this.engagement.scheduleBookingReminders({ id: b.id, sub: b.sub, startsAt: b.startsAt }, params);
          break;
        case 'CANCELLED_BY_CLINIC': case 'CANCELLED_BY_PATIENT': {
          await this.engagement.cancelBookingMessages(b.id);
          await this.settleDepositOnCancel(b, type, meta);
          if (type === 'CANCELLED_BY_CLINIC') {
            const alts = (await this.alternatives(b)).map((s) => s.startsAt).join(', ');
            await notify('BOOKING_CANCELLED_BY_CLINIC', 'cancelled', { alternatives: alts }); // apology + 3 alternatives
          } else await notify('BOOKING_CANCELLED', 'cancelled');
          break;
        }
        case 'MARKETPLACE_BOOKING_CONFIRM_TIMEOUT':
          await this.engagement.cancelBookingMessages(b.id);
          await this.settleDepositOnCancel(b, 'CANCELLED_BY_CLINIC', {});
          await notify('BOOKING_EXPIRED', 'expired');
          break;
        case 'CHECKED_IN':
          await this.catalog.track('visit_checked_in', this.analyticsDims(b));
          if (b.serviceLocation === 'HOME') { // home: Kiorly attributes attendance by the arrival geostamp (KX-09 §06); here it is the "Arrived" step
            const upd = await this.prisma.bookingIntent.update({ where: { id: b.id }, data: { homeState: 'ARRIVED', arrivedAt: new Date() } });
            await this.ev(b.id, 'HOME', { state: 'ARRIVED' });
            await this.emitHome(upd, 'ARRIVED');
          }
          break;
        case 'COMPLETED': {
          await this.catalog.track('visit_attended', this.analyticsDims(b));
          if (b.depositStatus === 'PAID') { await this.pay.releaseForBooking(b.id, 'COMPLETED'); await this.prisma.bookingIntent.update({ where: { id: b.id }, data: { depositStatus: 'RELEASED' } }); }
          // KXMHV08: a care plan asks for a review after the FIRST completed visit and at plan end, not after every visit
          const skipInvite = !!b.carePlanId && (await this.prisma.bookingIntent.count({ where: { carePlanId: b.carePlanId, status: 'COMPLETED' } })) > 1;
          if (!skipInvite) await this.reviewInvite.request(this.prisma, b, params); // one writer: the marketplace trust service (DEFECT-13)
          if (b.serviceLocation === 'HOME') await this.emitHome(b, 'FINISHED');
          break;
        }
        case 'HOME_VISIT_ABORTED_UNSAFE': // BR61 / KXMPAY07: not a no-show (no counter, no forfeiture); the deposit waits for an ops decision
          await this.engagement.cancelBookingMessages(b.id);
          await this.holdDepositForReview(b);
          await this.catalog.track('aborted_unsafe', this.analyticsDims(b));
          await notify('HOME_VISIT_ABORTED', 'aborted-unsafe');
          await this.emitHome(b, 'ABORTED_UNSAFE');
          break;
        case 'NO_SHOW':
          await this.catalog.track('no_show', this.analyticsDims(b));
          await this.patients.incrementNoShow(b.sub);
          if (b.depositStatus === 'PAID') { await this.pay.releaseForBooking(b.id, 'FORFEITED'); await this.prisma.bookingIntent.update({ where: { id: b.id }, data: { depositStatus: 'FORFEITED' } }); }
          break;
      }
    } catch (e) {
      this.log.error(`side effect ${type} for ${b.id} failed: ${(e as Error).message}`);
      await this.ev(b.id, 'WEBHOOK', { sideEffectError: (e as Error).message, type });
    }
  }

  /** Analytics dimensions (Rev 2.3): care type, visit location and DISTRICT only; never an address. */
  private analyticsDims(b: BookingIntent) { return { providerId: b.providerId, careType: b.careType, serviceLocation: b.serviceLocation, district: b.visitDistrict }; }

  /** KXMPAY07: park the captured deposit in the review hold; an unpaid deposit intent is simply cancelled. */
  private async holdDepositForReview(b: BookingIntent) {
    if (b.depositStatus === 'NONE') return;
    const p = await this.pay.holdForReview(b.id, 'UNSAFE_ABORT');
    await this.prisma.bookingIntent.update({ where: { id: b.id }, data: { depositStatus: p?.reviewState === 'HELD_FOR_REVIEW' ? 'HOLD_FOR_REVIEW' : 'NONE' } });
    await this.ev(b.id, 'PAYMENT', { holdForReview: !!p });
  }

  /** Ops decided on a held deposit (release to provider / refund to patient). */
  private async onReviewResolved(p: { bookingId?: string; outcome: 'RELEASED' | 'REFUNDED' }) {
    if (!p.bookingId) return;
    const b = await this.prisma.bookingIntent.findUnique({ where: { id: p.bookingId } });
    if (!b) return;
    await this.prisma.bookingIntent.update({ where: { id: b.id }, data: { depositStatus: p.outcome === 'REFUNDED' ? 'REFUNDED' : 'RELEASED' } });
    await this.ev(b.id, 'PAYMENT', { reviewResolved: p.outcome });
    if (p.outcome === 'REFUNDED') await this.engagement.notify(b.sub, { kind: 'DEPOSIT_REFUNDED', bookingId: b.id, dedupeKey: `deposit-refunded-review:${b.id}` }).catch(() => undefined);
  }

  /**
   * Slice C T05: a doctor or clinic that was LIVE stopped being bookable (paused, suspended, delisted, restricted). New supply stops at once (hold/confirm already refuse a non-LIVE listing).
   * Bookings that already exist are NOT cancelled behind the patient's back: the Clinic owns the appointment. Each one gets ONE traceable DISRUPTION event and ONE notice (deduplicated per booking)
   * naming the patient's options (new time or doctor, or cancel with the deposit refunded), and an unconfirmed hold is released. A later patient cancellation of such a booking is refunded: the cause is the provider.
   */
  async resolveSupplyStopped(providerId: string, newStatus: string): Promise<{ affected: number; released: number }> {
    const now = new Date();
    const rows = await this.prisma.bookingIntent.findMany({ where: { providerId, startsAt: { gt: now }, status: { in: ['HELD', 'PENDING_CLINIC', 'CONFIRMED'] } }, take: 2000 });
    const prov = await this.prisma.provider.findUnique({ where: { id: providerId } });
    let affected = 0, released = 0;
    for (const b of rows) {
      if (b.status === 'HELD') {
        if (b.holdId) await this.kiorly.releaseHold(b.clinicId, b.holdId).catch(() => undefined);
        await this.move(b, 'EXPIRED', { failureCode: 'PROVIDER_UNAVAILABLE' });
        released++;
        continue;
      }
      if (await this.disruptionOf(b.id)) continue; // already told
      await this.ev(b.id, 'DISRUPTION', { reason: 'PROVIDER_' + newStatus, options: ['RESCHEDULE', 'CANCEL_WITH_REFUND'], depositStatus: b.depositStatus, at: now.toISOString() });
      await this.engagement.notify(b.sub, { kind: 'PROVIDER_UNAVAILABLE', bookingId: b.id, params: this.doctorParams(prov, b), dedupeKey: `provider-unavailable:${b.id}` }).catch(() => undefined);
      await this.prisma.auditLog.create({ data: { actor: 'system', action: 'booking.provider_disruption', resource: 'BookingIntent', resourceId: b.id, metadata: { providerId, newStatus } } }).catch(() => undefined);
      affected++;
    }
    return { affected, released };
  }
  private async disruptionOf(bookingId: string): Promise<{ reason: string; options: string[]; at: string } | null> {
    const e = await this.prisma.bookingEvent.findFirst({ where: { bookingId, kind: 'DISRUPTION' }, orderBy: { createdAt: 'desc' } });
    return e ? (e.detail as { reason: string; options: string[]; at: string }) : null;
  }

  /** PAY-02: refund automatically when depositRefundable=true; clinic/system cancellations always refund. Absent flag → ask Kiorly, else ops review (NEEDS_HUMAN policy). */
  private async settleDepositOnCancel(b: BookingIntent, type: string, meta: Record<string, any>) {
    if (b.depositStatus === 'NONE') return;
    let refundable: boolean | null | undefined = type === 'CANCELLED_BY_CLINIC' || (await this.disruptionOf(b.id)) ? true : meta.depositRefundable; // a provider-caused disruption (T05) is always refundable
    if (refundable === undefined || refundable === null) {
      try { refundable = (await this.kiorly.getBooking(b.id, b.clinicId)).data?.depositRefundable; } catch { /* fall through */ }
    }
    if (refundable === true) {
      // GRW-P2-B2: only a refund the PATIENT started can carry the credit option; a provider cancellation, an expired hold and every system refund go to the original payment method at once
      const patientChoice = type === 'CANCELLED_BY_PATIENT' && this.rewards ? await this.parkedRefundChoice(b.id) : undefined;
      await this.pay.refundForBooking(b.id, type === 'CANCELLED_BY_CLINIC' ? 'CLINIC_CANCELLED' : 'PATIENT_CANCELLED_REFUNDABLE', type === 'CANCELLED_BY_PATIENT' && this.rewards ? { destination: patientChoice ?? 'ORIGINAL', source: 'PATIENT_CANCEL' } : {});
      await this.prisma.bookingIntent.update({ where: { id: b.id }, data: { depositStatus: b.depositStatus === 'REQUIRED' ? 'NONE' : 'REFUNDED', depositRefundable: true } });
    } else if (refundable === false) {
      await this.pay.releaseForBooking(b.id, 'FORFEITED');
      await this.prisma.bookingIntent.update({ where: { id: b.id }, data: { depositStatus: b.depositStatus === 'PAID' ? 'FORFEITED' : b.depositStatus, depositRefundable: false } });
    } else {
      await this.prisma.auditLog.create({ data: { actor: 'system', action: 'booking.refund_policy_review', resource: 'BookingIntent', resourceId: b.id, metadata: { note: 'NEEDS_HUMAN: depositRefundable absent; cancellation-policy fallback undefined' } } });
    }
  }

  /** The destination the patient picked on the cancel request (CREDIT), read from the booking timeline; anything else is ORIGINAL. A choice older than a day belongs to an earlier cancel attempt and is ignored. */
  private async parkedRefundChoice(bookingId: string): Promise<'CREDIT' | undefined> {
    const e = await this.prisma.bookingEvent.findFirst({ where: { bookingId, kind: 'REFUND_CHOICE', createdAt: { gte: new Date(Date.now() - 86_400_000) } }, orderBy: { createdAt: 'desc' } });
    return (e?.detail as { destination?: string } | null)?.destination === 'CREDIT' ? 'CREDIT' : undefined;
  }

  /** Payment captured: if the booking is already dead, refund automatically (KX-09 §05). */
  private async onDepositCaptured(p: { bookingId?: string }) {
    if (!p.bookingId) return;
    const b = await this.prisma.bookingIntent.findUnique({ where: { id: p.bookingId } });
    if (!b) return;
    if (b.depositStatus === 'HOLD_FOR_REVIEW') return; // already parked for ops review (KXMPAY07)
    if (['CANCELLED', 'EXPIRED', 'INTENT'].includes(b.status)) {
      await this.pay.refundForBooking(b.id, 'CAPTURED_FOR_INACTIVE_BOOKING');
      await this.prisma.bookingIntent.update({ where: { id: b.id }, data: { depositStatus: 'REFUNDED' } });
      await this.prisma.auditLog.create({ data: { actor: 'system', action: 'booking.payment_without_booking', resource: 'BookingIntent', resourceId: b.id } });
    } else {
      await this.prisma.bookingIntent.update({ where: { id: b.id }, data: { depositStatus: b.depositStatus === 'FORFEITED' ? 'FORFEITED' : 'PAID' } });
      await this.ev(b.id, 'PAYMENT', { captured: true });
    }
  }

  // ───────────── jobs ─────────────

  /** Slice C: the hold length the Clinic really applied last time (its own clock), so patient copy reads the server value instead of a hard-coded five. */
  private async rememberHoldMinutes(m: number) {
    if (!Number.isFinite(m) || m < 1 || m > 60) return;
    await this.prisma.kvState.upsert({ where: { key: 'booking.holdMinutes' }, create: { key: 'booking.holdMinutes', value: { minutes: m } }, update: { value: { minutes: m } } });
  }
  async bookingPolicy(): Promise<{ holdMinutes: number; source: 'CLINIC_LAST_HOLD' | 'DEFAULT' }> {
    const row = await this.prisma.kvState.findUnique({ where: { key: 'booking.holdMinutes' } });
    const m = Number((row?.value as { minutes?: number } | null)?.minutes);
    return Number.isFinite(m) && m >= 1 ? { holdMinutes: m, source: 'CLINIC_LAST_HOLD' } : { holdMinutes: cfg().holdMinutes, source: 'DEFAULT' };
  }

  async expireHolds(): Promise<number> {
    const rows = await this.prisma.bookingIntent.findMany({ where: { status: 'HELD', callState: 'NONE', holdExpiresAt: { lt: new Date() } }, take: 200 });
    for (const b of rows) await this.move(b, 'EXPIRED', { failureCode: 'HOLD_EXPIRED' });
    return rows.length;
  }

  /** Nightly: non-terminal intents idle > 24 h (and unresolved uncertain calls) are re-read via GET /bookings/:ref (KX-09 §05). */
  /**
   * Marketplace manual attribution correction, provider half (platform handle command booking.applyAttributionCorrection, business key attr-correct:<decisionId>).
   * The row lock and the update run in THIS service's own transaction; the marketplace serialises corrections of one booking on its side and writes the decision,
   * audit and outbox rows. Replaying the same command writes the same values.
   */
  async applyAttributionCorrection(bookingId: string, origin: string, decisionId: string): Promise<{ updated: boolean }> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "BookingIntent" WHERE "id" = ${bookingId} FOR UPDATE`;
      if (!rows.length) return { updated: false };
      await tx.bookingIntent.update({ where: { id: bookingId }, data: { acquisitionOrigin: origin, attributionDecisionId: decisionId } });
      return { updated: true };
    });
  }

  async reconcileNightly(now = new Date()) {
    const cutoff = new Date(now.getTime() - 24 * 3600_000);
    const rows = await this.prisma.bookingIntent.findMany({
      where: { OR: [{ status: { in: ['HELD', 'PENDING_CLINIC', 'CONFIRMED', 'CHECKED_IN'] }, updatedAt: { lt: cutoff } }, { callState: 'UNCERTAIN', updatedAt: { lt: new Date(now.getTime() - 5 * 60_000) } }] },
      take: 500,
    });
    let corrected = 0, missing = 0, errors = 0;
    const disc: unknown[] = [];
    for (const b of rows) {
      try {
        const { data } = await this.kiorly.getBooking(b.id, b.clinicId);
        const target = fromKiorlyStatus(data.status);
        if (data.appointmentId && !b.kiorlyAppointmentId) await this.prisma.bookingIntent.update({ where: { id: b.id }, data: { kiorlyAppointmentId: data.appointmentId, kiorlyPatientId: data.patientId ?? undefined, callState: 'NONE' } });
        const tp = this.teleFromBookingData(b, data);
        if (tp.telehealth) await this.prisma.bookingIntent.update({ where: { id: b.id }, data: { telehealth: tp.telehealth } });
        if (target && target !== b.status) {
          if (b.status === 'HELD') await this.adopt(b.id, data, { evidence: 'PHONE' });
          else await this.applyStatus(b, target, 'RECONCILE', { cancelledBy: data.cancelledBy, cancellationReason: data.cancellationReason, depositRefundable: data.depositRefundable });
          corrected++;
          disc.push({ bookingId: b.id, ours: b.status, kiorly: data.status });
        } else await this.prisma.bookingIntent.update({ where: { id: b.id }, data: { updatedAt: new Date() } });
      } catch (e) {
        if (e instanceof KiorlyHttpError && e.status === 404) {
          missing++;
          if (b.status === 'HELD') await this.move(b, 'EXPIRED', { failureCode: 'NEVER_CREATED', callState: 'NONE' });
          else disc.push({ bookingId: b.id, ours: b.status, kiorly: 'NOT_FOUND' });
        } else errors++;
      }
    }
    // dead bookings that still hold a captured deposit → refund
    const stuck = await this.prisma.bookingIntent.findMany({ where: { status: { in: ['CANCELLED', 'EXPIRED'] }, depositStatus: 'PAID' }, take: 200 });
    for (const b of stuck) { await this.pay.refundForBooking(b.id, 'DEAD_BOOKING_DEPOSIT'); await this.prisma.bookingIntent.update({ where: { id: b.id }, data: { depositStatus: 'REFUNDED' } }); }
    const run = await this.prisma.reconciliationRun.create({ data: { kind: 'BOOKING_NIGHTLY', status: disc.length || errors ? 'DISCREPANCIES' : 'OK', discrepancies: disc as any, stats: { checked: rows.length, corrected, missing, errors, refundedDead: stuck.length } } });
    return { checked: rows.length, corrected, missing, errors, runId: run.id };
  }

  // ───────────── cross-module reads ─────────────

  async completedForReview(sub: string, id: string) {
    const b = await this.owned(sub, id);
    return { id: b.id, status: b.status, providerId: b.providerId, clinicId: b.clinicId, clinicianId: b.clinicianId, kiorlyAppointmentId: b.kiorlyAppointmentId, completedAt: b.terminalAt };
  }
  async byId(id: string) { return this.prisma.bookingIntent.findUnique({ where: { id } }); }
  async byAppointmentId(appointmentId: string) { return this.prisma.bookingIntent.findFirst({ where: { kiorlyAppointmentId: appointmentId } }); }
  async ownedBooking(sub: string, id: string) { return this.owned(sub, id); }
  async providerOf(b: BookingIntent) { return this.provider(b); }

  /**
   * KXMHV08 (P3): a visit of a care plan confirmed by Kiorly (CARE_PLAN_CONFIRMED) becomes an ordinary CONFIRMED booking carrying the plan id,
   * so every later Kiorly event (HOME_VISIT_*, CHECKED_IN, COMPLETED ...) reaches it through the normal pipeline. Idempotent per appointment.
   */
  async createConfirmedVisit(i: { sub: string; planId: string; providerId: string; typeId: string; appointmentId: string; startsAt: Date; endsAt: Date; district: string | null; addressId?: string | null }): Promise<BookingIntent> {
    const dup = await this.prisma.bookingIntent.findFirst({ where: { kiorlyAppointmentId: i.appointmentId } });
    if (dup) return dup;
    const p = await this.prisma.provider.findUniqueOrThrow({ where: { id: i.providerId } });
    const fee = ((p.raw as any)?.provider?.fees ?? []).find((x: any) => x.appointmentTypeId === i.typeId);
    const id = newId('kx_bk');
    const b = await this.prisma.bookingIntent.create({ data: { id, sub: i.sub, providerId: p.id, clinicId: p.clinicId, clinicianId: p.clinicianId, tenantId: p.tenantId, typeId: i.typeId, startsAt: i.startsAt, endsAt: i.endsAt, status: 'CONFIRMED', channel: 'MARKETPLACE', currency: p.currency, feeMinor: this.catalog.feeFor(p, i.typeId), depositStatus: 'NONE', kiorlyAppointmentId: i.appointmentId, serviceLocation: 'HOME', careType: p.careType, visitDistrict: i.district, homeSurchargeMinor: fee?.homeSurcharge ? Math.round(Number(fee.homeSurcharge) * 100) : 0, carePlanId: i.planId } });
    await this.ev(id, 'STATE', { carePlan: i.planId }, 'INTENT', 'CONFIRMED');
    if (i.addressId) { const a = await this.addresses.rowFor(i.sub, i.addressId); if (a) await this.addresses.snapshot(id, i.sub, a); }
    await this.engagement.scheduleBookingReminders({ id: b.id, sub: b.sub, startsAt: b.startsAt }, this.doctorParams(p, b)).catch(() => undefined);
    await this.syncCalendar(b);
    return b;
  }

  /**
   * G-P0-03: the Clinic booked a Clinic-originated waitlist offer the patient accepted (the Clinic held the slot for the offer, so there was no Kiorly hold).
   * The appointment becomes an ordinary CONFIRMED in-clinic booking so every later Clinic event (APPOINTMENT_CONFIRMED, CHECKED_IN, COMPLETED, cancellations)
   * reaches it through the normal pipeline. Idempotent per appointment. No deposit: the Clinic took the booking on its own terms (an unset price is never invented).
   */
  async createConfirmedFromWaitlist(i: { sub: string; dependantId?: string | null; providerId: string; typeId: string; appointmentId: string; startsAt: Date; endsAt: Date; offerId: string }): Promise<BookingIntent> {
    const dup = await this.prisma.bookingIntent.findFirst({ where: { kiorlyAppointmentId: i.appointmentId } });
    if (dup) return dup;
    const p = await this.prisma.provider.findUniqueOrThrow({ where: { id: i.providerId } });
    const id = newId('kx_bk');
    const b = await this.prisma.bookingIntent.create({ data: { id, sub: i.sub, dependantId: i.dependantId ?? undefined, providerId: p.id, clinicId: p.clinicId, clinicianId: p.clinicianId, tenantId: p.tenantId, typeId: i.typeId, startsAt: i.startsAt, endsAt: i.endsAt, status: 'CONFIRMED', channel: 'MARKETPLACE', currency: p.currency, feeMinor: this.catalog.feeFor(p, i.typeId), depositStatus: 'NONE', kiorlyAppointmentId: i.appointmentId, serviceLocation: 'IN_CLINIC', careType: p.careType } });
    await this.ev(id, 'STATE', { waitlistOffer: i.offerId, via: 'CLINIC_WAITLIST_OFFER' }, 'INTENT', 'CONFIRMED');
    await this.engagement.scheduleBookingReminders({ id: b.id, sub: b.sub, startsAt: b.startsAt }, this.doctorParams(p, b)).catch(() => undefined);
    await this.syncCalendar(b);
    return b;
  }

  /** KXMOP12: unsafe-aborted home visits (district only) with the state of their deposit. */
  async opsUnsafeAborts(limit = 100) {
    const rows = await this.prisma.bookingIntent.findMany({ where: { homeState: 'ABORTED_UNSAFE' }, orderBy: { abortedAt: 'desc' }, take: limit });
    const pays = await this.prisma.paymentIntent.findMany({ where: { bookingId: { in: rows.map((r) => r.id) } } });
    return rows.map((b) => { const pay = pays.find((p) => p.bookingId === b.id); return { bookingId: b.id, providerId: b.providerId, clinicId: b.clinicId, district: b.visitDistrict, abortedAt: b.abortedAt, noShow: false, depositStatus: b.depositStatus, paymentId: pay?.id ?? null, reviewState: pay?.reviewState ?? null, amountMinor: pay ? pay.amountMinor - pay.refundedMinor : 0 }; });
  }

  // ───────────── ops (KXM-OP-02/06) ─────────────

  /**
   * Ops booking list. Market scope is mandatory (Control Center resource ABAC):
   * BookingIntent has no market column — ownership is resolved via Provider.market (server-side).
   * Empty `markets` ⇒ no rows (fail closed).
   */
  async opsList(q: { status?: string; clinicId?: string; sub?: string; take?: number; markets?: string[]; providerScopeWhere?: Prisma.ProviderWhereInput }) {
    const markets = q.markets ?? [];
    if (!markets.length) return [];
    const providers = await this.prisma.provider.findMany({
      where: { market: { in: markets }, ...(q.providerScopeWhere ? { AND: [q.providerScopeWhere] } : {}) },
      select: { id: true },
      take: 50_000,
    });
    const providerIds = providers.map((p) => p.id);
    if (!providerIds.length) return [];
    return this.prisma.bookingIntent.findMany({
      where: {
        providerId: { in: providerIds },
        ...(q.status ? { status: q.status } : {}),
        ...(q.clinicId ? { clinicId: q.clinicId } : {}),
        ...(q.sub ? { sub: q.sub } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: Math.min(q.take ?? 50, 200),
      select: { id: true, status: true, clinicId: true, providerId: true, startsAt: true, depositStatus: true, callState: true, failureCode: true, createdAt: true, updatedAt: true },
    });
  }
  async opsTimeline(id: string, markets?: string[], providerScopeWhere?: Prisma.ProviderWhereInput) {
    const b = await this.prisma.bookingIntent.findUnique({ where: { id } });
    if (!b) throw notFound('BOOKING_NOT_FOUND', 'Booking not found');
    // Resource ABAC: resolve country (and tenant, via the caller's assignment tuples) from the provider row, not client headers.
    if (markets) {
      if (!markets.length) throw notFound('BOOKING_NOT_FOUND', 'Booking not found');
      const prov = await this.prisma.provider.findFirst({
        where: { id: b.providerId, ...(providerScopeWhere ? { AND: [providerScopeWhere] } : {}) },
        select: { market: true },
      });
      if (!prov || !markets.includes(prov.market.toUpperCase())) throw notFound('BOOKING_NOT_FOUND', 'Booking not found');
    }
    const [events, payments, messages, webhooks, outbox] = await Promise.all([
      this.prisma.bookingEvent.findMany({ where: { bookingId: id }, orderBy: { createdAt: 'asc' } }),
      this.prisma.paymentIntent.findMany({ where: { bookingId: id }, include: { refunds: true } }),
      this.prisma.message.findMany({ where: { bookingId: id }, orderBy: { createdAt: 'asc' } }),
      b.kiorlyAppointmentId ? this.prisma.webhookReceipt.findMany({ where: { aggregateId: b.kiorlyAppointmentId }, orderBy: { receivedAt: 'asc' } }) : Promise.resolve([]),
      this.prisma.outboxEvent.findMany({ where: { aggregateId: { in: [id, ...(await this.prisma.paymentIntent.findMany({ where: { bookingId: id }, select: { id: true } })).map((p) => p.id)] } }, orderBy: { createdAt: 'asc' } }),
    ]);
    return { booking: { ...b, patientSnapshot: undefined }, events, payments, messages: messages.map((m) => ({ id: m.id, channel: m.channel, status: m.status, templateId: m.templateId, scheduledFor: m.scheduledFor })), webhooks: webhooks.map((w) => ({ eventId: w.eventId, type: w.type, status: w.status, at: w.receivedAt })), outbox: outbox.map((o) => ({ id: o.id, type: o.type, status: o.status, attempts: o.attempts })) };
  }
  /** Liquidity aggregate — always market-scoped when `markets` is provided (empty ⇒ zeros). */
  async liquidity(days = 30, markets?: string[]) {
    const since = new Date(Date.now() - days * 86400_000);
    const marketFilter = markets ? { market: { in: markets.length ? markets : ['__none__'] } } : {};
    const scopedProviders = markets
      ? await this.prisma.provider.findMany({ where: marketFilter, select: { id: true }, take: 50_000 })
      : null;
    const providerIds = scopedProviders?.map((p) => p.id) ?? null;
    const bookingMarketWhere = providerIds
      ? { providerId: { in: providerIds.length ? providerIds : ['__none__'] } }
      : {};
    const emptyMarkets = !!markets && markets.length === 0;
    const [listed, live, byStatus, aggregate] = await Promise.all([
      this.prisma.provider.count({ where: marketFilter }),
      this.prisma.provider.count({ where: { status: 'LIVE', ...marketFilter } }),
      this.prisma.bookingIntent.groupBy({ by: ['status'], _count: true, where: { createdAt: { gte: since }, ...bookingMarketWhere } }),
      !emptyMarkets && this.analyticsAggregate
        ? this.analyticsAggregate.aggregate({ since: since.toISOString(), ...(markets ? { markets } : {}), names: [...ANALYTICS_AGGREGATE_DEFAULT_NAMES] }).catch(() => null)
        : Promise.resolve(null),
    ]);
    const analyticsDegraded = aggregate === null && !emptyMarkets;
    const answer: AnalyticsAggregateAnswer = aggregate ?? { totals: [], groups: [], asOf: new Date().toISOString() };
    const searches = analyticsTotal(answer, 'results_viewed');
    const booked = analyticsTotal(answer, 'booking_confirmed');
    const attended = analyticsTotal(answer, 'visit_attended');
    const noShow = analyticsTotal(answer, 'no_show');
    const byCareType = answer.groups.map((e) => ({ name: e.name, careType: e.careType, serviceLocation: e.serviceLocation, count: e.count }));
    const homeEnabledByDistrict = await this.catalog.homeDistricts();
    const alerts = await this.prisma.safetyAlert.groupBy({ by: ['kind'], _count: true, where: { raisedAt: { gte: since } } });
    const safetyAlerts = {
      total: alerts.reduce((s, a) => s + a._count, 0),
      byKind: Object.fromEntries(alerts.map((a) => [a.kind, a._count])),
      unsafeAborts: await this.prisma.bookingIntent.count({ where: { homeState: 'ABORTED_UNSAFE', abortedAt: { gte: since }, ...bookingMarketWhere } }),
    };
    return { byCareType, analyticsDegraded, homeEnabledByDistrict, safetyAlerts, windowDays: days, listedDoctors: listed, liveDoctors: live, bookingsByStatus: byStatus.map((s) => ({ status: s.status, count: s._count })), searchToBook: searches ? booked / searches : null, searches, confirmedBookings: booked, attended, noShow, noShowRate: attended + noShow ? noShow / (attended + noShow) : null, slotsPerDay: 'TODO: needs Kiorly slot count API (not in marketplace contract)' };
  }
}
