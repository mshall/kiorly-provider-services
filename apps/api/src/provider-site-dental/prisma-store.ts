import type { Prisma } from '@kiorly/prisma-client';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { JourneyState } from '../provider-sites/provider-sites-public';
import type { MediaAsset } from './dental-site-core';
import { DentalStoreConflict, type DentalSiteStore, type PurgeJob, type SiteRequestRecord, type StoredQuote } from './dental-site.ports';

const isUnique = (e: unknown): boolean => (e as { code?: string } | null)?.code === 'P2002';
const dt = (s: string | null | undefined): Date | null => (s ? new Date(s) : null);
const iso = (x: Date | null): string | null => (x ? x.toISOString() : null);
const TERMINAL = ['DECLINED', 'EXPIRED', 'CANCELLED'];
const isOpen = (j: JourneyState): boolean => !TERMINAL.includes(j.request) && j.fulfillment !== 'COMPLETED';

const toQuote = (r: any): StoredQuote => ({
  quoteId: r.quoteId, siteId: r.siteId, organizationId: r.organizationId, branchId: r.branchId, actorKey: r.actorKey, kind: r.kind, serviceRef: r.serviceRef, targetBranchId: r.targetBranchId, clinicianId: r.clinicianId, chairId: r.chairId,
  equipmentIds: r.equipmentIds, startsAt: iso(r.startsAt), endsAt: iso(r.endsAt), durationMinutes: r.durationMinutes, totalMinor: r.totalMinor, depositMinor: r.depositMinor, currency: r.currency, acceptMode: r.acceptMode,
  cancellationCutoffHours: r.cancellationCutoffHours, validUntil: r.validUntil.toISOString(), createdAt: r.createdAt.toISOString(),
});
const toRec = (r: any): SiteRequestRecord => ({
  requestId: r.requestId, siteId: r.siteId, organizationId: r.organizationId, branchId: r.branchId, correlationId: r.correlationId, requestKey: r.requestKey, quoteId: r.quoteId, kind: r.kind, serviceRef: r.serviceRef,
  targetBranchId: r.targetBranchId, appointmentRef: r.appointmentRef, triageRef: r.triageRef, clinicianId: r.clinicianId, startsAt: iso(r.startsAt), endsAt: iso(r.endsAt), ownerKey: r.ownerKey, ownerKind: r.ownerKind === 'GUEST' ? 'GUEST' : 'PASSPORT',
  contactPhoneHash: r.contactPhoneHash, journey: r.journey as JourneyState, acceptMode: r.acceptMode === 'REQUEST' ? 'REQUEST' : 'INSTANT', channel: r.channel, commercialSource: r.commercialSource, depositMinor: r.depositMinor, currency: r.currency,
  depositRetainedMinor: r.depositRetainedMinor, cancellationCutoffHours: r.cancellationCutoffHours, version: r.version, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
});
const toAsset = (r: any): MediaAsset => ({
  assetId: r.assetId, organizationId: r.organizationId, branchId: r.branchId, kind: r.kind, subjectRef: r.subjectRef, contentHash: r.contentHash, reviewState: r.reviewState, reviewedHash: r.reviewedHash, reviewedBy: r.reviewedBy, reviewedAt: iso(r.reviewedAt),
  rights: { consentKind: r.consentKind, consentId: r.consentId, grantedAt: iso(r.grantedAt), expiresAt: iso(r.expiresAt), withdrawnAt: iso(r.withdrawnAt) }, derivatives: r.derivatives as MediaAsset['derivatives'], version: r.version,
});
const toPurge = (r: any): PurgeJob => ({ purgeId: r.purgeId, assetId: r.assetId, organizationId: r.organizationId, tags: r.tags, derivativeIds: r.derivativeIds, state: r.state === 'DONE' ? 'DONE' : 'PENDING', attempts: r.attempts, createdAt: r.createdAt.toISOString(), doneAt: iso(r.doneAt) });

/** Unique indexes decide the races: (siteId, requestKey) makes a request idempotent, appointmentRef gives one site record per appointment, `version` is the optimistic lock, assets are keyed by organisation. */
export class PrismaDentalSiteStore implements DentalSiteStore {
  constructor(private readonly db: PrismaService) {}
  async saveQuote(q: StoredQuote) { await this.db.dentalSiteQuote.create({ data: { ...q, startsAt: dt(q.startsAt), endsAt: dt(q.endsAt), validUntil: new Date(q.validUntil), createdAt: new Date(q.createdAt) } }); }
  async getQuote(quoteId: string) { const r = await this.db.dentalSiteQuote.findUnique({ where: { quoteId } }); return r ? toQuote(r) : null; }
  async createRequest(r: SiteRequestRecord) {
    try {
      const row = await this.db.dentalSiteRequest.create({ data: { ...r, startsAt: dt(r.startsAt), endsAt: dt(r.endsAt), journey: r.journey as unknown as Prisma.InputJsonValue, createdAt: new Date(r.createdAt), updatedAt: new Date(r.updatedAt), open: isOpen(r.journey) } });
      return { record: toRec(row), created: true };
    } catch (e) {
      if (!isUnique(e)) throw e;
      const ex = await this.db.dentalSiteRequest.findUnique({ where: { siteId_requestKey: { siteId: r.siteId, requestKey: r.requestKey } } });
      if (ex) return { record: toRec(ex), created: false };
      throw e; // the appointment id collided without the key: a real defect, never hidden
    }
  }
  async getRequest(siteId: string, requestId: string) { const r = await this.db.dentalSiteRequest.findUnique({ where: { requestId } }); return r && r.siteId === siteId ? toRec(r) : null; }
  async findByRequestKey(siteId: string, requestKey: string) { const r = await this.db.dentalSiteRequest.findUnique({ where: { siteId_requestKey: { siteId, requestKey } } }); return r ? toRec(r) : null; }
  async findByAppointment(appointmentRef: string) { const r = await this.db.dentalSiteRequest.findUnique({ where: { appointmentRef } }); return r ? toRec(r) : null; }
  async updateRequest(requestId: string, expectedVersion: number, patch: Partial<Omit<SiteRequestRecord, 'requestId' | 'siteId' | 'version' | 'createdAt'>>) {
    const data: Record<string, unknown> = { ...patch };
    if ('journey' in patch && patch.journey) { data.journey = patch.journey as unknown as Prisma.InputJsonValue; data.open = isOpen(patch.journey); }
    for (const k of ['startsAt', 'endsAt'] as const) if (k in patch) data[k] = dt(patch[k]);
    delete data.updatedAt;
    const n = await this.db.dentalSiteRequest.updateMany({ where: { requestId, version: expectedVersion }, data: { ...data, version: { increment: 1 } } });
    if (n.count === 0) throw new DentalStoreConflict(requestId);
    return toRec(await this.db.dentalSiteRequest.findUniqueOrThrow({ where: { requestId } }));
  }
  async listBySite(siteId: string, limit: number) { return (await this.db.dentalSiteRequest.findMany({ where: { siteId }, orderBy: { createdAt: 'desc' }, take: limit })).map(toRec); }
  async listOpen(limit: number) { return (await this.db.dentalSiteRequest.findMany({ where: { open: true }, orderBy: { updatedAt: 'asc' }, take: limit })).map(toRec); }

  async putAsset(a: MediaAsset) {
    await this.db.dentalSiteMedia.create({ data: { organizationId: a.organizationId, assetId: a.assetId, branchId: a.branchId, kind: a.kind, subjectRef: a.subjectRef, contentHash: a.contentHash, reviewState: a.reviewState, reviewedHash: a.reviewedHash, reviewedBy: a.reviewedBy, reviewedAt: dt(a.reviewedAt), consentKind: a.rights.consentKind, consentId: a.rights.consentId, grantedAt: dt(a.rights.grantedAt), expiresAt: dt(a.rights.expiresAt), withdrawnAt: dt(a.rights.withdrawnAt), derivatives: a.derivatives as unknown as Prisma.InputJsonValue } });
  }
  async getAsset(organizationId: string, assetId: string) { const r = await this.db.dentalSiteMedia.findUnique({ where: { organizationId_assetId: { organizationId, assetId } } }); return r ? toAsset(r) : null; }
  async listAssets(organizationId: string, assetIds?: readonly string[]) { return (await this.db.dentalSiteMedia.findMany({ where: { organizationId, ...(assetIds ? { assetId: { in: [...assetIds] } } : {}) }, take: 1000 })).map(toAsset); }
  async updateAsset(organizationId: string, assetId: string, expectedVersion: number, patch: Partial<Pick<MediaAsset, 'reviewState' | 'reviewedHash' | 'reviewedBy' | 'reviewedAt' | 'rights' | 'derivatives' | 'contentHash'>>) {
    const data: Record<string, unknown> = {};
    for (const k of ['reviewState', 'reviewedHash', 'reviewedBy', 'contentHash'] as const) if (k in patch) data[k] = patch[k];
    if ('reviewedAt' in patch) data.reviewedAt = dt(patch.reviewedAt);
    if (patch.rights) Object.assign(data, { consentKind: patch.rights.consentKind, consentId: patch.rights.consentId, grantedAt: dt(patch.rights.grantedAt), expiresAt: dt(patch.rights.expiresAt), withdrawnAt: dt(patch.rights.withdrawnAt) });
    if (patch.derivatives) data.derivatives = patch.derivatives as unknown as Prisma.InputJsonValue;
    const n = await this.db.dentalSiteMedia.updateMany({ where: { organizationId, assetId, version: expectedVersion }, data: { ...data, version: { increment: 1 } } });
    if (n.count === 0) throw new DentalStoreConflict(assetId);
    return toAsset(await this.db.dentalSiteMedia.findUniqueOrThrow({ where: { organizationId_assetId: { organizationId, assetId } } }));
  }
  async addPurge(j: PurgeJob) { await this.db.dentalSitePurge.create({ data: { ...j, createdAt: new Date(j.createdAt), doneAt: dt(j.doneAt) } }); }
  async listPurges(state: PurgeJob['state'], limit: number) { return (await this.db.dentalSitePurge.findMany({ where: { state }, orderBy: { createdAt: 'asc' }, take: limit })).map(toPurge); }
  async updatePurge(purgeId: string, patch: Partial<Pick<PurgeJob, 'state' | 'attempts' | 'doneAt'>>) { await this.db.dentalSitePurge.update({ where: { purgeId }, data: { ...patch, ...('doneAt' in patch ? { doneAt: dt(patch.doneAt) } : {}) } }); }
}
