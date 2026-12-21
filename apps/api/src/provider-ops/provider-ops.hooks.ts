import { Injectable } from '@nestjs/common';

/**
 * OB-15 / OB-21 seam without a module cycle: provisioning (OB-21) opens cases in the ops centre, and the ops centre retries provisioning when a
 * PROVISIONING_FAILURE case is resolved. The provisioning module registers its retry here on start-up.
 */
export type RetryProvisioning = (actor: string, applicationId: string) => Promise<{ status: string; runIds: string[] }>;

@Injectable()
export class ProviderOpsHooks {
  private retry?: RetryProvisioning;
  registerProvisioningRetry(fn: RetryProvisioning) { this.retry = fn; }
  retryProvisioning(): RetryProvisioning | undefined { return this.retry; }
}
