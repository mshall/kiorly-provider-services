import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { BookingService, type BookingCalendarPort, type CalendarBooking } from '../booking/booking-public';
import { ApiError } from '@kiorly/platform/common/errors';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ProfessionalCalendarService } from './calendar.service';

export const PROFESSIONAL_CALENDAR_FLAG = 'kiorly.professional_calendar';
/** Written as KIORLY; rows stored under the legacy spelling are still found (enumAliases), TODO-REMOVE 2027-03-31. */
const SOURCE = 'KIORLY';
const PROVIDER_PRODUCT = 'KIORLY_PROVIDER';
const HELD = ['INTENT', 'HELD', 'PENDING_CLINIC'];
const BOOKED = ['CONFIRMED', 'CHECKED_IN'];

/**
 * Puts Kiorly marketplace bookings on the practitioner calendar. The hold is taken synchronously BEFORE the Clinic is asked, so a surgery or another product's
 * commitment blocks the slot at once. With the flag off, or for a provider with no confirmed link, booking behaves exactly as before.
 */
@Injectable()
export class BookingCalendarService implements OnModuleInit, BookingCalendarPort {
  private readonly log = new Logger(BookingCalendarService.name);
  constructor(private readonly booking: BookingService, private readonly calendar: ProfessionalCalendarService, private readonly flags: FlagsService, private readonly prisma: PrismaService) {}

  onModuleInit() { this.booking.registerCalendar(this); }

  private async linkFor(providerId: string, market: string) {
    if (!(await this.flags.isEnabled(PROFESSIONAL_CALENDAR_FLAG, { market }))) return null;
    return this.prisma.professionalLink.findFirst({ where: { product: { in: [PROVIDER_PRODUCT] }, orgRef: '', externalRef: providerId } });
  }

  async reserve(b: CalendarBooking, market: string): Promise<void> {
    const link = await this.linkFor(b.providerId, market);
    if (!link) return;
    try {
      await this.calendar.hold({ practitionerId: link.practitionerId, source: SOURCE, sourceRef: b.id, category: 'APPOINTMENT', startsAt: b.startsAt, endsAt: b.endsAt, actor: 'kiorly-booking' });
    } catch (e) {
      // The patient learns only that the slot is gone, never why.
      if (e instanceof ApiError && e.code === 'PRACTITIONER_NOT_AVAILABLE') throw new ApiError(409, 'SLOT_TAKEN', 'Slot taken', { bookingId: b.id, alternatives: [] });
      throw e;
    }
  }

  /**
   * Called after every booking change. An existing entry is kept in step even after the flag is switched off (so nothing is left blocked);
   * a booking that arrives already confirmed (care plan, waitlist offer) is recorded when the flag is on.
   */
  async sync(b: CalendarBooking): Promise<void> {
    const entry = await this.prisma.professionalCalendarEntry.findFirst({ where: { source: { in: [SOURCE] }, sourceRef: b.id } });
    if (!entry) {
      if (!BOOKED.includes(b.status)) return;
      const provider = await this.prisma.provider.findUnique({ where: { id: b.providerId }, select: { market: true } });
      const link = provider && (await this.linkFor(b.providerId, provider.market));
      if (link) await this.calendar.record({ practitionerId: link.practitionerId, source: SOURCE, sourceRef: b.id, category: 'APPOINTMENT', startsAt: b.startsAt, endsAt: b.endsAt, actor: 'kiorly-booking' });
      return;
    }
    if (!HELD.includes(b.status) && !BOOKED.includes(b.status)) { await this.calendar.cancel(SOURCE, b.id); return; }
    const moved = entry.startsAt.getTime() !== b.startsAt.getTime() || entry.endsAt.getTime() !== b.endsAt.getTime();
    const fact = { practitionerId: entry.practitionerId, source: SOURCE, sourceRef: b.id, category: 'APPOINTMENT', startsAt: b.startsAt, endsAt: b.endsAt, actor: 'kiorly-booking' };
    if (BOOKED.includes(b.status)) {
      // The Clinic is the authority for a confirmed appointment: record it, and let a collision show as a conflict.
      if (moved || entry.state === 'CANCELLED') await this.calendar.record(fact);
      else await this.calendar.confirm(SOURCE, b.id).catch(async (e) => { this.log.warn(`confirmed booking ${b.id} collides: ${(e as Error).message}`); await this.calendar.record(fact); });
    } else if (b.status === 'PENDING_CLINIC') {
      // Waiting for the Clinic: the hold must not lapse under the request.
      await this.prisma.professionalCalendarEntry.updateMany({ where: { id: entry.id, state: 'HELD' }, data: { holdExpiresAt: new Date(Date.now() + 86_400_000) } });
    } else if (b.holdExpiresAt) {
      await this.prisma.professionalCalendarEntry.updateMany({ where: { id: entry.id, state: 'HELD' }, data: { holdExpiresAt: b.holdExpiresAt } });
    }
  }
}
