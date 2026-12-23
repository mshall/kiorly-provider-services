import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { SiteRecord } from '../provider-domains/provider-domains-public';
import type { QuoteFact, RequestFact, Window } from './measurement-core';

/** Status of one booking as the booking owner reports it; null when unknown. */
export type BookingStatusReader = (bookingId: string) => Promise<string | null>;

export interface FactSource { read(site: SiteRecord, window: Window): Promise<{ requests: RequestFact[]; quotes: QuoteFact[] }> }

type Journey = { request?: string; fulfillment?: string } | null;
const day = (d: Date) => d.toISOString().slice(0, 10);
const sourceOf = (s: string | null | undefined): RequestFact['source'] => (!s ? 'UNKNOWN' : s.includes('MARKETPLACE') ? 'MARKETPLACE' : 'DIRECT');
const outcome = (j: Journey) => ({ confirmed: j?.request === 'CONFIRMED', fulfilled: j?.fulfillment === 'COMPLETED', cancelled: j?.request === 'CANCELLED' });
const claimedOf = (claimedAt: Date | null, ownerKind: string): boolean | null => (claimedAt ? true : ownerKind === 'GUEST' ? false : null);
const LIMIT = 20_000;

/**
 * Read-only over the six product lanes' site tables, always scoped to ONE site of ONE organisation. Only the columns needed for counting are selected:
 * no clinical content, contact, address or price is read. Rows marked in DemoMarker are synthetic and excluded from the figures.
 */
export class PrismaFactSource implements FactSource {
  constructor(private readonly db: PrismaService, private readonly bookingStatus: BookingStatusReader) {}

  /** null for a booking the owner could not answer for: its no-show is then not measured, never assumed absent. */
  private async noShows(ids: readonly string[]): Promise<Map<string, boolean | null>> {
    const out = new Map<string, boolean | null>();
    for (let i = 0; i < ids.length; i += 20) {
      await Promise.all(ids.slice(i, i + 20).map(async (id) => {
        const status = await this.bookingStatus(id).catch(() => null);
        out.set(id, status === null ? null : status === 'NO_SHOW');
      }));
    }
    return out;
  }
  async read(site: SiteRecord, window: Window) {
    const scope = { siteId: site.siteId, organizationId: site.organizationId, createdAt: { gte: new Date(`${window.from}T00:00:00.000Z`), lt: new Date(`${window.to}T00:00:00.000Z`) } };
    const take = LIMIT;
    const [clinic, nursing, dental, pharmacy, lab, radiology, cq, nq, dq, pq, lq] = await Promise.all([
      this.db.clinicSiteBooking.findMany({ where: scope, take, select: { requestId: true, branchId: true, commercialSource: true, ownerSub: true, ownerKind: true, claimedAt: true, rebookOf: true, journey: true, bookingId: true } }),
      this.db.nursingSiteRequest.findMany({ where: scope, take, select: { requestId: true, branchId: true, commercialSource: true, requesterSub: true, requesterKind: true, claimedAt: true, journey: true } }),
      this.db.dentalSiteRequest.findMany({ where: scope, take, select: { requestId: true, branchId: true, commercialSource: true, ownerKey: true, journey: true } }),
      this.db.pharmacySiteOrder.findMany({ where: scope, take, select: { requestId: true, branchId: true, commercialSource: true, ownerSub: true, ownerKind: true, claimedAt: true, reorderOf: true, journey: true } }),
      this.db.labSiteOrder.findMany({ where: scope, take, select: { orderId: true, branchId: true, commercialSource: true, ownerSub: true, ownerKind: true, claimedAt: true, rebookOf: true, journey: true } }),
      this.db.radiologySiteRecord.findMany({ where: { kind: { in: ['REQUEST', 'QUOTE'] }, scope: site.siteId, createdAt: scope.createdAt }, take, select: { kind: true, key: true, data: true, createdAt: true } }),
      this.db.clinicSiteQuote.findMany({ where: scope, take, select: { quoteId: true, actorKey: true, createdAt: true } }),
      this.db.nursingSiteQuote.findMany({ where: scope, take, select: { quoteId: true, actorKey: true, createdAt: true } }),
      this.db.dentalSiteQuote.findMany({ where: scope, take, select: { quoteId: true, actorKey: true, createdAt: true } }),
      this.db.pharmacySiteQuote.findMany({ where: scope, take, select: { quoteId: true, actorKey: true, createdAt: true } }),
      this.db.labSiteQuote.findMany({ where: scope, take, select: { quoteId: true, actorKey: true, createdAt: true } }),
    ]);
    const noShows = await this.noShows(clinic.map((c) => c.bookingId));
    const rad = radiology.map((r) => ({ ...r, d: r.data as unknown as { organizationId?: string; branchId?: string; subjectKey?: string | null; journey?: Journey } })).filter((r) => r.d.organizationId === site.organizationId);

    const requests: Array<Omit<RequestFact, 'synthetic'>> = [
      ...clinic.map((r) => ({ id: r.requestId, product: 'CLINIC', branchId: r.branchId, source: sourceOf(r.commercialSource), ownerKey: r.ownerSub, ...outcome(r.journey as Journey), noShow: noShows.get(r.bookingId) ?? null, rebook: !!r.rebookOf, claimed: claimedOf(r.claimedAt, r.ownerKind) })),
      ...nursing.map((r) => ({ id: r.requestId, product: 'NURSING', branchId: r.branchId, source: sourceOf(r.commercialSource), ownerKey: r.requesterSub, ...outcome(r.journey as Journey), noShow: null, rebook: null, claimed: claimedOf(r.claimedAt, r.requesterKind) })),
      ...dental.map((r) => ({ id: r.requestId, product: 'DENTAL', branchId: r.branchId, source: sourceOf(r.commercialSource), ownerKey: r.ownerKey, ...outcome(r.journey as Journey), noShow: null, rebook: null, claimed: null })),
      ...pharmacy.map((r) => ({ id: r.requestId, product: 'PHARMACY', branchId: r.branchId, source: sourceOf(r.commercialSource), ownerKey: r.ownerSub, ...outcome(r.journey as Journey), noShow: null, rebook: !!r.reorderOf, claimed: claimedOf(r.claimedAt, r.ownerKind) })),
      ...lab.map((r) => ({ id: r.orderId, product: 'LAB', branchId: r.branchId, source: sourceOf(r.commercialSource), ownerKey: r.ownerSub, ...outcome(r.journey as Journey), noShow: null, rebook: !!r.rebookOf, claimed: claimedOf(r.claimedAt, r.ownerKind) })),
      ...rad.filter((r) => r.kind === 'REQUEST').map((r) => ({ id: r.key, product: 'RADIOLOGY', branchId: r.d.branchId ?? null, source: 'UNKNOWN' as const, ownerKey: r.d.subjectKey ?? null, ...outcome(r.d.journey ?? null), noShow: null, rebook: null, claimed: null })),
    ];
    const quotes = [
      ...[['CLINIC', cq], ['NURSING', nq], ['DENTAL', dq], ['PHARMACY', pq], ['LAB', lq]].flatMap(([product, rows]) => (rows as Array<{ quoteId: string; actorKey: string; createdAt: Date }>).map((q) => ({ id: q.quoteId, product: product as string, actorKey: q.actorKey, day: day(q.createdAt) }))),
      ...rad.filter((r) => r.kind === 'QUOTE').map((r) => ({ id: r.key, product: 'RADIOLOGY', actorKey: r.d.subjectKey ?? r.key, day: day(r.createdAt) })),
    ];
    const ids = [...requests.map((r) => r.id), ...quotes.map((q) => q.id)];
    const demo = new Set(ids.length ? (await this.db.demoMarker.findMany({ where: { rowId: { in: ids } }, select: { rowId: true } })).map((m) => m.rowId) : []);
    return {
      requests: requests.map((r) => ({ ...r, synthetic: demo.has(r.id) })),
      quotes: quotes.map(({ id, ...q }) => ({ ...q, synthetic: demo.has(id) })),
    };
  }
}
