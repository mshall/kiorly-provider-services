import { Injectable } from '@nestjs/common';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';
import { VERTICAL_EVENT_TYPES, VerticalEventsService } from './vertical-events.service';

/** Wave 2 (contracts 1.59.0): receipts only, recorded either way. The signed Radiology and Dental sources may send these six events. */
@Injectable()
export class VerticalsWebhookRoutes {
  constructor(registry: WebhookRouteRegistry, verticalEvents: VerticalEventsService) {
    registry.on(VERTICAL_EVENT_TYPES, (env, ctx) => verticalEvents.apply(env.type, env.data ?? {}, { source: ctx.source ?? 'kiorly', registrationId: ctx.registrationId }));
    registry.permitSourceEvents('radiology', VERTICAL_EVENT_TYPES).permitSourceEvents('dental', VERTICAL_EVENT_TYPES);
  }
}
