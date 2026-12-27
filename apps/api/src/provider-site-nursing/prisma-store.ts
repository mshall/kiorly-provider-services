import type { Prisma } from '@kiorly/prisma-client';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { JourneyState } from '../provider-sites/provider-sites-public';
import { isHolding, type CareNeed, type Eligibility, type StaffRecord, type VisitRecord, type VisitState } from './nursing-site-core';
import { NursingStoreConflict, type ClaimResult, type EventRecord, type NursingSiteStore, type RequestRecord, type StoredQuote } from './nursing-site.ports';

const isUnique = (e: unknown): boolean => (e as { code?: string } | null)?.code === 'P2002';
const d = (s: string | null | undefined): Date | null => (s ? new Date(s) : null);
const i = (x: Date | null): string | null => (x ? x.toISOString() : null);

const toQuote = (r: any): StoredQuote => ({
  quoteId: r.quoteId, siteId: r.siteId, organizationId: r.organizationId, branchId: r.branchId, actorKey: r.actorKey, providerId: r.providerId, clinicId: r.clinicId, serviceKind: r.serviceKind === 'PACKAGE' ? 'PACKAGE' : 'SERVICE',
  serviceRef: r.serviceRef, typeId: r.typeId, district: r.district, visits: r.visits, perWeek: r.perWeek, durationMinutes: r.durationMinutes, perVisitServiceMinor: r.perVisitServiceMinor,
  serviceTotalMinor: r.serviceTotalMinor, travelTotalMinor: r.travelTotalMinor, totalMinor: r.totalMinor, currency: r.currency, validUntil: r.validUntil.toISOString(), createdAt: r.createdAt.toISOString(),
});
const toRequest = (r: any): RequestRecord => ({
  requestId: r.requestId, siteId: r.siteId, organizationId: r.organizationId, branchId: r.branchId, correlationId: r.correlationId, requestKey: r.requestKey, quoteId: r.quoteId, providerId: r.providerId, clinicId: r.clinicId,
  serviceKind: r.serviceKind === 'PACKAGE' ? 'PACKAGE' : 'SERVICE', serviceRef: r.serviceRef, typeId: r.typeId, district: r.district, careNeed: r.careNeed as CareNeed, requesterSub: r.requesterSub,
  requesterKind: r.requesterKind === 'FAMILY' ? 'FAMILY' : r.requesterKind === 'GUEST' ? 'GUEST' : 'SELF', subjectSub: r.subjectSub, subjectKey: r.subjectKey, guestSessionHash: r.guestSessionHash, contactPhoneHash: r.contactPhoneHash,
  preferredFrom: r.preferredFrom.toISOString(), preferredTo: r.preferredTo.toISOString(), durationMinutes: r.durationMinutes, visitsTotal: r.visitsTotal, perWeek: r.perWeek,
  addressState: r.addressState === 'SECURE_REF' ? 'SECURE_REF' : 'NOT_PROVIDED', addressRef: r.addressRef, eligibility: r.eligibility as Eligibility, eligibilityReason: r.eligibilityReason, scheduleConfirmedAt: i(r.scheduleConfirmedAt),
  journey: r.journey as JourneyState, channel: r.channel, commercialSource: r.commercialSource, quotedPerVisitMinor: r.quotedPerVisitMinor, quotedServiceMinor: r.quotedServiceMinor, quotedTravelMinor: r.quotedTravelMinor,
  quotedTotalMinor: r.quotedTotalMinor, currency: r.currency, paymentRef: r.paymentRef, paidMinor: r.paidMinor, refundedMinor: r.refundedMinor, claimedAt: i(r.claimedAt), open: r.open, version: r.version,
  createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
});
const toStaff = (r: any): StaffRecord => ({
  staffId: r.staffId, providerId: r.providerId, siteScope: r.siteScope, active: r.active, publicFirstName: r.publicFirstName, credential: { kind: r.credentialKind, verified: r.credentialVerified, validUntil: r.credentialValidUntil.toISOString() },
  districts: r.districts, weekly: r.weekly as StaffRecord['weekly'], tzOffsetMinutes: r.tzOffsetMinutes, travelBufferMinutes: r.travelBufferMinutes, leaves: r.leaves as StaffRecord['leaves'], version: r.version,
});
const toVisit = (r: any): VisitRecord => ({
  visitId: r.visitId, requestId: r.requestId, siteId: r.siteId, organizationId: r.organizationId, branchId: r.branchId, providerId: r.providerId, seq: r.seq, staffId: r.staffId, startsAt: r.startsAt.toISOString(), endsAt: r.endsAt.toISOString(),
  blockFrom: r.blockFrom.toISOString(), blockTo: r.blockTo.toISOString(), status: r.status as VisitState, replacedFrom: r.replacedFrom, assignKey: r.assignKey, completionKey: r.completionKey, completedAt: i(r.completedAt),
  actualStartedAt: i(r.actualStartedAt), shiftMinutes: r.shiftMinutes, endKind: r.endKind as VisitRecord['endKind'], consumed: r.consumed, handover: (r.handover ?? null) as VisitRecord['handover'], version: r.version,
  createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
});

/**
 * Unique indexes and a per-staff advisory lock decide the races: (siteId, requestKey) makes a request idempotent, (siteId, assignKey) makes an assignment idempotent, the claim transaction
 * serialises every assignment of one staff member so two dispatchers can never double-book, and `version` is the optimistic lock everywhere else.
 */
export class PrismaNursingSiteStore implements NursingSiteStore {
  constructor(private readonly db: PrismaService) {}
  async saveQuote(q: StoredQuote) { await this.db.nursingSiteQuote.create({ data: { ...q, validUntil: new Date(q.validUntil), createdAt: new Date(q.createdAt) } }); }
  async getQuote(quoteId: string) { const r = await this.db.nursingSiteQuote.findUnique({ where: { quoteId } }); return r ? toQuote(r) : null; }
  async createRequest(r: RequestRecord) {
    try {
      const row = await this.db.nursingSiteRequest.create({ data: { ...r, preferredFrom: new Date(r.preferredFrom), preferredTo: new Date(r.preferredTo), scheduleConfirmedAt: d(r.scheduleConfirmedAt), claimedAt: d(r.claimedAt), journey: r.journey as unknown as Prisma.InputJsonValue, createdAt: new Date(r.createdAt), updatedAt: new Date(r.updatedAt) } });
      return { record: toRequest(row), created: true };
    } catch (e) {
      if (!isUnique(e)) throw e;
      const ex = await this.db.nursingSiteRequest.findUnique({ where: { siteId_requestKey: { siteId: r.siteId, requestKey: r.requestKey } } });
      if (ex) return { record: toRequest(ex), created: false };
      throw e;
    }
  }
  async getRequest(siteId: string, requestId: string) { const r = await this.db.nursingSiteRequest.findUnique({ where: { requestId } }); return r && r.siteId === siteId ? toRequest(r) : null; }
  async findByRequestKey(siteId: string, requestKey: string) { const r = await this.db.nursingSiteRequest.findUnique({ where: { siteId_requestKey: { siteId, requestKey } } }); return r ? toRequest(r) : null; }
  async updateRequest(requestId: string, expectedVersion: number, patch: Partial<Omit<RequestRecord, 'requestId' | 'siteId' | 'version' | 'createdAt'>>) {
    const data: Record<string, unknown> = { ...patch };
    if (patch.journey) data.journey = patch.journey as unknown as Prisma.InputJsonValue;
    for (const k of ['preferredFrom', 'preferredTo', 'scheduleConfirmedAt', 'claimedAt'] as const) if (k in patch) data[k] = d(patch[k] as string | null | undefined);
    delete data.updatedAt;
    const n = await this.db.nursingSiteRequest.updateMany({ where: { requestId, version: expectedVersion }, data: { ...data, version: { increment: 1 } } });
    if (n.count === 0) throw new NursingStoreConflict(requestId);
    return toRequest(await this.db.nursingSiteRequest.findUniqueOrThrow({ where: { requestId } }));
  }
  async listRequestsByOwner(siteId: string, requesterSub: string) { return (await this.db.nursingSiteRequest.findMany({ where: { siteId, requesterSub }, take: 100 })).map(toRequest); }
  async listOpenRequests(siteId: string, limit: number) { return (await this.db.nursingSiteRequest.findMany({ where: { siteId, open: true }, orderBy: { createdAt: 'asc' }, take: limit })).map(toRequest); }
  async listSiteRequests(siteId: string, limit: number) { return (await this.db.nursingSiteRequest.findMany({ where: { siteId }, orderBy: { createdAt: 'desc' }, take: limit })).map(toRequest); }
  async listOpenRequestsAll(limit: number) { return (await this.db.nursingSiteRequest.findMany({ where: { open: true }, orderBy: { updatedAt: 'asc' }, take: limit })).map(toRequest); }

  async upsertStaff(s: StaffRecord) {
    const data = { siteScope: s.siteScope, active: s.active, publicFirstName: s.publicFirstName, credentialKind: s.credential.kind, credentialVerified: s.credential.verified, credentialValidUntil: new Date(s.credential.validUntil), districts: s.districts, weekly: s.weekly as unknown as Prisma.InputJsonValue, tzOffsetMinutes: s.tzOffsetMinutes, travelBufferMinutes: s.travelBufferMinutes, leaves: s.leaves as unknown as Prisma.InputJsonValue, version: s.version };
    return toStaff(await this.db.nursingSiteStaff.upsert({ where: { providerId_staffId: { providerId: s.providerId, staffId: s.staffId } }, create: { providerId: s.providerId, staffId: s.staffId, ...data }, update: data }));
  }
  async getStaff(providerId: string, staffId: string) { const r = await this.db.nursingSiteStaff.findUnique({ where: { providerId_staffId: { providerId, staffId } } }); return r ? toStaff(r) : null; }
  async listStaff(providerIds: readonly string[]) { return (await this.db.nursingSiteStaff.findMany({ where: { providerId: { in: [...providerIds] } }, take: 500 })).map(toStaff); }

  async claimVisit(v: VisitRecord, opts: { replacing?: string } = {}): Promise<ClaimResult> {
    return this.db.$transaction(async (tx) => {
      // One lock per staff member and one per request sequence: assignments of the same person (or of the same visit) run one after the other.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`nursing-staff:${v.staffId}`}))`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`nursing-seq:${v.requestId}:${v.seq}`}))`;
      const again = await tx.nursingSiteVisit.findUnique({ where: { siteId_assignKey: { siteId: v.siteId, assignKey: v.assignKey } } });
      if (again) return { ok: true, visit: toVisit(again) } as ClaimResult;
      const seqClash = await tx.nursingSiteVisit.findFirst({ where: { requestId: v.requestId, seq: v.seq, OR: [{ holding: true }, { consumed: true }], ...(opts.replacing ? { visitId: { not: opts.replacing } } : {}) }, select: { visitId: true } });
      if (seqClash) return { ok: false, reason: 'SEQ_ALREADY_ASSIGNED', conflictingVisitId: seqClash.visitId } as ClaimResult;
      const clash = await tx.nursingSiteVisit.findFirst({ where: { staffId: v.staffId, holding: true, blockFrom: { lt: new Date(v.blockTo) }, blockTo: { gt: new Date(v.blockFrom) }, ...(opts.replacing ? { visitId: { not: opts.replacing } } : {}) }, select: { visitId: true } });
      if (clash) return { ok: false, reason: 'STAFF_CONFLICT', conflictingVisitId: clash.visitId } as ClaimResult;
      const row = await tx.nursingSiteVisit.create({ data: { ...v, startsAt: new Date(v.startsAt), endsAt: new Date(v.endsAt), blockFrom: new Date(v.blockFrom), blockTo: new Date(v.blockTo), completedAt: d(v.completedAt), actualStartedAt: d(v.actualStartedAt), handover: (v.handover ?? undefined) as Prisma.InputJsonValue | undefined, createdAt: new Date(v.createdAt), updatedAt: new Date(v.updatedAt), holding: isHolding(v.status) } });
      return { ok: true, visit: toVisit(row) } as ClaimResult;
    }, { timeout: 15_000 });
  }
  async getVisit(siteId: string, visitId: string) { const r = await this.db.nursingSiteVisit.findUnique({ where: { visitId } }); return r && r.siteId === siteId ? toVisit(r) : null; }
  async findVisitByAssignKey(siteId: string, assignKey: string) { const r = await this.db.nursingSiteVisit.findUnique({ where: { siteId_assignKey: { siteId, assignKey } } }); return r ? toVisit(r) : null; }
  async updateVisit(visitId: string, expectedVersion: number, patch: Partial<Omit<VisitRecord, 'visitId' | 'siteId' | 'requestId' | 'version' | 'createdAt'>>) {
    const data: Record<string, unknown> = { ...patch };
    if (patch.status) data.holding = isHolding(patch.status);
    for (const k of ['completedAt', 'actualStartedAt'] as const) if (k in patch) data[k] = d(patch[k] as string | null | undefined);
    for (const k of ['startsAt', 'endsAt', 'blockFrom', 'blockTo'] as const) if (k in patch && patch[k]) data[k] = new Date(patch[k] as string);
    if ('handover' in patch) data.handover = (patch.handover ?? undefined) as Prisma.InputJsonValue | undefined;
    delete data.updatedAt;
    const n = await this.db.nursingSiteVisit.updateMany({ where: { visitId, version: expectedVersion }, data: { ...data, version: { increment: 1 } } });
    if (n.count === 0) throw new NursingStoreConflict(visitId);
    return toVisit(await this.db.nursingSiteVisit.findUniqueOrThrow({ where: { visitId } }));
  }
  async listVisits(siteId: string, requestId: string) { return (await this.db.nursingSiteVisit.findMany({ where: { siteId, requestId }, orderBy: [{ seq: 'asc' }, { createdAt: 'asc' }], take: 400 })).map(toVisit); }
  async listHoldingVisitsOfStaff(staffId: string, from: string, to: string) { return (await this.db.nursingSiteVisit.findMany({ where: { staffId, holding: true, blockFrom: { lt: new Date(to) }, blockTo: { gt: new Date(from) } }, take: 500 })).map(toVisit); }
  async listHoldingVisitsOfProviders(providerIds: readonly string[], from: string, to: string) { return (await this.db.nursingSiteVisit.findMany({ where: { providerId: { in: [...providerIds] }, holding: true, blockFrom: { lt: new Date(to) }, blockTo: { gt: new Date(from) } }, take: 2000 })).map(toVisit); }

  async appendEvent(e: EventRecord) {
    try { await this.db.nursingSiteEvent.create({ data: { ...e, at: new Date(e.at), data: e.data as Prisma.InputJsonValue } }); return true; } catch (err) { if (isUnique(err)) return false; throw err; }
  }
  async listEvents(siteId: string, requestId: string) { return (await this.db.nursingSiteEvent.findMany({ where: { siteId, requestId }, orderBy: { at: 'asc' }, take: 1000 })).map((r) => ({ eventKey: r.eventKey, siteId: r.siteId, requestId: r.requestId, visitId: r.visitId, kind: r.kind, actorRef: r.actorRef, data: r.data as Record<string, unknown>, at: r.at.toISOString() })); }
}
