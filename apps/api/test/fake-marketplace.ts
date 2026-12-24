/**
 * Stand-in for the MARKETPLACE service in provider integration tests. The provider service never contains marketplace code; where it calls a marketplace-owned
 * handle it gets a degraded one that fails closed (503). A suite that exercises a flow which needs the marketplace to answer installs this fake, which answers the
 * documented contract of the handle with the OPEN decision. It is a test double of another service, not a re-implementation of its rules.
 */
export const fakeMarketplaceAvailability = {
  publicDecision: async (market: string) => ({ market: market.trim().toUpperCase(), state: 'OPEN', bookingOpen: true, cta: 'BOOK', reasons: [] as string[] }),
  assertBookingOpen: async () => undefined,
};

/**
 * The marketplace-owned tables as the marketplace's signed read/access port would answer them. In the integration database one schema holds both zones' rows, so the
 * fake serves the port from the test database with exactly the operations the port allows (read views; the access operations listed in MARKETPLACE_OWNED_ACCESS_OPS).
 */
import { MARKETPLACE_OWNED_ACCESS_OPS, MARKETPLACE_OWNED_DELEGATES, buildAccess, readViews } from '@kiorly/platform/common/ports/owner-reads.port';
import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
export const fakeMarketplaceReads = (prisma: PrismaService) => readViews(prisma, MARKETPLACE_OWNED_DELEGATES);
export const fakeMarketplaceAccess = (prisma: PrismaService) => buildAccess(prisma, MARKETPLACE_OWNED_ACCESS_OPS);

/**
 * Marketplace records relay as the marketplace answers it for a lab release: the vault row is written by the marketplace (its consent and version rules are tested there).
 * The fake keeps only the part the provider relies on: one LAB_RESULT row per (sub, reportId), newest version wins, and the outcome the provider branches on.
 */
export const fakeMarketplaceRecordsRelay = (prisma: PrismaService) => ({
  prescriptionForOrder: async () => { throw new Error('not exercised by the provider integration suites'); },
  storeLabResult: async (i: { patientRef: string; reportId: string; reportVersion: number; signedAt: string; secureLink: string; channels?: string[] }) => {
    const profile = await prisma.patientProfile.findUnique({ where: { sub: i.patientRef } });
    const sub = profile?.sub ?? (await prisma.kiorlyPatientLink.findFirst({ where: { kiorlyPatientId: i.patientRef, status: 'LINKED' } }))?.sub;
    if (!sub) return 'UNMAPPED_PATIENT' as const;
    if (i.channels && !i.channels.some((c) => /VAULT/.test(c))) return 'IGNORED' as const;
    const consent = await prisma.recordShareConsent.findUnique({ where: { sub_scope: { sub, scope: 'LAB_RESULTS' } } });
    if (consent && !consent.granted) return 'IGNORED' as const;
    const where = { sub_kind_sourceRef: { sub, kind: 'LAB_RESULT', sourceRef: i.reportId } };
    const was = await prisma.sharedRecord.findUnique({ where });
    if (was && (was.reportVersion ?? 0) > i.reportVersion) return 'IGNORED' as const;
    const data = { title: 'Lab report', signedAt: new Date(i.signedAt), verifyStatus: 'VERIFIED', reportVersion: i.reportVersion };
    await prisma.sharedRecord.upsert({ where, update: data, create: { id: `kx_rec_${i.reportId}_${sub}`.slice(0, 60), sub, kind: 'LAB_RESULT', sourceRef: i.reportId, ...data } });
    return 'APPLIED' as const;
  },
});

export const fakeMarketplaceGrowthOwner = (prisma: PrismaService) => ({
  async slugSnapshot(input: { entityType?: string; slug?: string; market?: string; limit?: number } = {}) {
    const where: any = {};
    if (input.entityType) where.entityType = input.entityType;
    if (input.slug) where.slug = input.slug;
    if (input.market) where.market = input.market;
    const rows = await prisma.growthSlug.findMany({ where, take: Math.min(input.limit ?? 200, 500), orderBy: { updatedAt: 'asc' } });
    return { items: rows.map((r) => ({ market: r.market, entityType: r.entityType, slug: r.slug, entityId: r.entityId, version: r.updatedAt.getTime() })), nextCursor: null, asOf: new Date().toISOString() };
  },
  async widgetPolicy(input: { market?: string } = {}) {
    const now = new Date();
    const market = input.market ?? 'EG';
    for (const [scope, scopeId] of [['MARKET', market], ['GLOBAL', '']] as const) {
      const row = await prisma.growthConfigVersion.findFirst({ where: { kind: 'WIDGET_POLICY', scope, scopeId, status: 'ACTIVE', effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] }, orderBy: { effectiveFrom: 'desc' } });
      if (row) return { version: row.version, publishedAt: (row.approvedAt ?? row.createdAt).toISOString(), scope, scopeId, versionId: row.id, policy: row.payload as any };
    }
    return null;
  },
});

export const fakeMarketplaceReviewsPublic = (prisma: PrismaService) => ({
  async publicSummary(input: { providerIds: string[]; excludeSub?: string; recentLimit?: number }) {
    const rows = await prisma.review.findMany({ where: { providerId: { in: input.providerIds }, status: { not: 'HIDDEN' }, countsInRating: true, ...(input.excludeSub ? { sub: { not: input.excludeSub } } : {}) }, orderBy: { createdAt: 'desc' } });
    const by = new Map<string, { providerId: string; count: number; ratingSum: number; average: number }>();
    for (const r of rows) {
      const s = by.get(r.providerId) ?? { providerId: r.providerId, count: 0, ratingSum: 0, average: 0 };
      s.count += 1; s.ratingSum += r.rating; s.average = Math.round((s.ratingSum / s.count) * 10) / 10; by.set(r.providerId, s);
    }
    const recent = rows.filter((r) => r.status === 'VISIBLE' && r.text).slice(0, input.recentLimit ?? 20)
      .map((r) => ({ providerId: r.providerId, rating: r.rating, text: r.text as string, authorLabel: r.authorLabel ?? null, createdAt: r.createdAt.toISOString(), reply: r.clinicReply ?? null }));
    return { items: [...by.values()], recent, asOf: new Date().toISOString() };
  },
  async orgFeedback(input: { providerType: string; orgRef: string; limit?: number }) {
    const rows = await prisma.review.findMany({ where: { providerType: input.providerType, orgRef: input.orgRef, status: 'VISIBLE', source: { in: ['KIORLY_BOOKING', 'KIORLY_ORDER', 'PRODUCT_INVITATION'] } }, orderBy: { createdAt: 'desc' }, take: input.limit ?? 100 });
    return { items: rows.map((r) => ({ feedbackId: r.id, rating: r.rating, text: r.commentState === 'PUBLISHED' ? r.text : null, authorLabel: r.authorLabel ?? null, createdAt: r.createdAt.toISOString() })), asOf: new Date().toISOString() };
  },
});
