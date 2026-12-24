import type { Affiliation, RightRule } from './rules-core';

export const GovernanceStoreToken = Symbol('SITE_GOVERNANCE_STORE');
export class GovernanceConflictError extends Error { constructor() { super('record changed'); } }

export interface GovernanceStore {
  listRights(organizationId: string): Promise<RightRule[]>;
  putRight(r: RightRule): Promise<void>;
  removeRight(organizationId: string, branchId: string | null, sub: string | null): Promise<boolean>;
  listAffiliations(organizationId: string): Promise<Affiliation[]>;
  /** `expectedVersion` null = the record must not exist yet. Throws GovernanceConflictError when someone else wrote first. */
  saveAffiliation(a: Affiliation, expectedVersion: number | null): Promise<void>;
}

export class MemoryGovernanceStore implements GovernanceStore {
  private rights = new Map<string, RightRule>(); private aff = new Map<string, Affiliation>();
  private k = (...p: Array<string | null>) => JSON.stringify(p);
  async listRights(org: string) { return [...this.rights.values()].filter((r) => r.organizationId === org).map((r) => structuredClone(r)); }
  async putRight(r: RightRule) { this.rights.set(this.k(r.organizationId, r.branchId, r.sub), structuredClone(r)); }
  async removeRight(org: string, branchId: string | null, sub: string | null) { return this.rights.delete(this.k(org, branchId, sub)); }
  async listAffiliations(org: string) { return [...this.aff.values()].filter((a) => a.organizationId === org).map((a) => structuredClone(a)); }
  async saveAffiliation(a: Affiliation, expected: number | null) {
    const key = this.k(a.organizationId, a.branchId, a.ref);
    if ((this.aff.get(key)?.version ?? null) !== expected) throw new GovernanceConflictError();
    this.aff.set(key, structuredClone(a));
  }
}
