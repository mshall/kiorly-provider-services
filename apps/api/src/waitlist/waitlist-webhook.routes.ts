import { Injectable } from '@nestjs/common';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';
import { WaitlistService } from './waitlist.service';

@Injectable()
export class WaitlistWebhookRoutes {
  constructor(registry: WebhookRouteRegistry, waitlist: WaitlistService) {
    registry.observe('SLOTS_CHANGED', 'after', async (env) => { await waitlist.onSlotsChanged(env.data?.clinicianId ?? env.aggregateId); }); // BK-12: fill freed capacity from the waitlist
    // G-P0-03: a Clinic FS-03 offer for a Kiorly-sourced entry (KIORLY_WAITLIST_OFFERS_INBOUND, default off = acknowledged and ignored); GRW-GC-2: both types share a payload, deduped on the Clinic offerId
    registry.on(['WAITLIST_OFFER', 'WAITLIST_OFFER_CREATED'], (env) => waitlist.onClinicOffer(env as any));
    registry.on('WAITLIST_OFFER_EXPIRED', (env) => waitlist.onClinicOfferExpired(env as any)); // the offer lapsed or was withdrawn: the open offer is closed and the patient keeps waiting
  }
}
