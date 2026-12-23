import type { Prisma } from '@kiorly/prisma-client';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { JourneyState } from '../provider-sites/provider-sites-public';
import { isOpenJourney } from './clinic-site-core';
import { StoreConflict, type ClinicSiteStore, type SiteBookingRecord, type StoredQuote } from './clinic-site.ports';

const isUnique = (e: unknown): boolean => (e as { code?: string } | null)?.code === 'P2002';
const d = (s: string | null | undefined): Date | null => (s ? new Date(s) : null);
const i = (x: Date | null): string | null => (x ? x.toISOString() : null);

const toQuote = (r: any): StoredQuote => ({
  quoteId: r.quoteId, siteId: r.siteId, organizationId: r.organizationId, branchId: r.branchId, actorKey: r.actorKey, providerId: r.providerId, clinicId: r.clinicId, clinicianId: r.clinicianId, typeId: r.typeId,
  startsAt: r.startsAt.toISOString(), endsAt: r.endsAt.toISOString(), totalMinor: r.totalMinor, feeMinor: r.feeMinor, depositMinor: r.depositMinor, depositRequired: r.depositRequired, currency: r.currency,
  durationMinutes: r.durationMinutes, followUpFree: r.followUpFree, followUpReason: r.followUpReason, validUntil: r.validUntil.toISOString(), createdAt: r.createdAt.toISOString(),
});
const toRec = (r: any): SiteBookingRecord => ({
  requestId: r.requestId, siteId: r.siteId, organizationId: r.organizationId, branchId: r.branchId, correlationId: r.correlationId, requestKey: r.requestKey, quoteId: r.quoteId, bookingId: r.bookingId,
  providerId: r.providerId, clinicId: r.clinicId, clinicianId: r.clinicianId, typeId: r.typeId, startsAt: r.startsAt.toISOString(), endsAt: r.endsAt.toISOString(), ownerSub: r.ownerSub,
  ownerKind: r.ownerKind === 'GUEST' ? 'GUEST' : 'PASSPORT', guestSessionHash: r.guestSessionHash, contactPhoneHash: r.contactPhoneHash, journey: r.journey as JourneyState, channel: r.channel, commercialSource: r.commercialSource,
  arrivalNoticedAt: i(r.arrivalNoticedAt), transferOf: r.transferOf, rebookOf: r.rebookOf, quotedDepositMinor: r.quotedDepositMinor, quotedDepositRequired: r.quotedDepositRequired, claimedAt: i(r.claimedAt),
  version: r.version, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
});

/** Unique indexes decide the races: (siteId, requestKey) makes a request idempotent, bookingId makes one site record per booking, `version` is the optimistic lock. */
export class PrismaClinicSiteStore implements ClinicSiteStore {
  constructor(private readonly db: PrismaService) {}
  async saveQuote(q: StoredQuote) {
    await this.db.clinicSiteQuote.create({ data: { ...q, startsAt: new Date(q.startsAt), endsAt: new Date(q.endsAt), validUntil: new Date(q.validUntil), createdAt: new Date(q.createdAt) } });
  }
  async getQuote(quoteId: string) { const r = await this.db.clinicSiteQuote.findUnique({ where: { quoteId } }); return r ? toQuote(r) : null; }
  async createBooking(r: SiteBookingRecord) {
    try {
      const row = await this.db.clinicSiteBooking.create({ data: { ...r, startsAt: new Date(r.startsAt), endsAt: new Date(r.endsAt), journey: r.journey as unknown as Prisma.InputJsonValue, arrivalNoticedAt: d(r.arrivalNoticedAt), claimedAt: d(r.claimedAt), createdAt: new Date(r.createdAt), updatedAt: new Date(r.updatedAt), open: isOpenJourney(r.journey) } });
      return { record: toRec(row), created: true };
    } catch (e) {
      if (!isUnique(e)) throw e;
      const ex = await this.db.clinicSiteBooking.findUnique({ where: { siteId_requestKey: { siteId: r.siteId, requestKey: r.requestKey } } });
      if (ex) return { record: toRec(ex), created: false };
      throw e; // the booking id collided without the key: a real defect, never hidden
    }
  }
  async getBooking(siteId: string, requestId: string) { const r = await this.db.clinicSiteBooking.findUnique({ where: { requestId } }); return r && r.siteId === siteId ? toRec(r) : null; }
  async findByRequestKey(siteId: string, requestKey: string) { const r = await this.db.clinicSiteBooking.findUnique({ where: { siteId_requestKey: { siteId, requestKey } } }); return r ? toRec(r) : null; }
  async updateBooking(requestId: string, expectedVersion: number, patch: Partial<Omit<SiteBookingRecord, 'requestId' | 'siteId' | 'version' | 'createdAt'>>) {
    const data: Record<string, unknown> = { ...patch };
    if ('journey' in patch && patch.journey) { data.journey = patch.journey as unknown as Prisma.InputJsonValue; data.open = isOpenJourney(patch.journey); }
    for (const k of ['startsAt', 'endsAt', 'arrivalNoticedAt', 'claimedAt'] as const) if (k in patch) data[k] = d(patch[k] as string | null | undefined);
    delete data.updatedAt;
    const n = await this.db.clinicSiteBooking.updateMany({ where: { requestId, version: expectedVersion }, data: { ...data, version: { increment: 1 } } });
    if (n.count === 0) throw new StoreConflict(requestId);
    return toRec(await this.db.clinicSiteBooking.findUniqueOrThrow({ where: { requestId } }));
  }
  async listByOwner(siteId: string, ownerSub: string) { return (await this.db.clinicSiteBooking.findMany({ where: { siteId, ownerSub }, take: 100 })).map(toRec); }
  async listBySite(siteId: string, limit: number) { return (await this.db.clinicSiteBooking.findMany({ where: { siteId }, orderBy: { createdAt: 'desc' }, take: limit })).map(toRec); }
  async listOpen(limit: number) { return (await this.db.clinicSiteBooking.findMany({ where: { open: true }, orderBy: { updatedAt: 'asc' }, take: limit })).map(toRec); }
}
