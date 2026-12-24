import { effectiveAffiliation } from './rules-core';
import type { GovernanceStore } from './store.port';

export const PractitionerGateToken = Symbol('SITE_PRACTITIONER_GATE');
type Scope = { organizationId: string; branchId: string | null };
/** The one question every public surface asks: which of these practitioners may be shown as linked to this organisation (or branch) right now? Read fresh each time. */
export interface PractitionerGate { approved(site: Scope, refs: readonly string[]): Promise<ReadonlySet<string>> }
export const denyPractitioners: PractitionerGate = { approved: async () => new Set() };

export class StorePractitionerGate implements PractitionerGate {
  constructor(private readonly store: GovernanceStore) {}
  async approved(site: Scope, refs: readonly string[]): Promise<ReadonlySet<string>> {
    if (!refs.length) return new Set();
    const all = await this.store.listAffiliations(site.organizationId);
    return new Set(refs.filter((r) => effectiveAffiliation(all, r, site)?.status === 'APPROVED'));
  }
}
