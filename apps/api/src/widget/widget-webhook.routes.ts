import { Injectable, Logger } from '@nestjs/common';
import { WebhookRouteRegistry } from '@kiorly/platform/common/ports/webhook-routes';
import { WidgetRegistrationService } from './widget-registration.service';

@Injectable()
export class WidgetWebhookRoutes {
  private readonly log = new Logger('webhooks');
  constructor(registry: WebhookRouteRegistry, widgets: WidgetRegistrationService) {
    registry.observe('PROVIDER_PROFILE_UPDATED', 'before', async (env) => { // GRW-P1-G: the Clinic allow-list (widgetOrigins) -> WidgetRegistration
      await widgets.upsertFromProfile(env.data ?? {}).catch((e: Error) => this.log.warn(`widget registration sync failed: ${e.message}`));
    });
  }
}
