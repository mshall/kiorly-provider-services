/**
 * Provider wiring of the shared signed flag snapshot consumer (`@kiorly/platform/flag-snapshot`, kiorly-backend-components; shared-components rule:
 * the consumer is written once there, this file only chooses the provider's settings).
 *
 * Leaf file: imports the platform's flag-snapshot leaf (node built-ins and `@kiorly/contracts` only), no Nest, no Prisma, no other provider module,
 * so it cannot join the port-config barrel cycle (DEFECT-05).
 *
 * Provider settings (unchanged behaviour of the former local copy):
 *  - product `KIORLY_FLAGS_PRODUCT` (default `kiorly`), URL `KIORLY_CONTROL_PLANE_URL` then `KIORLY_FLAGS_URL`, key and secret `KIORLY_FLAGS_PRODUCT_KEY` / `KIORLY_FLAGS_SECRET`;
 *  - strict shape, poll breaker (3 failures, probe every 5 minutes), 24 h bound by default, 72 h hard validity, 8 s timeout, anti-rollback;
 *  - sticky OFF is ALWAYS held (an OFF is never lifted on this process's clock). `KIORLY_FLAGS_HOLD_EXPIRED_OFF` is deliberately NOT honoured here: the provider
 *    never had that switch, so the shared module's new env switch must not be able to loosen it;
 *  - no gate-satisfied extension: at EXPIRED every launch-locked flag is held OFF (`KIORLY_FLAGS_GATE_SATISFIED_MAX_STALE_MS` is not honoured here either).
 */
import {
  FlagSnapshotConsumer,
  flagSnapshotConfig,
  flagSnapshotConfigFromEnv,
  type FlagSnapshotRuntime,
  type FlagSnapshotStore,
} from '@kiorly/platform/flag-snapshot/flag-snapshot-public';

/**
 * Product snapshot consumed by default. The provider enforces `kiorly.*` / `growth.*` / vertical catalogue flags,
 * which are served in the `kiorly` product snapshot; override with KIORLY_FLAGS_PRODUCT when a dedicated
 * provider registration is created in the control plane.
 */
export const DEFAULT_SNAPSHOT_PRODUCT = 'kiorly';

/** Cache file name under `<cwd>/.cache` (unchanged from the former local store); `KIORLY_FLAGS_CACHE_FILE` overrides the whole path. */
export const PROVIDER_CACHE_FILE_NAME = 'provider-flag-snapshot.json';

type Env = Record<string, string | undefined>;

export function providerFlagSnapshotConfig(env: Env = process.env) {
  const product = env.KIORLY_FLAGS_PRODUCT?.trim() || DEFAULT_SNAPSHOT_PRODUCT;
  const base = flagSnapshotConfigFromEnv(env, { product, expiredOffHold: 'always' });
  return flagSnapshotConfig({ ...base, expiredOffHold: 'always', gateSatisfiedMaxStaleMs: null });
}

export function createProviderFlagSnapshotConsumer(store: FlagSnapshotStore, env: Env = process.env, runtime: FlagSnapshotRuntime = {}): FlagSnapshotConsumer {
  return new FlagSnapshotConsumer({ store, config: providerFlagSnapshotConfig(env), runtime });
}
