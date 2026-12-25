import { Injectable, Inject } from '@nestjs/common';
import { MARKETPLACE_OWNED_READS, type MarketplaceOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { listingShown } from '../catalog/catalog-public';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { SVC, type ServiceHandles } from '@kiorly/platform/common/ports/service-handles';
import { mergeReviewSummaries } from '@kiorly/contracts';
import type { ReviewsPublicSummaryAnswer } from '@kiorly/platform/common/ports/reviews-public.port';

export interface ProfileInput { published?: boolean; bioEn?: string; bioAr?: string; languages?: string[]; consultationTypes?: string[]; showAffiliations?: boolean }

const TEXT_STATES = ['NONE', 'PUBLISHED', 'MASKED'];
const mean = (n: number[]) => (n.length ? Math.round((n.reduce((a, b) => a + b, 0) / n.length) * 10) / 10 : null);

/** One public profile per canonical practitioner, however many places they work. Only published, verified, in-date records appear. */
@Injectable()
export class ProfessionalProfileService {
  constructor(private readonly prisma: PrismaService, @Inject(MARKETPLACE_OWNED_READS) private readonly marketOwned: MarketplaceOwnedReads, @Inject(SVC.reviewsPublic) private readonly reviewsPublic: ServiceHandles['reviewsPublic'], private readonly flags: FlagsService) {}

  own(practitionerId: string) {
    return this.prisma.professionalProfile.findUnique({ where: { practitionerId } });
  }

  save(practitionerId: string, input: ProfileInput) {
    return this.prisma.professionalProfile.upsert({ where: { practitionerId }, create: { practitionerId, ...input }, update: input });
  }

  private publishable = (p: { status: string; licenceValidTo: Date | null }) => p.status === 'VERIFIED' && (!p.licenceValidTo || p.licenceValidTo > new Date());

  /** Marketplace provider rows that are this practitioner, through links operations confirmed. */
  private async providersOf(practitionerId: string) {
    const links = await this.prisma.professionalLink.findMany({ where: { practitionerId, product: { in: ['KIORLY_PROVIDER'] } } });
    const rows = links.length ? await this.prisma.provider.findMany({ where: { id: { in: links.map((l) => l.externalRef) } } }) : [];
    // G01 S12-R024/R021: the marketplace listing of an organisation that switched it off (clinic.kiorly_listing) is not part of a public profile either (offers, review sources); same decision as search.
    const decided = new Map<string, boolean>();
    const shown: typeof rows = [];
    for (const r of rows) {
      if (!r.tenantId) { shown.push(r); continue; }
      const k = `${r.market}|${r.tenantId}`;
      if (!decided.has(k)) { const d = await this.flags.evaluate('clinic.kiorly_listing', { market: r.market, orgId: r.tenantId }); decided.set(k, listingShown(d)); }
      if (decided.get(k)) shown.push(r);
    }
    return shown;
  }

  /**
   * Reviews stay attributed to the place and service they came from; the practitioner aggregate is a roll-up of those, never of facility or agency ratings.
   * A review written by the practitioner's own account never counts.
   */
  private async reputation(practitionerId: string, accountSub: string | null) {
    const providers = await this.providersOf(practitionerId);
    const answer: ReviewsPublicSummaryAnswer = providers.length
      ? await this.reviewsPublic.publicSummary({ providerIds: providers.map((p) => p.id), excludeSub: accountSub ?? undefined, recentLimit: 20 })
      : { items: [], recent: [], asOf: new Date().toISOString() };
    const byId = new Map(answer.items.map((s) => [s.providerId, s]));
    const sources = providers.map((p) => {
      const s = byId.get(p.id);
      return s ? { providerId: p.id, nameEn: p.clinicNameEn, nameAr: p.clinicNameAr, count: s.count, average: s.average } : null;
    }).filter((s): s is NonNullable<typeof s> => !!s);
    const recent = answer.recent.slice(0, 20)
      .map((r) => ({ rating: r.rating, text: r.text, author: r.authorLabel, createdAt: new Date(r.createdAt), providerId: r.providerId, reply: r.reply }));
    const merged = mergeReviewSummaries(answer.items);
    return { providers, reviews: { count: merged.count, average: merged.average, sources, recent } };
  }

  async publicProfile(practitionerId: string) {
    const [p, profile] = await Promise.all([this.prisma.registryPractitioner.findUnique({ where: { id: practitionerId } }), this.own(practitionerId)]);
    if (!p || !profile?.published || !this.publishable(p)) throw notFound('PROFILE_NOT_FOUND', 'No public profile');
    const now = new Date();
    const affiliations = profile.showAffiliations
      ? await this.prisma.registryAffiliation.findMany({ where: { practitionerId, status: 'ACTIVE', OR: [{ validTo: null }, { validTo: { gt: now } }] } })
      : [];
    const facilities = await this.prisma.registryFacility.findMany({ where: { id: { in: affiliations.map((a) => a.facilityId) }, status: 'VERIFIED' } });
    const privileges = await this.prisma.registryPrivilege.findMany({ where: { affiliationId: { in: affiliations.map((a) => a.id) }, status: 'ACTIVE', OR: [{ validTo: null }, { validTo: { gt: now } }] } });
    const procedures = await this.marketOwned.surgicalProcedure.findMany({ where: { procedureId: { in: privileges.map((x) => x.procedureId) }, publicationStatus: 'PUBLISHED' } });
    const { providers, reviews } = await this.reputation(practitionerId, p.accountSub);
    return {
      id: p.id, nameEn: p.nameEn, nameAr: p.nameAr, specialty: p.specialty, market: p.market, verified: true,
      bioEn: profile.bioEn, bioAr: profile.bioAr, languages: profile.languages, consultationTypes: profile.consultationTypes,
      locations: facilities.map((f) => ({
        facilityId: f.id, nameEn: f.nameEn, nameAr: f.nameAr, kind: f.kind,
        procedures: affiliations.filter((a) => a.facilityId === f.id).flatMap((a) => privileges.filter((x) => x.affiliationId === a.id))
          .flatMap((x) => procedures.filter((s) => s.procedureId === x.procedureId).map((s) => ({ procedureId: s.procedureId, nameEn: s.nameEn, nameAr: s.nameAr }))),
      })),
      // Each offer keeps its own organisation, price and booking route; only public marketplace prices are shown.
      offers: providers.filter((x) => x.status === 'LIVE').map((x) => ({ providerId: x.id, nameEn: x.clinicNameEn, nameAr: x.clinicNameAr, area: x.area, feeMinor: x.minFeeMinor, currency: x.currency })),
      reviews,
    };
  }

  /** One result per practitioner. Ordered by name: no paid placement and no fee-based ranking. */
  async search(q: { market: string; specialty?: string; text?: string }) {
    const published = await this.prisma.professionalProfile.findMany({ where: { published: true }, select: { practitionerId: true } });
    const rows = await this.prisma.registryPractitioner.findMany({
      where: {
        id: { in: published.map((x) => x.practitionerId) }, market: q.market, status: 'VERIFIED', OR: [{ licenceValidTo: null }, { licenceValidTo: { gt: new Date() } }],
        ...(q.specialty ? { specialty: q.specialty } : {}),
        ...(q.text ? { AND: { OR: [{ nameEn: { contains: q.text, mode: 'insensitive' as const } }, { nameAr: { contains: q.text } }] } } : {}),
      },
      orderBy: { nameEn: 'asc' }, take: 50,
    });
    return { results: rows.map((p) => ({ id: p.id, nameEn: p.nameEn, nameAr: p.nameAr, specialty: p.specialty })) };
  }
}
