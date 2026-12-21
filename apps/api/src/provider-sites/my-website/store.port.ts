import { randomUUID } from 'node:crypto';
import type { SiteRole } from '../revision-core';
import { SITE_ROLES } from '../revision-core';
import type { LaunchRun } from './launch-core';

export interface RoleGrant { siteId: string; sub: string; roles: SiteRole[]; branchIds: string[]; grantedBy: string; updatedAt: string }
export interface SiteSettings { siteId: string; separationOfDuties: boolean; updatedBy: string | null }
export class LaunchConflictError extends Error { constructor() { super('launch run changed'); } }

/** Storage of the workspace's own state (who may do what on a site, the per-site policy, quick-launch timing). Site content and revisions stay in SitesRepo. */
export interface MyWebsiteStore {
  getGrant(siteId: string, sub: string): Promise<RoleGrant | null>;
  listGrants(siteId: string): Promise<RoleGrant[]>;
  putGrant(g: Omit<RoleGrant, 'updatedAt'>): Promise<RoleGrant>;
  removeGrant(siteId: string, sub: string): Promise<boolean>;
  getSettings(siteId: string): Promise<SiteSettings>;
  putSettings(s: { siteId: string; separationOfDuties: boolean; updatedBy: string }): Promise<SiteSettings>;
  insertRun(r: Omit<LaunchRun, 'runId' | 'version'>): Promise<LaunchRun>;
  getRun(runId: string): Promise<LaunchRun | null>;
  /** Applies only if `expectedVersion` is current (LaunchConflictError otherwise). */
  updateRun(runId: string, expectedVersion: number, patch: Partial<Pick<LaunchRun, 'events' | 'state' | 'finishedAt'>>): Promise<LaunchRun>;
  listRuns(siteId: string, limit: number): Promise<LaunchRun[]>;
}
export const cleanRoles = (r: readonly string[]): SiteRole[] => [...new Set(r.filter((x): x is SiteRole => (SITE_ROLES as readonly string[]).includes(x)))];

export class MemoryMyWebsiteStore implements MyWebsiteStore {
  private grants = new Map<string, RoleGrant>(); private settings = new Map<string, SiteSettings>(); private runs = new Map<string, LaunchRun>();
  constructor(private readonly clock: () => Date = () => new Date()) {}
  private k = (siteId: string, sub: string) => `${siteId}|${sub}`;
  async getGrant(siteId: string, sub: string) { const g = this.grants.get(this.k(siteId, sub)); return g ? structuredClone(g) : null; }
  async listGrants(siteId: string) { return [...this.grants.values()].filter((g) => g.siteId === siteId).map((g) => structuredClone(g)); }
  async putGrant(g: Omit<RoleGrant, 'updatedAt'>) { const r: RoleGrant = { ...structuredClone(g), roles: cleanRoles(g.roles), updatedAt: this.clock().toISOString() }; this.grants.set(this.k(g.siteId, g.sub), r); return structuredClone(r); }
  async removeGrant(siteId: string, sub: string) { return this.grants.delete(this.k(siteId, sub)); }
  async getSettings(siteId: string) { return structuredClone(this.settings.get(siteId) ?? { siteId, separationOfDuties: false, updatedBy: null }); }
  async putSettings(s: { siteId: string; separationOfDuties: boolean; updatedBy: string }) { this.settings.set(s.siteId, { ...s }); return { ...s }; }
  async insertRun(r: Omit<LaunchRun, 'runId' | 'version'>) { const x: LaunchRun = { ...structuredClone(r), runId: randomUUID(), version: 1 }; this.runs.set(x.runId, x); return structuredClone(x); }
  async getRun(id: string) { const r = this.runs.get(id); return r ? structuredClone(r) : null; }
  async updateRun(id: string, v: number, patch: Partial<Pick<LaunchRun, 'events' | 'state' | 'finishedAt'>>) {
    const r = this.runs.get(id); if (!r || r.version !== v) throw new LaunchConflictError();
    const n = { ...r, ...structuredClone(patch), version: r.version + 1 }; this.runs.set(id, n); return structuredClone(n);
  }
  async listRuns(siteId: string, limit: number) { return [...this.runs.values()].filter((r) => r.siteId === siteId).sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, limit).map((r) => structuredClone(r)); }
}
