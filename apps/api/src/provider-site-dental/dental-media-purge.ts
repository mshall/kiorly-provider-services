import type { MediaPurgePort } from './dental-site.ports';

/**
 * V6-B06: removal of a withdrawn image from the edge cache. CODE PATH ONLY: no client is bound, because invalidating needs a new cloud write permission
 * (cloudfront:CreateInvalidationForDistributionTenant), which is a founder decision (privileged infrastructure access). Until a client is bound nothing is ever
 * confirmed, so every purge job stays PENDING. The public projection already excludes a withdrawn image at the next read.
 * No image URL scheme exists yet, so a bound client drops everything cached for the organisation's site tenants ("/*"), never a guessed path.
 */
export interface EdgeInvalidationClient {
  /** The distribution tenants serving this organisation's sites. */
  tenantsOf(organizationId: string): Promise<string[]>;
  invalidate(tenantId: string, paths: string[], callerReference: string): Promise<void>;
}

export function edgeMediaPurger(client: EdgeInvalidationClient | null): MediaPurgePort {
  return {
    async purge(tags, _derivativeIds, reason, organizationId) {
      if (!client || !organizationId) return { confirmed: false };
      try {
        const tenants = await client.tenantsOf(organizationId);
        // No tenant found is not proof that nothing is cached: stay pending.
        if (!tenants.length) return { confirmed: false };
        for (const id of tenants) await client.invalidate(id, ['/*'], `${reason}:${tags.join(',')}`.slice(0, 128));
        return { confirmed: true };
      } catch { return { confirmed: false }; }
    },
  };
}
