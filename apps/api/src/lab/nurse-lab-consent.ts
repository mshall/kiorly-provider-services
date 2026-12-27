import { readConsentRevokedFailClosed, type ConsentRevokedScopeInput } from '@kiorly/contracts';

/** The owner-side read a consent-scope handle answers with ({revoked, asOf}); injected via the handle port later. */
export type ConsentScopeRead = (input: ConsentRevokedScopeInput) => Promise<unknown>;

/**
 * D09 wave 5 (consent.revoked-scope.v1): should the vault block sharing LAB_RESULTS for these linked subs?
 * Fail closed through the contract helper: owner down, malformed answer or throw => blocked;
 * more than subsMax accounts => blocked (never truncated); no accounts => nothing to revoke (not blocked).
 */
export function vaultSharingBlocked(read: ConsentScopeRead, subs: string[]): Promise<boolean> {
  return readConsentRevokedFailClosed(read, { subs, scope: 'LAB_RESULTS' });
}
