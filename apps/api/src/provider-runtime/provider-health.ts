import { Controller, Get, Module } from '@nestjs/common';
import { Public } from '@kiorly/platform/common/auth';
import { degradedCalls } from '../marketplace-bridge/degraded-handle';
import { BRIDGED_HANDLES } from '../marketplace-bridge/marketplace-handles';
import { assertPortTransportConfig } from '@kiorly/platform/service-ports/service-ports-public';

/**
 * GET /api/v1/health/service: what this process is and which marketplace-owned dependencies run degraded. Informational only: /health/ready (this service's
 * own database and flag definitions) never reads it and never contacts the marketplace, so a down peer can never make this service unready.
 */
@Controller('health')
export class ProviderHealthController {
  @Public() @Get('service')
  service() {
    return {
      status: 'ok', service: 'provider', independentReadiness: true,
      remotePorts: assertPortTransportConfig(),
      degradedHandles: Object.keys(BRIDGED_HANDLES), degradedCallsSinceStart: degradedCalls(),
      note: 'degraded handles answer 503 MARKETPLACE_HANDLE_UNAVAILABLE until the marketplace serves them over a signed port',
    };
  }
}

@Module({ controllers: [ProviderHealthController] })
export class ProviderHealthModule {}
