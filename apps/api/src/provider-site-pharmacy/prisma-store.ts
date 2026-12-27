import type { Prisma } from '@kiorly/prisma-client';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { JourneyState } from '../provider-sites/provider-sites-public';
import { isOpenJourney, type PricedLine, type RxItemInput, type Stage } from './pharmacy-site-core';
import { PharmacyStoreConflict, type PharmacySiteStore, type SiteOrderRecord, type StoredQuote } from './pharmacy-site.ports';

const isUnique = (e: unknown): boolean => (e as { code?: string } | null)?.code === 'P2002';
const d = (s: string | null | undefined): Date | null => (s ? new Date(s) : null);
const i = (x: Date | null): string | null => (x ? x.toISOString() : null);

const toQuote = (r: any): StoredQuote => ({
  quoteId: r.quoteId, siteId: r.siteId, organizationId: r.organizationId, branchId: r.branchId, actorKey: r.actorKey, path: r.path === 'RX' ? 'RX' : 'CART', pharmacyBranchId: r.pharmacyBranchId,
  method: r.method === 'DELIVERY' ? 'DELIVERY' : 'PICKUP', areaRef: r.areaRef, scheduledFor: i(r.scheduledFor), lines: r.lines as PricedLine[], rxItems: (r.rxItems as RxItemInput[] | null) ?? null,
  subtotalMinor: r.subtotalMinor, feeMinor: r.feeMinor, totalMinor: r.totalMinor, currency: r.currency, estimate: r.estimate, reorderOf: r.reorderOf, validUntil: r.validUntil.toISOString(), createdAt: r.createdAt.toISOString(),
});
const toRec = (r: any): SiteOrderRecord => ({
  requestId: r.requestId, siteId: r.siteId, organizationId: r.organizationId, branchId: r.branchId, correlationId: r.correlationId, requestKey: r.requestKey, quoteId: r.quoteId, path: r.path === 'RX' ? 'RX' : 'CART',
  pharmacyBranchId: r.pharmacyBranchId, backendOrderId: r.backendOrderId, ownerSub: r.ownerSub, ownerKind: r.ownerKind === 'GUEST' ? 'GUEST' : 'PASSPORT', guestSessionHash: r.guestSessionHash, contactPhoneHash: r.contactPhoneHash,
  journey: r.journey as JourneyState, stage: r.stage as Stage, method: r.method === 'DELIVERY' ? 'DELIVERY' : 'PICKUP', paymentMethod: r.paymentMethod === 'COD' ? 'COD' : 'ONLINE', scheduledFor: i(r.scheduledFor),
  lines: r.lines as PricedLine[], rxItemCount: r.rxItemCount, quotedTotalMinor: r.quotedTotalMinor, receiptNo: r.receiptNo, receiptClaimHash: r.receiptClaimHash, claimedAt: i(r.claimedAt), reorderOf: r.reorderOf,
  source: r.source, commercialSource: r.commercialSource, lastBackendVersion: r.lastBackendVersion, version: r.version, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
});

/** Unique indexes decide the races: (siteId, requestKey) makes a request idempotent, backendOrderId makes one site record per pharmacy order, `version` is the optimistic lock. */
export class PrismaPharmacySiteStore implements PharmacySiteStore {
  constructor(private readonly db: PrismaService) {}
  async saveQuote(q: StoredQuote) {
    await this.db.pharmacySiteQuote.create({ data: { ...q, lines: q.lines as unknown as Prisma.InputJsonValue, rxItems: (q.rxItems ?? undefined) as unknown as Prisma.InputJsonValue | undefined, scheduledFor: d(q.scheduledFor), validUntil: new Date(q.validUntil), createdAt: new Date(q.createdAt) } });
  }
  async getQuote(quoteId: string) { const r = await this.db.pharmacySiteQuote.findUnique({ where: { quoteId } }); return r ? toQuote(r) : null; }
  async createOrder(r: SiteOrderRecord) {
    try {
      const row = await this.db.pharmacySiteOrder.create({ data: { ...r, journey: r.journey as unknown as Prisma.InputJsonValue, lines: r.lines as unknown as Prisma.InputJsonValue, scheduledFor: d(r.scheduledFor), claimedAt: d(r.claimedAt), createdAt: new Date(r.createdAt), updatedAt: new Date(r.updatedAt), open: isOpenJourney(r.journey) } });
      return { record: toRec(row), created: true };
    } catch (e) {
      if (!isUnique(e)) throw e;
      const ex = await this.db.pharmacySiteOrder.findUnique({ where: { siteId_requestKey: { siteId: r.siteId, requestKey: r.requestKey } } });
      if (ex) return { record: toRec(ex), created: false };
      throw e; // the pharmacy order id collided without the key: a real defect, never hidden
    }
  }
  async getOrder(siteId: string, requestId: string) { const r = await this.db.pharmacySiteOrder.findUnique({ where: { requestId } }); return r && r.siteId === siteId ? toRec(r) : null; }
  async findByRequestKey(siteId: string, requestKey: string) { const r = await this.db.pharmacySiteOrder.findUnique({ where: { siteId_requestKey: { siteId, requestKey } } }); return r ? toRec(r) : null; }
  async updateOrder(requestId: string, expectedVersion: number, patch: Partial<Omit<SiteOrderRecord, 'requestId' | 'siteId' | 'version' | 'createdAt'>>) {
    const data: Record<string, unknown> = { ...patch };
    if ('journey' in patch && patch.journey) { data.journey = patch.journey as unknown as Prisma.InputJsonValue; data.open = isOpenJourney(patch.journey); }
    if ('lines' in patch && patch.lines) data.lines = patch.lines as unknown as Prisma.InputJsonValue;
    for (const k of ['scheduledFor', 'claimedAt'] as const) if (k in patch) data[k] = d(patch[k] as string | null | undefined);
    delete data.updatedAt;
    const n = await this.db.pharmacySiteOrder.updateMany({ where: { requestId, version: expectedVersion }, data: { ...data, version: { increment: 1 } } });
    if (n.count === 0) throw new PharmacyStoreConflict(requestId);
    return toRec(await this.db.pharmacySiteOrder.findUniqueOrThrow({ where: { requestId } }));
  }
  async listByOwner(siteId: string, ownerSub: string) { return (await this.db.pharmacySiteOrder.findMany({ where: { siteId, ownerSub }, take: 100 })).map(toRec); }
  async listBySite(siteId: string, limit: number) { return (await this.db.pharmacySiteOrder.findMany({ where: { siteId }, orderBy: { createdAt: 'desc' }, take: limit })).map(toRec); }
  async listOpen(limit: number) { return (await this.db.pharmacySiteOrder.findMany({ where: { open: true }, orderBy: { updatedAt: 'asc' }, take: limit })).map(toRec); }
}
