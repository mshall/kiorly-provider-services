import { Injectable } from '@nestjs/common';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';
import { VerificationUpdateService } from './verification-update.consumer';

@Injectable()
export class PartnerOnboardingWebhookRoutes {
  constructor(registry: WebhookRouteRegistry, verificationUpdates: VerificationUpdateService) {
    registry.on('ProviderVerificationUpdateRequested', (env) => verificationUpdates.onRequested(env.data ?? {})); // GRW-P2-C: a provider asks ops to update a verified field; queued for ops, the value stays in the Clinic
  }
}
