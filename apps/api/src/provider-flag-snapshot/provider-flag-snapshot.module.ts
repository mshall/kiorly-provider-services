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
import { Inject, Injectable, Logger, Module, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { FlagSnapshotConsumer } from './flag-snapshot-consumer';
import { FileFlagSnapshotStore, flagSnapshotCacheFile } from './flag-snapshot-store';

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

@Module({
  providers: [
    {
      provide: FLAG_SNAPSHOT_CONSUMER,
      useFactory: () => {
        const log = new Logger('ProviderFlagSnapshot');
        return new FlagSnapshotConsumer(
          new FileFlagSnapshotStore(flagSnapshotCacheFile(process.env)),
          { log: (level, message) => (level === 'warn' ? log.warn(message) : log.log(message)) },
          process.env,
        );
      },
    },
    ProviderFlagSnapshotLifecycle,
  ],
  exports: [FLAG_SNAPSHOT_CONSUMER],
})
export class ProviderFlagSnapshotModule {}
