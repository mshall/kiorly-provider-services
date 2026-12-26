import { Injectable } from '@nestjs/common';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';

/** The six operations the vertical module uses. */
export type VerticalBookingDelegate = Pick<PrismaService['verticalBooking'], 'findFirst' | 'findMany' | 'findUnique' | 'upsert' | 'update' | 'updateMany'>;

/**
 * The single seam between the vertical module and the table that holds vertical bookings (D09 wave 6, AH-C2). Every read and write of the module goes through it.
 * Contract step of P5 (W602, 26 Dec 2026): the provider's OWN table is the only store. The owned-store kill switch (its flag is retired), the best-effort mirror to
 * the Marketplace copy, the Marketplace-access primary and its registration hook are gone: after the P5a quarantine and the P5b drop the Marketplace holds no such relation,
 * so a mirror write or an OFF-path read would be a reader or writer of a relation that must not exist. Rollback of the database side is the replay path
 * (`scripts/vertical-booking-replay.mjs`, `docs/VERTICAL_BOOKING_P5_REPLAY.md`), not a flag.
 */
@Injectable()
export class VerticalBookingStore {
  constructor(private readonly prisma: PrismaService) {}

  /** The provider's own table. Async only so the call sites of the module keep their shape. */
  async vb(): Promise<VerticalBookingDelegate> { return this.prisma.verticalBooking; }
}
