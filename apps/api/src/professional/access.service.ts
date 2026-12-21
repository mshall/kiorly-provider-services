import { Injectable, Inject } from '@nestjs/common';
import { MARKETPLACE_OWNED_READS, type MarketplaceOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { forbidden, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';

/**
 * Who the caller is to this module. Identity comes from the token subject only; organisation scope comes from an operations-granted row for THAT facility,
 * never from a role claim (a role held at one organisation gives nothing at another). When the relationship registry lands, only this class changes.
 */
@Injectable()
export class ProfessionalAccessService {
  constructor(private readonly prisma: PrismaService, @Inject(MARKETPLACE_OWNED_READS) private readonly marketOwned: MarketplaceOwnedReads) {}

  async practitionerOf(sub: string) {
    const p = await this.prisma.registryPractitioner.findUnique({ where: { accountSub: sub } });
    if (!p) throw notFound('NOT_A_PRACTITIONER', 'No professional identity is linked to this account');
    return p;
  }

  async facilitiesOf(sub: string): Promise<string[]> {
    const rows = await this.marketOwned.surgicalActorScope.findMany({ where: { sub, kind: 'FACILITY', active: true } });
    return rows.map((r) => r.ref);
  }

  async assertFacility(sub: string, facilityRef: string) {
    if (!(await this.facilitiesOf(sub)).includes(facilityRef)) throw forbidden('ORGANIZATION_SCOPE_FORBIDDEN', 'Not authorised for this organisation');
  }

  /** The facility may ask about, or hold time of, only a practitioner who is actively affiliated with it. Anyone else reads as absent. */
  async assertAffiliated(facilityId: string, practitionerId: string) {
    const a = await this.prisma.registryAffiliation.findFirst({ where: { facilityId, practitionerId, status: 'ACTIVE', OR: [{ validTo: null }, { validTo: { gt: new Date() } }] } });
    if (!a) throw notFound('PRACTITIONER_NOT_AFFILIATED', 'No active affiliation with this practitioner');
  }

  async linked(product: string, orgRef: string, externalRef: string) {
    const link = await this.prisma.professionalLink.findFirst({ where: { product: { in: [product] }, orgRef, externalRef } });
    if (!link) throw notFound('PRACTITIONER_NOT_LINKED', 'This product record is not linked to a professional identity');
    return link;
  }
}
