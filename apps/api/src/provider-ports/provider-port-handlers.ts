import { Inject, Injectable, OnModuleInit, Optional } from '@nestjs/common';
import { BookingService, type CreateIntentInput } from '../booking/booking-public';
import { CatalogService } from '../catalog/catalog-public';
import { badRequest } from '@kiorly/platform/common/errors';
import { SVC, type ServiceHandles } from '@kiorly/platform/common/ports/service-handles';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { PortError, PortRegistry } from '@kiorly/platform/service-ports/service-ports-public';

const requiredString = (v: unknown, field: string): string => {
  if (typeof v !== 'string' || !v.trim()) throw badRequest('INVALID_INPUT', `${field} is required`);
  return v.trim();
};

/**
 * Handlers of the PROVIDER-owned ports, wired to the existing services in process. Reads: provider directory, booking status by reference and the
 * price/deposit quote (CatalogService + FlagsService: the same fee, location and deposit inputs createIntent uses, with no Clinic call and no write).
 * Booking commands answer to the real BookingService methods: hold -> createIntent, confirm -> confirm, cancel -> cancel, reschedule -> reschedule.
 * Every gate the owning service enforces (marketplace and category flags, live market/listing, availability, consent, hold expiry, Clinic circuit
 * breaker, ownership by `sub`) stays inside that service; the handler only checks the identifiers it needs and forwards the call. The port layer
 * (PortClients / PortServerController) owns idempotency replay, so a repeated business key never reaches the service twice.
 */
@Injectable()
export class ProviderPortHandlers implements OnModuleInit {
  constructor(private readonly registry: PortRegistry, private readonly catalog: CatalogService, private readonly prisma: PrismaService, private readonly booking: BookingService, private readonly flags: FlagsService, @Optional() @Inject(SVC.availability) private readonly availability?: ServiceHandles['availability']) {}
  onModuleInit() {
    this.registry.register('provider-directory', 'getProvider', async (i: { id: string }) => {
      const p = await this.catalog.getRow(String(i?.id ?? ''));
      return { id: p.id, nameEn: (p as { nameEn?: string }).nameEn ?? null, specialty: (p as { specialty?: string }).specialty ?? null };
    });
    this.registry.register('provider-directory', 'search', async (i: Record<string, unknown>) => this.catalog.search((i ?? {}) as never));
    // availabilitySummary: the existing AvailabilityService.publicDecision (the same public availability shape CatalogService.search embeds as `availability`;
    // no new summary shape). `providerId` resolves the provider's market through CatalogService.getRow, or `market` is passed directly; the optional facts
    // (careType, district, homeVisit, depositRequired, userEligible, forTransaction) are forwarded unchanged to the decision. Unknown facts stay closed inside
    // decideAvailability (unknown market-live flag => PRELAUNCH, bookingOpen false). Without the availability handle the op answers 503, never an open answer.
    this.registry.register('provider-directory', 'availabilitySummary', async (i: { providerId?: unknown; market?: unknown; careType?: unknown; district?: unknown; homeVisit?: unknown; depositRequired?: unknown; userEligible?: unknown; forTransaction?: unknown } = {}) => {
      if (!this.availability) throw new PortError(503, 'AVAILABILITY_UNAVAILABLE', 'the availability service handle is not available here');
      const market = i?.providerId !== undefined
        ? (await this.catalog.getRow(requiredString(i.providerId, 'providerId'))).market
        : requiredString(i?.market, 'market');
      type AvailabilityOptions = NonNullable<Parameters<ServiceHandles['availability']['publicDecision']>[1]>;
      // AH-C3 slice 2 (spec 6.1): the Marketplace-facing availabilitySummary port evaluates the Marketplace discovery mode/class.
      const o: AvailabilityOptions = { mode: 'MARKETPLACE_DISCOVERY', operationClass: 'C9' };
      if (typeof i?.careType === 'string' && i.careType) o.careType = i.careType;
      if (typeof i?.district === 'string' && i.district) o.district = i.district;
      if (typeof i?.homeVisit === 'boolean') o.homeVisit = i.homeVisit;
      if (typeof i?.depositRequired === 'boolean') o.depositRequired = i.depositRequired;
      if (typeof i?.userEligible === 'boolean') o.userEligible = i.userEligible;
      if (typeof i?.forTransaction === 'boolean') o.forTransaction = i.forTransaction;
      return this.availability.publicDecision(market, o);
    });
    this.registry.register('booking', 'statusByReference', async (i: { reference: string }) => {
      const b = i?.reference ? await this.prisma.bookingIntent.findUnique({ where: { id: String(i.reference) }, select: { id: true, status: true, channel: true, startsAt: true, endsAt: true, depositStatus: true, callState: true } }) : null;
      return b ?? null;
    });

    // Read-only price/deposit quote: the same catalog fee, visit location, home surcharge and deposit policy the hold would apply. No Clinic slot or hold call.
    this.registry.register('booking', 'quote', async (i: { providerId?: string; typeId?: string; serviceLocation?: string } = {}) => {
      const providerId = requiredString(i?.providerId, 'providerId');
      const typeId = requiredString(i?.typeId, 'typeId');
      const p = await this.catalog.getRow(providerId);
      await this.flags.assertEnabled('kiorly.marketplace', { market: p.market }); // same gate as createIntent: no quote while new bookings are paused
      const fee = ((p.raw as any)?.provider?.fees ?? []).find((x: any) => x.appointmentTypeId === typeId);
      const location = (fee ? this.catalog.feeLocation(p, fee) : i?.serviceLocation ?? 'IN_CLINIC') as 'IN_CLINIC' | 'HOME';
      if (i?.serviceLocation && i.serviceLocation !== location) throw badRequest('SERVICE_LOCATION_MISMATCH', `This visit type is ${location}`, { serviceLocation: location });
      const home = location === 'HOME';
      const feeMinor = this.catalog.feeFor(p, typeId);
      const surcharge = home && fee?.homeSurcharge ? Math.round(Number(fee.homeSurcharge) * 100) : 0;
      const depositsOn = await this.flags.isEnabled('kiorly.pay_deposits', { market: p.market });
      const dep = depositsOn ? this.catalog.depositFor(p, typeId, { home }) : { required: false, amountMinor: 0 };
      return {
        providerId: p.id, typeId, serviceLocation: location, currency: p.currency, feeMinor, homeSurchargeMinor: surcharge, totalMinor: (feeMinor ?? 0) + surcharge,
        depositRequired: dep.required, depositAmountMinor: dep.amountMinor, ...(dep.policy ? { depositPolicy: dep.policy } : {}), bookable: p.status === 'LIVE',
      };
    });

    // hold: create the booking intent and ask the Clinic for the slot hold (BookingService.createIntent).
    this.registry.register('booking', 'hold', async (i: Partial<CreateIntentInput> & { sub?: string } = {}) => {
      const sub = requiredString(i?.sub, 'sub');
      const providerId = requiredString(i?.providerId, 'providerId');
      const typeId = requiredString(i?.typeId, 'typeId');
      const startsAt = requiredString(i?.startsAt, 'startsAt');
      const { sub: _sub, patientMarket, ...rest } = (i ?? {}) as Partial<CreateIntentInput> & { sub?: string; patientMarket?: unknown };
      // F2 (W540): the identity owner (marketplace) may state the patient's market over the signed port; an HTTP body can never (the controller does not pass it).
      return this.booking.createIntent(sub, { ...rest, providerId, typeId, startsAt } as CreateIntentInput, {}, typeof patientMarket === 'string' ? { patientMarket } : {});
    });

    // confirm: the real BookingService.confirm (consent, hold expiry, Clinic booking with Idempotency-Key = booking id, adoption/side effects).
    this.registry.register('booking', 'confirm', async (i: { sub?: string; bookingId?: string; marketplaceConsent?: unknown; remindersConsent?: unknown; notes?: unknown } = {}) => {
      const sub = requiredString(i?.sub, 'sub');
      const bookingId = requiredString(i?.bookingId, 'bookingId');
      return this.booking.confirm(sub, bookingId, {
        marketplaceConsent: i?.marketplaceConsent === true,
        ...(i?.remindersConsent !== undefined ? { remindersConsent: i.remindersConsent === true } : {}),
        ...(typeof i?.notes === 'string' ? { notes: i.notes } : {}),
      });
    });

    // cancel: the real BookingService.cancel (hold release, Clinic cancel, deposit settlement policy and refund choice).
    this.registry.register('booking', 'cancel', async (i: { sub?: string; bookingId?: string; reason?: unknown; refundDestination?: unknown } = {}) => {
      const sub = requiredString(i?.sub, 'sub');
      const bookingId = requiredString(i?.bookingId, 'bookingId');
      const reason = typeof i?.reason === 'string' ? i.reason : undefined;
      if (i?.refundDestination !== undefined && i.refundDestination !== 'ORIGINAL' && i.refundDestination !== 'CREDIT') throw badRequest('INVALID_INPUT', 'refundDestination must be ORIGINAL or CREDIT');
      return this.booking.cancel(sub, bookingId, reason, i?.refundDestination as 'ORIGINAL' | 'CREDIT' | undefined);
    });

    // reschedule: the real BookingService.reschedule (CONFIRMED only; Clinic reschedule; SLOT_TAKEN alternatives).
    this.registry.register('booking', 'reschedule', async (i: { sub?: string; bookingId?: string; startsAt?: string; endsAt?: string } = {}) => {
      const sub = requiredString(i?.sub, 'sub');
      const bookingId = requiredString(i?.bookingId, 'bookingId');
      const startsAt = requiredString(i?.startsAt, 'startsAt');
      const endsAt = i?.endsAt !== undefined ? requiredString(i.endsAt, 'endsAt') : undefined;
      return this.booking.reschedule(sub, bookingId, { startsAt, ...(endsAt ? { endsAt } : {}) });
    });
  }
}
