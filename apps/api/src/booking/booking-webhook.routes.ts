import { Injectable } from '@nestjs/common';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';
import { BookingService } from './booking.service';

const BOOKING_EVENTS = ['APPOINTMENT_CONFIRMED', 'RESCHEDULED', 'APPOINTMENT_RESCHEDULED', 'CANCELLED_BY_CLINIC', 'CANCELLED_BY_PATIENT', 'CHECKED_IN', 'CHECK_IN_REVERTED', 'COMPLETED', 'NO_SHOW', 'MARKETPLACE_BOOKING_CONFIRM_TIMEOUT', 'HOME_VISIT_ASSIGNED', 'HOME_VISIT_EN_ROUTE', 'HOME_VISIT_ABORTED_UNSAFE'];

/** The booking zone's inbound webhook routes (registered with the shared WebhookRouteRegistry; the shared receiver knows no zone module). */
@Injectable()
export class BookingWebhookRoutes {
  constructor(registry: WebhookRouteRegistry, booking: BookingService) {
    registry.on(BOOKING_EVENTS, (env) => booking.applyEvent({ type: env.type, aggregateId: env.aggregateId, data: env.data ?? {} }));
    registry.onPrefix('telehealth.', (env) => booking.applyTelehealthEvent({ type: env.type, aggregateId: env.aggregateId, data: env.data ?? {} })); // Clinic-owned P2P visit; unknown subtypes are ignored inside
  }
}
