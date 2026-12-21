import { Injectable } from '@nestjs/common';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';
import { CarePlanService } from './care-plan.service';
import { SafetyService } from './safety.service';

/** CARE_PLAN_SUGGESTED is a prompt only (contracts 1.13.0): it needs no route here; the cross-product consumer after the route offers the home-visit card. */
@Injectable()
export class HomeCareWebhookRoutes {
  constructor(registry: WebhookRouteRegistry, safety: SafetyService, carePlans: CarePlanService) {
    registry.on('SAFETY_ALERT_RAISED', (env) => safety.onAlertRaised(env.data ?? {}, env.eventId)); // KXMOP12 (60 s SLO)
    registry.on('CARE_PLAN_CONFIRMED', (env) => carePlans.onConfirmed(env.data ?? {}));
    registry.on('CARE_PLAN_ENDED', (env) => carePlans.onEnded(env.data ?? {}));
  }
}
