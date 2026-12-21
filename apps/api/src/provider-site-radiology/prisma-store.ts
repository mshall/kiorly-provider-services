import { Prisma } from '@kiorly/prisma-client';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { CentreLink, RadiologySiteStore, RecordKind } from './radiology-site.ports';

/** SQL store. Create is insert-if-absent on the unique (kind, scope, key); update is compare-and-set on `version`, so concurrent writers cannot both win. */
export class PrismaRadiologySiteStore implements RadiologySiteStore {
  constructor(private readonly db: PrismaService) {}
  async centreLink(siteId: string): Promise<CentreLink | null> {
    const r = await this.db.radiologySiteCentre.findUnique({ where: { siteId } });
    return r ? { siteId: r.siteId, organizationId: r.organizationId, branchId: r.branchId, facilityId: r.facilityId, mode: r.mode as CentreLink['mode'], active: r.active, linkedBy: r.linkedBy } : null;
  }
  async saveCentreLink(l: CentreLink): Promise<void> {
    await this.db.radiologySiteCentre.upsert({ where: { siteId: l.siteId }, create: { siteId: l.siteId, organizationId: l.organizationId, branchId: l.branchId, facilityId: l.facilityId, mode: l.mode, active: l.active, linkedBy: l.linkedBy }, update: { organizationId: l.organizationId, branchId: l.branchId, facilityId: l.facilityId, mode: l.mode, active: l.active, linkedBy: l.linkedBy } });
  }
  async create<T>(kind: RecordKind, scope: string, key: string, data: T, status?: string): Promise<boolean> {
    try { await this.db.radiologySiteRecord.create({ data: { kind, scope, key, status: status ?? null, data: data as unknown as Prisma.InputJsonValue } }); return true; }
    catch (e) { if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return false; throw e; }
  }
  async read<T>(kind: RecordKind, scope: string, key: string) {
    const r = await this.db.radiologySiteRecord.findUnique({ where: { kind_scope_key: { kind, scope, key } } });
    return r ? { data: r.data as unknown as T, version: r.version } : null;
  }
  async update<T>(kind: RecordKind, scope: string, key: string, data: T, expectedVersion: number, status?: string): Promise<boolean> {
    const r = await this.db.radiologySiteRecord.updateMany({ where: { kind, scope, key, version: expectedVersion }, data: { data: data as unknown as Prisma.InputJsonValue, version: expectedVersion + 1, ...(status !== undefined ? { status } : {}) } });
    return r.count === 1;
  }
  async list<T>(kind: RecordKind, scope: string, f?: { status?: string; keyPrefix?: string; limit?: number }) {
    const rows = await this.db.radiologySiteRecord.findMany({ where: { kind, scope, ...(f?.status ? { status: f.status } : {}), ...(f?.keyPrefix ? { key: { startsWith: f.keyPrefix } } : {}) }, orderBy: { createdAt: 'asc' }, take: f?.limit ?? 200 });
    return rows.map((r) => ({ key: r.key, data: r.data as unknown as T, version: r.version }));
  }
}
