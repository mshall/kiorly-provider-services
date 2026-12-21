import { SVC, type ServiceHandles } from '@kiorly/platform/common/ports/service-handles';
import { Injectable, OnModuleInit, Inject } from '@nestjs/common';
import { MARKETPLACE_OWNED_READS, type MarketplaceOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { forbidden } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';

/** Nobody reviews themselves, the facility they work at, or their own agency. */
@Injectable()
export class ReviewGuardService implements OnModuleInit {
  constructor(@Inject(SVC.feedback) private readonly feedback: ServiceHandles['feedback'], private readonly prisma: PrismaService, @Inject(MARKETPLACE_OWNED_READS) private readonly marketOwned: MarketplaceOwnedReads) {}

  onModuleInit() { this.feedback.registerGuard((r) => this.check(r)); }

  async check(r: { sub: string; providerType: string; providerRef: string }): Promise<void> {
    if (await this.isInsider(r)) throw forbidden('SELF_REVIEW', 'You cannot review yourself or a place you work for');
  }

  private async isInsider({ sub, providerType, providerRef }: { sub: string; providerType: string; providerRef: string }): Promise<boolean> {
    const p = await this.prisma.registryPractitioner.findUnique({ where: { accountSub: sub }, select: { id: true } });
    if (providerType === 'TRAVEL_AGENCY') return !!(await this.marketOwned.travelAgencyMember.findFirst({ where: { agencyId: providerRef, sub, active: true }, select: { id: true } }));
    if (providerType === 'HOSPITAL') {
      const now = new Date();
      const [scope, rel, aff] = await Promise.all([
        this.marketOwned.surgicalActorScope.findFirst({ where: { sub, kind: 'FACILITY', ref: providerRef, active: true }, select: { id: true } }),
        this.prisma.identityRelationship.findFirst({ where: { targetKind: 'FACILITY', targetId: providerRef, status: 'ACTIVE', OR: [{ sourceKind: 'ACCOUNT', sourceId: sub }, ...(p ? [{ sourceKind: 'PRACTITIONER', sourceId: p.id }] : [])], AND: { OR: [{ validTo: null }, { validTo: { gt: now } }] } }, select: { id: true } }),
        p ? this.prisma.registryAffiliation.findFirst({ where: { facilityId: providerRef, practitionerId: p.id, status: 'ACTIVE' }, select: { id: true } }) : null,
      ]);
      return !!(scope || rel || aff);
    }
    return !!p && !!(await this.prisma.professionalLink.findFirst({ where: { product: { in: ['KIORLY_PROVIDER'] }, externalRef: providerRef, practitionerId: p.id }, select: { id: true } }));
  }
}
