import { Controller, Get, Inject, Module, Optional } from '@nestjs/common';
import { Public } from '@kiorly/platform/common/auth';
import { degradedCalls } from '../marketplace-bridge/degraded-handle';
import { BRIDGED_HANDLES } from '../marketplace-bridge/marketplace-handles';
import { assertPortTransportConfig } from '@kiorly/platform/service-ports/service-ports-public';
import { FLAG_SNAPSHOT_CONSUMER, ProviderFlagSnapshotModule } from '../provider-flag-snapshot/provider-flag-snapshot.module';
import { flagShadowStats } from '@kiorly/platform/control-plane/flag-decision-overlay';
import { pmaShadowStats } from '../provider-availability/provider-market.shadow';
import type { FlagSnapshotConsumer } from '@kiorly/platform/flag-snapshot/flag-snapshot-public';

/**
 * GET /api/v1/health/service: what this process is and which marketplace-owned dependencies run degraded. Informational only: /health/ready (this service's
 * own database and flag definitions) never reads it and never contacts the marketplace, so a down peer can never make this service unready.
 * `flagSnapshot` is the provider-side LKG flag cache meta() (state, snapshot version/timestamps and counts only; no flag payloads, no PHI).
 */
@Controller('health')
export class ProviderHealthController {
  constructor(@Optional() @Inject(FLAG_SNAPSHOT_CONSUMER) private readonly flagSnapshots?: FlagSnapshotConsumer) {}
  @Public() @Get('service')
  service() {
    return {
      status: 'ok', service: 'provider', independentReadiness: true,
      remotePorts: assertPortTransportConfig(),
      degradedHandles: Object.keys(BRIDGED_HANDLES), degradedCallsSinceStart: degradedCalls(),
      flagSnapshot: this.flagSnapshots?.meta() ?? null,
      flagShadow: flagShadowStats.view(),
      // D-AR PMA M4: shadow comparison counter, metric name pma_shadow_divergence_total (state/counts only, no PHI).
      pmaShadow: pmaShadowStats.view(),
      note: 'degraded handles answer 503 MARKETPLACE_HANDLE_UNAVAILABLE until the marketplace serves them over a signed port',
    };
  }
}

@Module({ imports: [ProviderFlagSnapshotModule], controllers: [ProviderHealthController] })
export class ProviderHealthModule {}
