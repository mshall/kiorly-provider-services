import { Inject, Injectable, Optional } from '@nestjs/common';
import { PRODUCT_GROWTH, type ProductGrowthPort } from '@kiorly/platform/common/ports/growth.port';
import { CarePlanBooking } from '@kiorly/prisma-client';
import { encryptField } from '@kiorly/platform/common/crypto';
import { badRequest, conflict, forbidden, notFound, unavailable } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { AddressService } from '@kiorly/platform/address/address-public';
import { BookingService } from '../booking/booking-public';
import { ReviewInviteService } from '../booking/review-invite.service';
import { CatalogService } from '../catalog/catalog-public';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { EngagementService } from '@kiorly/platform/engagement/engagement-public';
import { KiorlyClient, KiorlyHttpError, KiorlyTransientError } from '@kiorly/platform/kiorly-link/kiorly-public';
import { PatientService } from '@kiorly/platform/patient/patient-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';

/**
 * KXMHV08 (P3, DRAFT): a care plan booked from Kiorly = ONE booking with a schedule; each visit is a normal booking with its own status.
 * Behind nurse.care_plans (launch-locked, gate GKN1) AND kiorly.home_visits: OFF/awaiting-gate => 403 FEATURE_DISABLED.
 * Kiorly contract: POST /marketplace/v1/care-plan-requests (idempotent on requestRef = plan id), events CARE_PLAN_CONFIRMED / _ENDED.
 */
@Injectable()
export class CarePlanService {
  constructor(private readonly prisma: PrismaService, private readonly kiorly: KiorlyClient, private readonly flags: FlagsService, private readonly catalog: CatalogService, private readonly addresses: AddressService, private readonly patients: PatientService, private readonly booking: BookingService, private readonly engagement: EngagementService, private readonly reviewInvite: ReviewInviteService, @Optional() @Inject(PRODUCT_GROWTH) private readonly growth?: ProductGrowthPort) {} // GRW-P4-B2/P4-A: product decision (optional: absent = exactly as before)

  /** Visit plans: where the visits happen and the service (fee entry) for that location; IN_CLINIC is for physiotherapy at the clinic. */
  private async target(p: Awaited<ReturnType<CatalogService['getRow']>>, location: 'HOME' | 'IN_CLINIC', typeId?: string) {
    if (p.status !== 'LIVE') throw conflict('LISTING_NOT_LIVE', 'Unverified or paused listings are not bookable');
    if (location === 'HOME') {
      await this.flags.assertEnabled('kiorly.home_visits', { market: 'EG' });
      if (!this.catalog.isHomeEnabled(p)) throw conflict('HOME_NOT_OFFERED', 'This provider does not offer home visits');
    } else if (!p.serviceLocations.includes('IN_CLINIC') && p.serviceLocations.length) throw conflict('CLINIC_NOT_OFFERED', 'This provider does not see patients at a clinic');
    // nursing plans are a Kiorly launch gate; physiotherapy plans are gated by the clinic (clinic.session_plans answers 403 FEATURE_DISABLED there)
    if (p.careType !== 'PHYSIOTHERAPY') await this.flags.assertEnabled('nurse.care_plans', { market: 'EG' });
    const resolved = typeId ?? this.catalog.typeFor(p, location).typeId;
    if (!resolved) throw conflict('SERVICE_NOT_OFFERED', 'This provider has no service for that kind of visit');
    return resolved;
  }

  private kiorlyFault(e: unknown, p: { id: string }, district?: string | null): never {
    if (e instanceof KiorlyHttpError && e.body?.code === 'FEATURE_DISABLED') throw forbidden('FEATURE_DISABLED', 'Plans are not available from this provider yet', { key: e.body?.key ?? null });
    if (e instanceof KiorlyHttpError && typeof e.body?.code === 'string' && /^PLAN_/.test(e.body.code)) throw badRequest(e.body.code, e.body.message ?? 'Invalid plan', e.body?.taken ? { taken: e.body.taken } : undefined);
    if (e instanceof KiorlyTransientError) throw unavailable('CLINIC_SYSTEM_BUSY', 'Clinic system busy, try again shortly', { retryable: true });
    if (e instanceof KiorlyHttpError) throw badRequest(e.code ?? 'CARE_PLAN_REJECTED', 'The provider cannot accept this care plan request');
    void p; void district;
    throw e;
  }

  /** Visit plans: the provider's free times for the plan (every day of the window) and a suggested selection, straight from the clinic's calendar. */
  async availability(sub: string, i: { providerId: string; location?: 'HOME' | 'IN_CLINIC'; plan: Record<string, unknown> }) {
    void sub;
    const p = await this.catalog.getRow(i.providerId);
    const location = i.location ?? 'HOME';
    const typeId = await this.target(p, location);
    try {
      const { data } = await this.kiorly.carePlanAvailability({ clinicId: p.clinicId, clinicianId: p.clinicianId, typeId, plan: i.plan });
      return { ...data, typeId };
    } catch (e) { return this.kiorlyFault(e, p); }
  }

  async request(sub: string, i: { providerId: string; typeId?: string; addressId?: string; preferredStartDate?: string; notes?: string; location?: 'HOME' | 'IN_CLINIC'; plan?: Record<string, unknown>; selectedStarts?: string[] }, via: { continuityId?: string | null } = {}) {
    const p = await this.catalog.getRow(i.providerId);
    const location = i.location ?? 'HOME';
    if (!i.plan) { // classic nurse care-plan request (unchanged)
      await this.flags.assertEnabled('kiorly.home_visits', { market: 'EG' });
      await this.flags.assertEnabled('nurse.care_plans', { market: 'EG' });
      if (p.status !== 'LIVE') throw conflict('LISTING_NOT_LIVE', 'Unverified or paused listings are not bookable');
      if (!this.catalog.isHomeEnabled(p)) throw conflict('HOME_NOT_OFFERED', 'This provider does not offer home visits');
    }
    const typeId = i.plan ? await this.target(p, location, i.typeId) : i.typeId;
    const home = location === 'HOME';
    if (home && !i.addressId) throw badRequest('ADDRESS_REQUIRED', 'Choose the visit address');
    const resolved = home ? await this.addresses.resolveForBooking(sub, i.addressId!) : null;
    if (resolved && !this.catalog.coversDistrict(p, resolved.row.district)) throw await this.catalog.outOfCoverage(p, resolved.row.district);
    const identity = await this.patients.bookingIdentity(sub);
    const id = newId('kx_cp');
    const kind = typeof i.plan?.kind === 'string' ? i.plan.kind : null;
    const plan = await this.prisma.carePlanBooking.create({ data: { id, sub, providerId: p.id, clinicId: p.clinicId, typeId, visitDistrict: resolved?.row.district ?? null, visitAddressId: resolved?.row.id ?? null, preferredStartDate: i.preferredStartDate ? new Date(i.preferredStartDate) : typeof i.plan?.startDate === 'string' ? new Date(i.plan.startDate) : null, notesEnc: i.notes ? encryptField(i.notes) : null, ...(i.plan ? { planKind: kind, planJson: i.plan as object, serviceLocation: location } : {}) } });
    // GRW-P4-B2 / GRW-P4-A: one decision after the care-plan booking exists, never blocking it (the port swallows and counts failures). The Nurse partner call carries the optional `acquisition` block (contracts 1.13.0 `CarePlanRequest.acquisition`; a CROSS_PRODUCT origin travels as MARKETPLACE).
    const nursing = p.careType !== 'PHYSIOTHERAPY';
    if (nursing) await this.growth?.decide({ product: 'NURSE', factKind: 'CARE_PLAN_BOOKING', factId: id, sub, orgRef: p.tenantId ?? null, createdAt: plan.createdAt, continuity: { entryId: via.continuityId ?? null } });
    const acquisition = nursing ? await this.growth?.acquisitionBlock({ product: 'NURSE', factKind: 'CARE_PLAN_BOOKING', factId: id, sub, orgRef: p.tenantId ?? null, createdAt: plan.createdAt }) : null; // same value on every retry; null when growth is OFF (the call is exactly as before)
    try {
      await this.kiorly.createCarePlanRequest({ requestRef: id, clinicId: p.clinicId, clinicianId: p.clinicianId, typeId, preferredStartDate: i.preferredStartDate, notes: i.notes, ...(resolved ? { visitAddress: resolved.visit } : {}), patient: { phone: identity.phone, firstNameEn: identity.firstNameEn, lastNameEn: identity.lastNameEn }, ...(acquisition ? { acquisition } : {}), ...(i.plan ? { plan: i.plan, selectedStarts: i.selectedStarts ?? [] } : {}) });
    } catch (e) {
      await this.prisma.carePlanBooking.update({ where: { id }, data: { status: 'REJECTED', endedReason: e instanceof KiorlyHttpError ? e.code ?? `KIORLY_${e.status}` : 'CLINIC_SYSTEM_BUSY' } });
      if (e instanceof KiorlyHttpError && e.body?.code === 'OUT_OF_COVERAGE' && resolved) throw await this.catalog.outOfCoverage(p, resolved.row.district);
      this.kiorlyFault(e, p);
    }
    return this.view(plan);
  }

  async view(plan: CarePlanBooking) {
    const visits = await this.prisma.bookingIntent.findMany({ where: { carePlanId: plan.id }, orderBy: { startsAt: 'asc' } });
    return {
      id: plan.id, providerId: plan.providerId, status: plan.status, district: plan.visitDistrict, planKind: plan.planKind ?? null, plan: (plan.planJson as Record<string, unknown> | null) ?? null, location: plan.serviceLocation ?? null, confirmedAt: plan.confirmedAt, endedAt: plan.endedAt, endedReason: plan.endedReason, createdAt: plan.createdAt,
      visits: visits.map((v) => ({ bookingId: v.id, startsAt: v.startsAt, endsAt: v.endsAt, status: v.status, homeState: v.homeState })),
      completedVisits: visits.filter((v) => v.status === 'COMPLETED').length,
    };
  }
  async list(sub: string) { return Promise.all((await this.prisma.carePlanBooking.findMany({ where: { sub }, orderBy: { createdAt: 'desc' }, take: 50 })).map((p) => this.view(p))); }
  async get(sub: string, id: string) {
    const p = await this.prisma.carePlanBooking.findFirst({ where: { id, sub } });
    if (!p) throw notFound('CARE_PLAN_NOT_FOUND', 'Care plan not found');
    return this.view(p);
  }

  async onConfirmed(data: Record<string, any>): Promise<'APPLIED' | 'IGNORED'> {
    const plan = data.requestRef ? await this.prisma.carePlanBooking.findUnique({ where: { id: String(data.requestRef) } }) : null;
    if (!plan || plan.status === 'ENDED') return 'IGNORED';
    await this.prisma.carePlanBooking.update({ where: { id: plan.id }, data: { status: 'CONFIRMED', kiorlyCarePlanId: data.carePlanId, confirmedAt: new Date() } });
    for (const v of data.visits ?? []) {
      const startsAt = new Date(v.startsAt);
      await this.booking.createConfirmedVisit({ sub: plan.sub, planId: plan.id, providerId: plan.providerId, typeId: plan.typeId ?? '', appointmentId: v.appointmentId, startsAt, endsAt: v.endsAt ? new Date(v.endsAt) : new Date(startsAt.getTime() + 45 * 60_000), district: plan.visitDistrict, addressId: plan.visitAddressId });
    }
    const p = await this.catalog.getRow(plan.providerId);
    await this.engagement.notify(plan.sub, { kind: 'CARE_PLAN_CONFIRMED', params: { doctor: p.nameAr ?? p.nameEn ?? '', count: (data.visits ?? []).length }, dedupeKey: `care-plan-confirmed:${plan.id}` }).catch(() => undefined);
    return 'APPLIED';
  }

  async onEnded(data: Record<string, any>): Promise<'APPLIED' | 'IGNORED'> {
    const plan = (data.requestRef ? await this.prisma.carePlanBooking.findUnique({ where: { id: String(data.requestRef) } }) : null) ?? (data.carePlanId ? await this.prisma.carePlanBooking.findFirst({ where: { kiorlyCarePlanId: String(data.carePlanId) } }) : null);
    if (!plan || plan.status === 'ENDED') return 'IGNORED';
    await this.prisma.carePlanBooking.update({ where: { id: plan.id }, data: { status: 'ENDED', endedAt: new Date(), endedReason: data.reason } });
    for (const appt of data.cancelledAppointmentIds ?? []) await this.booking.applyEvent({ type: 'CANCELLED_BY_CLINIC', data: { appointmentId: appt, cancelledBy: 'CLINIC', depositRefundable: true } });
    // KXMHV08: review at plan end (the first completed visit already got its invitation)
    const last = await this.prisma.bookingIntent.findFirst({ where: { carePlanId: plan.id, status: 'COMPLETED' }, orderBy: { startsAt: 'desc' } });
    if (last) {
      const doc = await this.prisma.provider.findUnique({ where: { id: last.providerId }, select: { nameAr: true, nameEn: true } });
      await this.reviewInvite.request(this.prisma, last, { doctor: doc?.nameAr ?? doc?.nameEn ?? '', time: last.startsAt.toISOString() }).catch(() => undefined);
    }
    return 'APPLIED';
  }
}
