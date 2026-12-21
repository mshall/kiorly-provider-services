import { Prisma } from '@kiorly/prisma-client';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { LaunchRun, Cohort, LaunchEvent } from './launch-core';
import { cleanRoles, LaunchConflictError, type MyWebsiteStore, type RoleGrant, type SiteSettings } from './store.port';

type GrantRow = { siteId: string; sub: string; roles: string[]; branchIds: string[]; grantedBy: string; updatedAt: Date };
const toGrant = (r: GrantRow): RoleGrant => ({ siteId: r.siteId, sub: r.sub, roles: cleanRoles(r.roles), branchIds: r.branchIds, grantedBy: r.grantedBy, updatedAt: r.updatedAt.toISOString() });
type RunRow = { id: string; siteId: string; organizationId: string; actorSub: string; product: string; cohort: string; state: string; startedAt: Date; finishedAt: Date | null; events: Prisma.JsonValue; version: number };
const toRun = (r: RunRow): LaunchRun => ({ runId: r.id, siteId: r.siteId, organizationId: r.organizationId, actorSub: r.actorSub, product: r.product, cohort: r.cohort as Cohort, state: r.state as LaunchRun['state'], startedAt: r.startedAt.toISOString(), finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null, events: r.events as unknown as LaunchEvent[], version: r.version });

export class PrismaMyWebsiteStore implements MyWebsiteStore {
  constructor(private readonly db: PrismaService) {}
  async getGrant(siteId: string, sub: string) { const r = await this.db.providerSiteRoleGrant.findUnique({ where: { siteId_sub: { siteId, sub } } }); return r ? toGrant(r) : null; }
  async listGrants(siteId: string) { return (await this.db.providerSiteRoleGrant.findMany({ where: { siteId }, orderBy: { createdAt: 'asc' } })).map(toGrant); }
  async putGrant(g: Omit<RoleGrant, 'updatedAt'>) { const roles = cleanRoles(g.roles); return toGrant(await this.db.providerSiteRoleGrant.upsert({ where: { siteId_sub: { siteId: g.siteId, sub: g.sub } }, create: { siteId: g.siteId, sub: g.sub, roles, branchIds: g.branchIds, grantedBy: g.grantedBy }, update: { roles, branchIds: g.branchIds, grantedBy: g.grantedBy } })); }
  async removeGrant(siteId: string, sub: string) { const r = await this.db.providerSiteRoleGrant.deleteMany({ where: { siteId, sub } }); return r.count > 0; }
  async getSettings(siteId: string): Promise<SiteSettings> { const r = await this.db.providerSiteSetting.findUnique({ where: { siteId } }); return { siteId, separationOfDuties: r?.separationOfDuties ?? false, updatedBy: r?.updatedBy ?? null }; }
  async putSettings(s: { siteId: string; separationOfDuties: boolean; updatedBy: string }) { const r = await this.db.providerSiteSetting.upsert({ where: { siteId: s.siteId }, create: s, update: { separationOfDuties: s.separationOfDuties, updatedBy: s.updatedBy } }); return { siteId: r.siteId, separationOfDuties: r.separationOfDuties, updatedBy: r.updatedBy }; }
  async insertRun(r: Omit<LaunchRun, 'runId' | 'version'>) { return toRun(await this.db.providerSiteLaunchRun.create({ data: { siteId: r.siteId, organizationId: r.organizationId, actorSub: r.actorSub, product: r.product, cohort: r.cohort, state: r.state, startedAt: new Date(r.startedAt), finishedAt: r.finishedAt ? new Date(r.finishedAt) : null, events: r.events as unknown as Prisma.InputJsonValue } })); }
  async getRun(runId: string) { const r = await this.db.providerSiteLaunchRun.findUnique({ where: { id: runId } }); return r ? toRun(r) : null; }
  async updateRun(runId: string, expectedVersion: number, patch: Partial<Pick<LaunchRun, 'events' | 'state' | 'finishedAt'>>) {
    const res = await this.db.providerSiteLaunchRun.updateMany({ where: { id: runId, version: expectedVersion }, data: { ...(patch.events ? { events: patch.events as unknown as Prisma.InputJsonValue } : {}), ...(patch.state ? { state: patch.state } : {}), ...(patch.finishedAt !== undefined ? { finishedAt: patch.finishedAt ? new Date(patch.finishedAt) : null } : {}), version: { increment: 1 } } });
    if (res.count !== 1) throw new LaunchConflictError();
    return toRun((await this.db.providerSiteLaunchRun.findUniqueOrThrow({ where: { id: runId } })));
  }
  async listRuns(siteId: string, limit: number) { return (await this.db.providerSiteLaunchRun.findMany({ where: { siteId }, orderBy: { startedAt: 'desc' }, take: limit })).map(toRun); }
}
