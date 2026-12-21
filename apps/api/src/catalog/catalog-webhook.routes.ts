import { Injectable } from '@nestjs/common';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';
import { CatalogService } from './catalog.service';

/** Catalog's inbound webhook routes. Other zones attach their side effects to the same events as observers (widget registration before, public-site purge and SEO re-run after). */
@Injectable()
export class CatalogWebhookRoutes {
  constructor(registry: WebhookRouteRegistry, catalog: CatalogService) {
    registry.on('SLOTS_CHANGED', (env) => { // aggregateId = clinicianId; the waitlist autofill is an `after` observer of this event
      catalog.invalidateSlots(env.data?.clinicianId ?? env.aggregateId);
      return 'APPLIED';
    });
    registry.on(['PROVIDER_PROFILE_UPDATED', 'LISTING_STATUS_CHANGED'], async (env) => { // reindex; PAUSED listings are hidden by the sync (status column)
      catalog.invalidateSlots(env.data?.clinicianId);
      await catalog.syncOnce();
      return 'APPLIED';
    });
  }
}
