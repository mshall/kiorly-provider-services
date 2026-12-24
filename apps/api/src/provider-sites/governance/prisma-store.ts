import { createHash } from 'node:crypto';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { Affiliation, RightRule } from './rules-core';
import { GovernanceConflictError, type GovernanceStore } from './store.port';

/** Over the shared KvState table (the primary key decides every insert race), so no migration is needed. Key parts are hashed: no id can collide or act as a wildcard. */
const h = (v: string | null): string => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 40);
const rightsPrefix = (org: string) => `site-gov:right:${h(org)}:`;
const affPrefix = (org: string) => `site-gov:affiliation:${h(org)}:`;

export class PrismaGovernanceStore implements GovernanceStore {
  constructor(private readonly db: PrismaService) {}
  private async list<T extends { organizationId: string }>(prefix: string, org: string): Promise<T[]> {
    const rows = await this.db.kvState.findMany({ where: { key: { startsWith: prefix } }, orderBy: { key: 'asc' } });
    return rows.map((r) => r.value as unknown as T).filter((v) => v.organizationId === org);
  }
  async listRights(org: string) { return this.list<RightRule>(rightsPrefix(org), org); }
  async putRight(r: RightRule) {
    const key = `${rightsPrefix(r.organizationId)}${h(r.branchId)}:${h(r.sub)}`;
    await this.db.kvState.upsert({ where: { key }, create: { key, value: r as never }, update: { value: r as never } });
  }
  async removeRight(org: string, branchId: string | null, sub: string | null) { return (await this.db.kvState.deleteMany({ where: { key: `${rightsPrefix(org)}${h(branchId)}:${h(sub)}` } })).count > 0; }
  async listAffiliations(org: string) { return this.list<Affiliation>(affPrefix(org), org); }
  async saveAffiliation(a: Affiliation, expected: number | null) {
    const key = `${affPrefix(a.organizationId)}${h(a.branchId)}:${h(a.ref)}`;
    if (expected === null) {
      try { await this.db.kvState.create({ data: { key, value: a as never } }); }
      catch (e) { if ((e as { code?: string } | null)?.code === 'P2002') throw new GovernanceConflictError(); throw e; }
      return;
    }
    const n = await this.db.kvState.updateMany({ where: { key, value: { path: ['version'], equals: expected } }, data: { value: a as never } });
    if (n.count !== 1) throw new GovernanceConflictError();
  }
}
