/**
 * Leaf Nest module for the provider-side signed flag snapshot consumer (LKG cache).
 *
 * This file is the only Nest-aware part; it imports its own leaf files only. It is imported directly by AppModule
 * (never re-exported by a ports/config barrel) so it cannot form the DEFECT-05 port-config barrel cycle. The
 * consumer itself never imports this module, the port registry or Prisma.
 *
 * Observability: meta()/metrics() (state, versions, timestamps and counts only - no payloads, no PHI) and one log line
 * per cache-state transition / failed refresh. ProviderHealthModule injects FLAG_SNAPSHOT_CONSUMER and includes
 * meta() as `flagSnapshot` on the existing public read-only GET /api/v1/health/service response.
 */
import { Global, Inject, Injectable, Logger, Module, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
// Leaf file of @kiorly/platform (no Nest, no barrel): the DEFECT-05 leaf rule holds.
import { FLAG_DECISION_OVERLAY, type FlagDecisionOverlay } from '@kiorly/platform/control-plane/flag-decision-overlay';
// Leaf of @kiorly/platform (node built-ins and @kiorly/contracts only): the one shared consumer, written once in kiorly-backend-components.
import { FileFlagSnapshotStore, flagSnapshotCacheFile, type FlagSnapshotConsumer } from '@kiorly/platform/flag-snapshot/flag-snapshot-public';
import { PROVIDER_CACHE_FILE_NAME, createProviderFlagSnapshotConsumer } from './provider-flag-snapshot.factory';

export const FLAG_SNAPSHOT_CONSUMER = Symbol('PROVIDER_FLAG_SNAPSHOT_CONSUMER');

@Injectable()
export class ProviderFlagSnapshotLifecycle implements OnModuleInit, OnApplicationShutdown {
  constructor(@Inject(FLAG_SNAPSHOT_CONSUMER) private readonly snapshots: FlagSnapshotConsumer) {}

  async onModuleInit(): Promise<void> {
    await this.snapshots.loadPersisted();
    // Tests boot many app instances: never open timers or outbound polls under NODE_ENV=test (startPolling also
    // no-ops when no control plane URL is configured, so ordinary local/integration boots make no network call).
    if (process.env.NODE_ENV !== 'test') this.snapshots.startPolling();
  }

  onApplicationShutdown(): void {
    this.snapshots.stopPolling();
  }
}

/**
 * AH-B8 P3: the consumer as a decision overlay for the shared FlagGuard. It is only consulted when KIORLY_FLAGS_SNAPSHOT_MODE=shadow
 * (default off) and its answer is compared and counted, never enforced: the local FlagsService decision always wins.
 */
export const snapshotOverlay = (consumer: FlagSnapshotConsumer): FlagDecisionOverlay => ({
  evaluate: (key, ctx) => {
    const d = consumer.evaluate(key, ctx);
    return { enabled: d.enabled, enforced: d.enforced, reason: d.reason };
  },
});

@Global()
@Module({
  providers: [
    {
      provide: FLAG_SNAPSHOT_CONSUMER,
      useFactory: () => {
        const log = new Logger('ProviderFlagSnapshot');
        return createProviderFlagSnapshotConsumer(
          new FileFlagSnapshotStore(flagSnapshotCacheFile(process.env, PROVIDER_CACHE_FILE_NAME)),
          process.env,
          { log: (level, message) => (level === 'warn' ? log.warn(message) : log.log(message)) },
        );
      },
    },
    { provide: FLAG_DECISION_OVERLAY, useFactory: (c: FlagSnapshotConsumer) => snapshotOverlay(c), inject: [FLAG_SNAPSHOT_CONSUMER] },
    ProviderFlagSnapshotLifecycle,
  ],
  exports: [FLAG_SNAPSHOT_CONSUMER, FLAG_DECISION_OVERLAY],
})
export class ProviderFlagSnapshotModule {}
