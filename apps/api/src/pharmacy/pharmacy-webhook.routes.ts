import { Injectable } from '@nestjs/common';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';
import { PharmacyService } from './pharmacy.service';

@Injectable()
export class PharmacyWebhookRoutes {
  constructor(registry: WebhookRouteRegistry, pharmacy: PharmacyService) {
    // 1.8.0, additive: READY -> OUT_FOR_DELIVERY (DELIVERY orders); Kiorly Pharmacy (kiorly-contracts v2-draft); pharmacist sign-off enforced in the module
    registry.on(['OrderReady', 'OrderOutForDelivery', 'DispenseCompleted', 'OrderRejected'], async (env, ctx) => {
      const o = await pharmacy.onPartnerEvent(env.type, env.data ?? {}, ctx);
      return o === 'APPLIED' ? 'APPLIED' : o === 'UNKNOWN_ORDER' ? 'UNKNOWN_BOOKING' : 'IGNORED';
    });
  }
}
