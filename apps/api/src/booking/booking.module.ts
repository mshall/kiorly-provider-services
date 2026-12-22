import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { OPS_BOOKINGS } from '@kiorly/platform/common/ports/ops-zone.port';
import { PROVIDER_OWNED_ACCESS } from '@kiorly/platform/common/ports/owner-reads.port';
import { Global, Module } from '@nestjs/common';
import { BookingController } from './booking.controller';
import { BookingService } from './booking.service';
import { BookingWebhookRoutes } from './booking-webhook.routes';
import { OWNER_READ_PROVIDERS, OWNER_READ_PROVIDERS_2, OWNER_ACCESS_PROVIDERS, OWNER_READ_TOKENS, OWNER_READ_TOKENS_2 } from './owner-reads.providers';
import { BookingZoneReads } from './booking-zone-reads';
import { ReviewInviteService } from './review-invite.service';

@Global()
@Module({ controllers: [BookingController], providers: [ReviewInviteService, BookingZoneReads, { provide: SVC.booking, useExisting: BookingService }, { provide: OPS_BOOKINGS, useExisting: BookingService }, BookingService, BookingWebhookRoutes, ...OWNER_READ_PROVIDERS, ...OWNER_READ_PROVIDERS_2, ...OWNER_ACCESS_PROVIDERS], exports: [ReviewInviteService, SVC.booking, OPS_BOOKINGS, BookingService, ...OWNER_READ_TOKENS, ...OWNER_READ_TOKENS_2, PROVIDER_OWNED_ACCESS] })
export class BookingModule {}

declare module '@kiorly/platform/common/ports/service-handles' {
  interface ServiceHandles {
    booking: BookingService;
  }
}
