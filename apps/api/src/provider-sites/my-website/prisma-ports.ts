import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { IdentitySupport } from '@kiorly/platform/relationships/relationships-public';
import type { OwnerPort, ProfilePort, VerifiedProfile } from './ports';

/** Owner = holder of the platform's MANAGE_STAFF on the organisation; member = holder of VIEW_ORG. Read live from the relationship registry on every call. */
export class IdentityOwnerPort implements OwnerPort {
  constructor(private readonly prisma: PrismaService, private readonly identity: IdentitySupport) {}
  async isOwner(sub: string, organizationId: string) { return (await this.identity.authorize(this.prisma, sub, 'MANAGE_STAFF', { organizationId })).allowed; }
  async isMember(sub: string, organizationId: string) { return (await this.identity.authorize(this.prisma, sub, 'VIEW_ORG', { organizationId })).allowed; }
}
/** Verified profile = a master organisation whose status is VERIFIED. Only the legal names are prefilled: no addresses, contacts or other private defaults leave the registry. */
export class MasterOrganizationProfilePort implements ProfilePort {
  constructor(private readonly prisma: PrismaService) {}
  async verifiedProfile(organizationId: string): Promise<VerifiedProfile | null> {
    const o = await this.prisma.masterOrganization.findUnique({ where: { id: organizationId }, select: { legalName: true, legalNameAr: true, status: true } });
    if (!o) return null;
    return { verified: o.status === 'VERIFIED', displayNameI18n: { en: o.legalName, ar: o.legalNameAr }, phone: null };
  }
}
