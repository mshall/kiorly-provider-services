import { Prisma } from '@kiorly/prisma-client';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { IMMUTABLE_STATES, OPEN_STATES, type LivePointer, type RevisionRecord, type RevisionState } from './revision-core';
import type { SiteModel } from './site-model';
import { PublishKeyReuseError, RevisionConflictError, type SiteEvent, type SitesRepo } from './sites.port';

const isUnique = (e: unknown): e is Prisma.PrismaClientKnownRequestError => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
// Prisma reports the violated index in `meta.target` (engine) or inside `meta.driverAdapterError` (driver adapters): look at the whole meta.
const targetOf = (e: Prisma.PrismaClientKnownRequestError): string => JSON.stringify(e.meta ?? {});
const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
type Row = Awaited<ReturnType<PrismaService['providerSiteRevision']['findFirstOrThrow']>>;
const toRev = (r: Row): RevisionRecord => ({
  revisionId: r.id, siteId: r.siteId, number: r.number, state: r.state as RevisionState, kind: r.kind as RevisionRecord['kind'], rollbackOfNumber: r.rollbackOfNumber, baseNumber: r.baseNumber, schemaVersion: r.schemaVersion,
  model: r.model as unknown as SiteModel, contentHash: r.contentHash, authorSub: r.authorSub, reviewerSub: r.reviewerSub, approvedHash: r.approvedHash, publisherSub: r.publisherSub, publishKey: r.publishKey, note: r.note,
  version: r.version, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(), publishedAt: iso(r.publishedAt),
});
const toLive = (r: { siteId: string; revisionId: string; revisionNumber: number; appliedPublicationVersion: number | null; publishedAt: Date; version: number }): LivePointer => ({ siteId: r.siteId, revisionId: r.revisionId, revisionNumber: r.revisionNumber, appliedPublicationVersion: r.appliedPublicationVersion, publishedAt: r.publishedAt.toISOString(), version: r.version });
const openKey = (siteId: string, s: RevisionState): string | null => (OPEN_STATES.includes(s) ? siteId : null);

export class PrismaSitesRepo implements SitesRepo {
  constructor(private readonly db: PrismaService) {}

  async insertRevision(r: Omit<RevisionRecord, 'number' | 'revisionId' | 'version'>) {
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        return await this.db.$transaction(async (tx) => {
          const max = await tx.providerSiteRevision.aggregate({ where: { siteId: r.siteId }, _max: { number: true } });
          const row = await tx.providerSiteRevision.create({ data: { siteId: r.siteId, number: (max._max.number ?? 0) + 1, state: r.state, kind: r.kind, rollbackOfNumber: r.rollbackOfNumber, baseNumber: r.baseNumber, schemaVersion: r.schemaVersion, model: r.model as unknown as Prisma.InputJsonValue, contentHash: r.contentHash, authorSub: r.authorSub, reviewerSub: r.reviewerSub, approvedHash: r.approvedHash, publisherSub: r.publisherSub, publishKey: r.publishKey, note: r.note, openKey: openKey(r.siteId, r.state) } });
          return toRev(row);
        });
      } catch (e) {
        if (!isUnique(e)) throw e;
        if (targetOf(e).includes('openKey')) throw new RevisionConflictError('open-draft');
        if (attempt === 5) throw e; // number race lost repeatedly
      }
    }
    throw new Error('unreachable');
  }
  async getRevision(id: string) { const r = await this.db.providerSiteRevision.findUnique({ where: { id } }); return r ? toRev(r) : null; }
  async getRevisionByNumber(siteId: string, number: number) { const r = await this.db.providerSiteRevision.findUnique({ where: { siteId_number: { siteId, number } } }); return r ? toRev(r) : null; }
  async getOpenRevision(siteId: string) { const r = await this.db.providerSiteRevision.findUnique({ where: { openKey: siteId } }); return r ? toRev(r) : null; }
  async listRevisions(siteId: string, limit: number) { return (await this.db.providerSiteRevision.findMany({ where: { siteId }, orderBy: { number: 'desc' }, take: limit })).map(toRev); }
  async updateRevision(id: string, expectedVersion: number, patch: Partial<RevisionRecord>) {
    const cur = await this.db.providerSiteRevision.findUnique({ where: { id } }); if (!cur) throw new Error('revision not found');
    const state = (patch.state ?? cur.state) as RevisionState;
    if (IMMUTABLE_STATES.includes(cur.state as RevisionState) && (patch.model !== undefined || patch.contentHash !== undefined)) throw new RevisionConflictError('immutable');
    try {
      const n = await this.db.providerSiteRevision.updateMany({ where: { id, version: expectedVersion }, data: { ...(patch.state !== undefined && { state: patch.state }), ...(patch.model !== undefined && { model: patch.model as unknown as Prisma.InputJsonValue }), ...(patch.contentHash !== undefined && { contentHash: patch.contentHash }), ...(patch.reviewerSub !== undefined && { reviewerSub: patch.reviewerSub }), ...(patch.approvedHash !== undefined && { approvedHash: patch.approvedHash }), ...(patch.note !== undefined && { note: patch.note }), ...(patch.baseNumber !== undefined && { baseNumber: patch.baseNumber }), openKey: openKey(cur.siteId, state), version: { increment: 1 } } });
      if (n.count === 0) throw new RevisionConflictError(id);
    } catch (e) { if (isUnique(e) && targetOf(e).includes('openKey')) throw new RevisionConflictError('open-draft'); throw e; }
    return toRev(await this.db.providerSiteRevision.findUniqueOrThrow({ where: { id } }));
  }
  async getLive(siteId: string) { const r = await this.db.providerSiteLive.findUnique({ where: { siteId } }); return r ? toLive(r) : null; }
  async commitPublish(a: Parameters<SitesRepo['commitPublish']>[0]) {
    try {
      return await this.db.$transaction(async (tx) => {
        const live = await tx.providerSiteLive.findUnique({ where: { siteId: a.siteId } });
        if ((live?.version ?? null) !== a.expectedLiveVersion) throw new RevisionConflictError('live');
        const now = new Date(a.now);
        const n = await tx.providerSiteRevision.updateMany({ where: { id: a.revisionId, siteId: a.siteId, version: a.expectedRevisionVersion }, data: { state: 'PUBLISHED', openKey: null, publisherSub: a.publisherSub, publishKey: a.publishKey, publishedAt: now, version: { increment: 1 } } });
        if (n.count === 0) throw new RevisionConflictError(a.revisionId);
        let superseded: string | null = null;
        if (live) { await tx.providerSiteRevision.updateMany({ where: { id: live.revisionId }, data: { state: 'SUPERSEDED', version: { increment: 1 } } }); superseded = live.revisionId; }
        const rev = await tx.providerSiteRevision.findUniqueOrThrow({ where: { id: a.revisionId } });
        let pointer;
        if (live) {
          const u = await tx.providerSiteLive.updateMany({ where: { siteId: a.siteId, version: live.version }, data: { revisionId: rev.id, revisionNumber: rev.number, appliedPublicationVersion: null, publishedAt: now, version: { increment: 1 } } });
          if (u.count === 0) throw new RevisionConflictError('live');
          pointer = await tx.providerSiteLive.findUniqueOrThrow({ where: { siteId: a.siteId } });
        } else pointer = await tx.providerSiteLive.create({ data: { siteId: a.siteId, revisionId: rev.id, revisionNumber: rev.number, publishedAt: now } });
        return { revision: toRev(rev), live: toLive(pointer), superseded };
      });
    } catch (e) {
      if (isUnique(e)) { if (targetOf(e).includes('publishKey')) throw new PublishKeyReuseError(a.publishKey); throw new RevisionConflictError('live'); }
      throw e;
    }
  }
  async clearLive(a: { siteId: string; expectedLiveVersion: number }) {
    return this.db.$transaction(async (tx) => {
      const live = await tx.providerSiteLive.findUnique({ where: { siteId: a.siteId } });
      if (!live || live.version !== a.expectedLiveVersion) throw new RevisionConflictError('live');
      const d = await tx.providerSiteLive.deleteMany({ where: { siteId: a.siteId, version: a.expectedLiveVersion } });
      if (d.count === 0) throw new RevisionConflictError('live');
      await tx.providerSiteRevision.updateMany({ where: { id: live.revisionId }, data: { state: 'WITHDRAWN', version: { increment: 1 } } });
      return { withdrawn: live.revisionId };
    });
  }
  async markRegistryApplied(siteId: string, revisionId: string, v: number) { await this.db.providerSiteLive.updateMany({ where: { siteId, revisionId }, data: { appliedPublicationVersion: v } }); }
  async listUnapplied(limit: number) { return (await this.db.providerSiteLive.findMany({ where: { appliedPublicationVersion: null }, take: limit, orderBy: { publishedAt: 'asc' } })).map(toLive); }
  async addEvent(e: SiteEvent) { await this.db.providerSiteEvent.create({ data: { siteId: e.siteId, revisionId: e.revisionId ?? null, event: e.event, actor: e.actor, detail: (e.detail ?? undefined) as Prisma.InputJsonValue | undefined } }); }
  async listEvents(siteId: string, limit: number) {
    return (await this.db.providerSiteEvent.findMany({ where: { siteId, NOT: [{ event: { startsWith: 'measure.' } }, { event: { startsWith: 'request.' } }] }, orderBy: { createdAt: 'desc' }, take: limit })).map((r) => ({ siteId: r.siteId, revisionId: r.revisionId, event: r.event, actor: r.actor, detail: (r.detail as Record<string, unknown> | null) ?? null, createdAt: r.createdAt.toISOString() }));
  }
}
