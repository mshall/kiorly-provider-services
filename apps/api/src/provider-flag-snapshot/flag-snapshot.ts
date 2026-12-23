/**
 * Signed flag snapshot contract used by the provider-side last-known-good (LKG) consumer.
 *
 * The wire format, canonical JSON, snapshot HMAC and request signing are shared code in `@kiorly/contracts`
 * (one copy, reused here); this leaf only adds the structural validation and the provider-specific defaults.
 * Pure functions and types: no Nest, no Prisma, no imports from other provider modules.
 */
import type { FlagSnapshotShape } from '@kiorly/contracts';

/** Control-plane route that serves the signed product snapshot (the query string is signed out of the HMAC). */
export const SNAPSHOT_PATH = '/api/v1/control/v1/flags/snapshot';

/**
 * Product snapshot consumed by default. The provider enforces `kiorly.*` / `growth.*` / vertical catalogue flags,
 * which are served in the `kiorly` product snapshot; override with KIORLY_FLAGS_PRODUCT when a dedicated
 * provider registration is created in the control plane.
 */
export const DEFAULT_SNAPSHOT_PRODUCT = 'kiorly';

/** A verified snapshot exactly as the control plane signed it. */
export type FlagSnapshot = Omit<FlagSnapshotShape, 'signature'> & { signature: string };

/**
 * Structural validation of an untrusted snapshot body. Returns a static error code or null.
 * Error strings deliberately never echo body content (no untrusted text reaches logs or `meta().lastError`).
 */
export function validateSnapshotShape(body: unknown, expectedProduct: string): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'not an object';
  const s = body as Record<string, unknown>;
  if (s.product !== expectedProduct) return 'unexpected product';
  if (!Number.isInteger(s.version) || (s.version as number) < 0) return 'bad version';
  if (typeof s.generatedAt !== 'string' || Number.isNaN(Date.parse(s.generatedAt))) return 'bad generatedAt';
  if (!Array.isArray(s.flags)) return 'flags must be an array';
  for (const entry of s.flags) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return 'bad flag entry';
    const f = entry as Record<string, unknown>;
    if (typeof f.key !== 'string' || !f.key) return 'bad flag entry';
    if (typeof f.launchLocked !== 'boolean' || typeof f.gateSatisfied !== 'boolean') return 'bad flag entry';
    if (!Array.isArray(f.dependsOn)) return 'bad flag entry';
    if (!f.values || typeof f.values !== 'object' || Array.isArray(f.values)) return 'bad flag entry';
  }
  if (typeof s.signature !== 'string' || !s.signature) return 'missing signature';
  return null;
}
