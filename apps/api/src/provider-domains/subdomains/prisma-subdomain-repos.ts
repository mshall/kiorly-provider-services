import { Prisma } from '@kiorly/prisma-client';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { ReservationPurpose, ReservationRecord, ReservationStatus } from './reservation-core';
import { PurposeBusyError, SlugHeldError, type RedirectRecord, type RedirectRepo, type ReservationRepo, type ReviewRecord, type ReviewRepo } from './subdomain.port';

const isUnique = (e: unknown): e is Prisma.PrismaClientKnownRequestError => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
type Row = Awaited<ReturnType<PrismaService['providerSlugReservation']['findFirstOrThrow']>>;
const toRes = (r: Row): ReservationRecord => ({
  id: r.id, siteId: r.siteId, organizationId: r.organizationId, purpose: r.purpose as ReservationPurpose, slug: r.slug, status: r.status as ReservationStatus, idempotencyKey: r.idempotencyKey,
  expiresAt: r.expiresAt.toISOString(), hardExpiresAt: r.hardExpiresAt.toISOString(), extensions: r.extensions, reminderSentAt: iso(r.reminderSentAt), endedAt: iso(r.endedAt), createdAt: r.createdAt.toISOString(),
});

/** Atomicity comes from the unique indexes: `slugKey` (one ACTIVE per slug), `purposeKey` (one ACTIVE per site and purpose), (siteId, idempotencyKey). Ending a row nulls both keys. */
export class PrismaReservations implements ReservationRepo {
  constructor(private readonly db: PrismaService) {}
  async insertActive(r: ReservationRecord) {
    try {
      return toRes(await this.db.providerSlugReservation.create({ data: {
        ...(r.id ? { id: r.id } : { id: crypto.randomUUID() }), siteId: r.siteId, organizationId: r.organizationId, purpose: r.purpose, slug: r.slug, status: 'ACTIVE', slugKey: r.slug, purposeKey: `${r.siteId}:${r.purpose}`,
        idempotencyKey: r.idempotencyKey, expiresAt: new Date(r.expiresAt), hardExpiresAt: new Date(r.hardExpiresAt), extensions: r.extensions,
      } }));
    } catch (e) {
      if (!isUnique(e)) throw e;
      const target = String((e.meta as { target?: unknown } | undefined)?.target ?? '');
      if (r.idempotencyKey && target.includes('idempotencyKey')) {
        const same = await this.db.providerSlugReservation.findFirst({ where: { siteId: r.siteId, idempotencyKey: r.idempotencyKey } });
        if (same) return toRes(same);
      }
      if (target.includes('purposeKey')) { const ex = await this.activeBySitePurpose(r.siteId, r.purpose); if (ex) throw new PurposeBusyError(ex); }
      throw new SlugHeldError(r.slug);
    }
  }
  async get(id: string) { const r = await this.db.providerSlugReservation.findUnique({ where: { id } }); return r ? toRes(r) : null; }
  async activeBySlug(slug: string) { const r = await this.db.providerSlugReservation.findFirst({ where: { slug, status: 'ACTIVE' } }); return r ? toRes(r) : null; }
  async activeBySitePurpose(siteId: string, purpose: ReservationPurpose) { const r = await this.db.providerSlugReservation.findFirst({ where: { siteId, purpose, status: 'ACTIVE' } }); return r ? toRes(r) : null; }
  async listActiveBySite(siteId: string) { return (await this.db.providerSlugReservation.findMany({ where: { siteId, status: 'ACTIVE' } })).map(toRes); }
  async end(id: string, to: Exclude<ReservationStatus, 'ACTIVE'>, now: Date, onlyIfExpiredBy?: Date) {
    const res = await this.db.providerSlugReservation.updateMany({
      where: { id, status: 'ACTIVE', ...(onlyIfExpiredBy ? { expiresAt: { lte: onlyIfExpiredBy } } : {}) },
      data: { status: to, slugKey: null, purposeKey: null, endedAt: now },
    });
    return res.count === 1 ? this.get(id) : null;
  }
  async extend(id: string, expected: number, expiresAt: string, now: Date) {
    const res = await this.db.providerSlugReservation.updateMany({ where: { id, status: 'ACTIVE', extensions: expected, expiresAt: { gt: now } }, data: { expiresAt: new Date(expiresAt), extensions: { increment: 1 }, reminderSentAt: null } });
    return res.count === 1 ? this.get(id) : null;
  }
  async listExpired(now: Date, limit: number) { return (await this.db.providerSlugReservation.findMany({ where: { status: 'ACTIVE', expiresAt: { lte: now } }, take: limit, orderBy: { expiresAt: 'asc' } })).map(toRes); }
  async listNeedingReminder(now: Date, beforeMs: number, limit: number) {
    return (await this.db.providerSlugReservation.findMany({ where: { status: 'ACTIVE', reminderSentAt: null, expiresAt: { gt: now, lte: new Date(now.getTime() + beforeMs) } }, take: limit })).map(toRes);
  }
  async markReminder(id: string, now: Date) { await this.db.providerSlugReservation.updateMany({ where: { id }, data: { reminderSentAt: now } }); }
  async countCreatedSince(organizationId: string, since: Date) { return this.db.providerSlugReservation.count({ where: { organizationId, createdAt: { gte: since } } }); }
}

export class PrismaRedirects implements RedirectRepo {
  constructor(private readonly db: PrismaService) {}
  async create(r: RedirectRecord) { const x = await this.db.providerSiteRedirect.create({ data: { id: r.id, siteId: r.siteId, kind: r.kind, label: r.label } }); return { id: x.id, siteId: x.siteId, kind: 'QR' as const, label: x.label, revokedAt: iso(x.revokedAt), createdAt: x.createdAt.toISOString() }; }
  async get(id: string) { const x = await this.db.providerSiteRedirect.findUnique({ where: { id } }); return x ? { id: x.id, siteId: x.siteId, kind: 'QR' as const, label: x.label, revokedAt: iso(x.revokedAt), createdAt: x.createdAt.toISOString() } : null; }
  async listBySite(siteId: string) { return (await this.db.providerSiteRedirect.findMany({ where: { siteId }, orderBy: { createdAt: 'asc' } })).map((x) => ({ id: x.id, siteId: x.siteId, kind: 'QR' as const, label: x.label, revokedAt: iso(x.revokedAt), createdAt: x.createdAt.toISOString() })); }
  async revoke(id: string, now: Date) { await this.db.providerSiteRedirect.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: now } }); }
}

type RevRow = Awaited<ReturnType<PrismaService['providerSlugReview']['findFirstOrThrow']>>;
const toRev = (r: RevRow): ReviewRecord => ({ slug: r.slug, siteId: r.siteId, organizationId: r.organizationId, reason: r.reason, status: r.status as ReviewRecord['status'], decidedBy: r.decidedBy, decidedAt: iso(r.decidedAt), createdAt: r.createdAt.toISOString() });
export class PrismaReviews implements ReviewRepo {
  constructor(private readonly db: PrismaService) {}
  async get(slug: string) { const r = await this.db.providerSlugReview.findUnique({ where: { slug } }); return r ? toRev(r) : null; }
  async open(r: ReviewRecord) {
    try { return toRev(await this.db.providerSlugReview.create({ data: { slug: r.slug, siteId: r.siteId, organizationId: r.organizationId, reason: r.reason, status: 'PENDING' } })); }
    catch (e) { if (isUnique(e)) return (await this.get(r.slug))!; throw e; }
  }
  async decide(slug: string, status: 'APPROVED' | 'REJECTED', by: string, now: Date) {
    const res = await this.db.providerSlugReview.updateMany({ where: { slug, status: 'PENDING' }, data: { status, decidedBy: by, decidedAt: now } });
    return res.count === 1 ? this.get(slug) : null;
  }
  async listPending(limit: number) { return (await this.db.providerSlugReview.findMany({ where: { status: 'PENDING' }, take: limit, orderBy: { createdAt: 'asc' } })).map(toRev); }
}
