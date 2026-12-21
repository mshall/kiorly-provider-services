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
