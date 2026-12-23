import type { Prisma } from '@kiorly/prisma-client';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { JourneyState } from '../provider-sites/provider-sites-public';
import { isOpenJourney } from './lab-site-core';
import { LabStoreConflict, type LabSiteOrderRecord, type LabSiteStore, type OriginalDoc, type RequestLine, type RequestState, type ServiceRequestRecord, type StoredQuote } from './lab-site.ports';

const isUnique = (e: unknown): boolean => (e as { code?: string } | null)?.code === 'P2002';
const d = (s: string | null | undefined): Date | null => (s ? new Date(s) : null);
const i = (x: Date | null): string | null => (x ? x.toISOString() : null);
const TERMINAL = ['DECLINED', 'EXPIRED', 'CANCELLED'];
const json = (v: unknown): Prisma.InputJsonValue => v as Prisma.InputJsonValue;

const toQuote = (r: any): StoredQuote => ({
  quoteId: r.quoteId, siteId: r.siteId, organizationId: r.organizationId, branchId: r.branchId, actorKey: r.actorKey, labId: r.labId, codes: r.codes as string[], collectionType: r.collectionType === 'HOME' ? 'HOME' : 'WALK_IN',
  slotStartsAt: r.slotStartsAt.toISOString(), slotEndsAt: r.slotEndsAt.toISOString(), addressHash: r.addressHash, serviceRequestId: r.serviceRequestId, reviewedBy: r.reviewedBy === 'STAFF' ? 'STAFF' : 'LAB_PRICE_LIST',
  lines: r.lines as StoredQuote['lines'], subtotalMinor: r.subtotalMinor, collectionFeeMinor: r.collectionFeeMinor, totalMinor: r.totalMinor, currency: r.currency, validUntil: r.validUntil.toISOString(), createdAt: r.createdAt.toISOString(),
});
const toRequest = (r: any): ServiceRequestRecord => ({
  requestId: r.requestId, siteId: r.siteId, organizationId: r.organizationId, branchId: r.branchId, labId: r.labId, correlationId: r.correlationId, requestKey: r.requestKey, ownerSub: r.ownerSub,
  ownerKind: r.ownerKind === 'GUEST' ? 'GUEST' : 'PASSPORT', guestSessionHash: r.guestSessionHash, source: r.source as ServiceRequestRecord['source'], original: r.original as OriginalDoc, labOrderId: r.labOrderId,
  referrerClinicId: r.referrerClinicId, lines: r.lines as RequestLine[], withheldCount: r.withheldCount, state: r.state as RequestState, reviewedBy: r.reviewedBy, reviewedAt: i(r.reviewedAt), revokedAt: i(r.revokedAt),
  expiresAt: r.expiresAt.toISOString(), version: r.version, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
});
const toOrder = (r: any): LabSiteOrderRecord => ({
  orderId: r.orderId, siteId: r.siteId, organizationId: r.organizationId, branchId: r.branchId, correlationId: r.correlationId, requestKey: r.requestKey, quoteId: r.quoteId, bookingId: r.bookingId, labId: r.labId,
  serviceRequestId: r.serviceRequestId, rebookOf: r.rebookOf, ownerSub: r.ownerSub, ownerKind: r.ownerKind === 'GUEST' ? 'GUEST' : 'PASSPORT', guestSessionHash: r.guestSessionHash, contactPhoneHash: r.contactPhoneHash,
  journey: r.journey as JourneyState, commercialSource: r.commercialSource, labStatus: r.labStatus, specimen: r.specimen as LabSiteOrderRecord['specimen'], hadRelease: r.hadRelease, seenEvents: r.seenEvents as string[],
  claimedAt: i(r.claimedAt), version: r.version, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
});

/**
 * Unique indexes decide the races: (siteId, requestKey) makes a request idempotent, quoteId allows one order per quote, bookingId one site record per booking, the partial index on
 * serviceRequestId allows one order per authorised request, and `version` is the optimistic lock. The original document and its source are written once and are not patchable.
 */
export class PrismaLabSiteStore implements LabSiteStore {
  constructor(private readonly db: PrismaService) {}
  async saveQuote(q: StoredQuote) { await this.db.labSiteQuote.create({ data: { ...q, codes: json(q.codes), lines: json(q.lines), slotStartsAt: new Date(q.slotStartsAt), slotEndsAt: new Date(q.slotEndsAt), validUntil: new Date(q.validUntil), createdAt: new Date(q.createdAt) } }); }
  async getQuote(quoteId: string) { const r = await this.db.labSiteQuote.findUnique({ where: { quoteId } }); return r ? toQuote(r) : null; }

  async createRequest(r: ServiceRequestRecord) {
    try {
      const row = await this.db.labSiteRequest.create({ data: { ...r, source: json(r.source), original: json(r.original), lines: json(r.lines), reviewedAt: d(r.reviewedAt), revokedAt: d(r.revokedAt), expiresAt: new Date(r.expiresAt), createdAt: new Date(r.createdAt), updatedAt: new Date(r.updatedAt) } });
      return { record: toRequest(row), created: true };
    } catch (e) {
      if (!isUnique(e)) throw e;
      const ex = await this.db.labSiteRequest.findUnique({ where: { siteId_requestKey: { siteId: r.siteId, requestKey: r.requestKey } } });
      if (ex) return { record: toRequest(ex), created: false };
      throw e;
    }
  }
  async getRequest(siteId: string, requestId: string) { const r = await this.db.labSiteRequest.findUnique({ where: { requestId } }); return r && r.siteId === siteId ? toRequest(r) : null; }
  async getRequestById(requestId: string) { const r = await this.db.labSiteRequest.findUnique({ where: { requestId } }); return r ? toRequest(r) : null; }
  async findRequestByKey(siteId: string, requestKey: string) { const r = await this.db.labSiteRequest.findUnique({ where: { siteId_requestKey: { siteId, requestKey } } }); return r ? toRequest(r) : null; }
  async updateRequest(requestId: string, expectedVersion: number, patch: Partial<Pick<ServiceRequestRecord, 'lines' | 'state' | 'reviewedBy' | 'reviewedAt' | 'revokedAt'>>) {
    const data: Record<string, unknown> = {};
    if (patch.lines) data.lines = json(patch.lines);
    if (patch.state) data.state = patch.state;
    if ('reviewedBy' in patch) data.reviewedBy = patch.reviewedBy ?? null;
    if ('reviewedAt' in patch) data.reviewedAt = d(patch.reviewedAt);
    if ('revokedAt' in patch) data.revokedAt = d(patch.revokedAt);
    const n = await this.db.labSiteRequest.updateMany({ where: { requestId, version: expectedVersion }, data: { ...data, version: { increment: 1 } } });
    if (n.count === 0) throw new LabStoreConflict(requestId);
    return toRequest(await this.db.labSiteRequest.findUniqueOrThrow({ where: { requestId } }));
  }
  async listRequestsByState(siteId: string, states: RequestState[], limit: number) { return (await this.db.labSiteRequest.findMany({ where: { siteId, state: { in: states } }, orderBy: { createdAt: 'asc' }, take: limit })).map(toRequest); }

  async createOrder(r: LabSiteOrderRecord) {
    try {
      const row = await this.db.labSiteOrder.create({ data: { ...r, journey: json(r.journey), specimen: json(r.specimen), seenEvents: json(r.seenEvents), claimedAt: d(r.claimedAt), createdAt: new Date(r.createdAt), updatedAt: new Date(r.updatedAt), open: isOpenJourney(r.journey), holdsRequest: !TERMINAL.includes(r.journey.request) } });
      return { record: toOrder(row), created: true };
    } catch (e) {
      if (!isUnique(e)) throw e;
      const byKey = await this.db.labSiteOrder.findUnique({ where: { siteId_requestKey: { siteId: r.siteId, requestKey: r.requestKey } } });
      if (byKey) return { record: toOrder(byKey), created: false };
      const byQuote = await this.db.labSiteOrder.findUnique({ where: { quoteId: r.quoteId } });
      if (byQuote) return { record: toOrder(byQuote), created: false };
      const byReq = r.serviceRequestId ? await this.db.labSiteOrder.findFirst({ where: { serviceRequestId: r.serviceRequestId, holdsRequest: true } }) : null;
      if (byReq) return { record: toOrder(byReq), created: false, conflict: 'REQUEST_ALREADY_ORDERED' as const };
      throw e; // the booking id collided without any other key: a real defect, never hidden
    }
  }
  async getOrder(siteId: string, orderId: string) { const r = await this.db.labSiteOrder.findUnique({ where: { orderId } }); return r && r.siteId === siteId ? toOrder(r) : null; }
  async findOrderByKey(siteId: string, requestKey: string) { const r = await this.db.labSiteOrder.findUnique({ where: { siteId_requestKey: { siteId, requestKey } } }); return r ? toOrder(r) : null; }
  async findOrderByBooking(bookingId: string) { const r = await this.db.labSiteOrder.findUnique({ where: { bookingId } }); return r ? toOrder(r) : null; }
  async findOrderByQuote(quoteId: string) { const r = await this.db.labSiteOrder.findUnique({ where: { quoteId } }); return r ? toOrder(r) : null; }
  async updateOrder(orderId: string, expectedVersion: number, patch: Partial<Omit<LabSiteOrderRecord, 'orderId' | 'siteId' | 'version' | 'createdAt'>>) {
    const data: Record<string, unknown> = { ...patch };
    if (patch.journey) { data.journey = json(patch.journey); data.open = isOpenJourney(patch.journey); data.holdsRequest = !TERMINAL.includes(patch.journey.request); }
    if (patch.specimen) data.specimen = json(patch.specimen);
    if (patch.seenEvents) data.seenEvents = json(patch.seenEvents);
    if ('claimedAt' in patch) data.claimedAt = d(patch.claimedAt);
    delete data.updatedAt;
    const n = await this.db.labSiteOrder.updateMany({ where: { orderId, version: expectedVersion }, data: { ...data, version: { increment: 1 } } });
    if (n.count === 0) throw new LabStoreConflict(orderId);
    return toOrder(await this.db.labSiteOrder.findUniqueOrThrow({ where: { orderId } }));
  }
  async listOrdersByOwner(siteId: string, ownerSub: string) { return (await this.db.labSiteOrder.findMany({ where: { siteId, ownerSub }, take: 100 })).map(toOrder); }
  async listOrdersBySite(siteId: string, limit: number) { return (await this.db.labSiteOrder.findMany({ where: { siteId }, orderBy: { createdAt: 'desc' }, take: limit })).map(toOrder); }
  async listOpenOrders(limit: number) { return (await this.db.labSiteOrder.findMany({ where: { open: true }, orderBy: { updatedAt: 'asc' }, take: limit })).map(toOrder); }
}
