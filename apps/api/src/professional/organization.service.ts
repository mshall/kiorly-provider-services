import { Injectable, Inject } from '@nestjs/common';
import { MARKETPLACE_OWNED_READS, type MarketplaceOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { forbidden, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { IdentitySupport, type Permission } from '@kiorly/platform/relationships/relationships-public';
import { ProfessionalFinanceService, PRODUCT_EARNING_SOURCES } from './finance.service';

const SOON = 60 * 86_400_000;
const OPEN = ['PENDING_COUNTERPARTY', 'UNDER_VERIFICATION', 'ACTIVE', 'SUSPENDED'];
const PEOPLE = ['OWNS', 'REPRESENTS', 'MEMBER_OF', 'EMPLOYED_BY', 'WORKS_AT'];

/**
 * The home of a legal organisation, built from the canonical registries and the relationship registry. Access is decided from relationships read now;
 * each section shows only what concerns this organisation. Members and contracts need MANAGE_STAFF; money needs VIEW_FINANCE.
 */
@Injectable()
export class ProfessionalOrganizationService {
  constructor(private readonly prisma: PrismaService, private readonly identity: IdentitySupport, private readonly finance: ProfessionalFinanceService, @Inject(MARKETPLACE_OWNED_READS) private readonly marketOwned: MarketplaceOwnedReads) {}

  private async may(sub: string, permission: Permission, organizationId: string) {
    return (await this.identity.authorize(this.prisma, sub, permission, { organizationId })).allowed;
  }

  /** Organisations this account has a live relationship with that lets it open them. */
  async mine(sub: string) {
    const subjects = await this.identity.subjectsOf(this.prisma, sub);
    const rows = await this.prisma.identityRelationship.findMany({ where: { targetKind: 'ORGANIZATION', status: 'ACTIVE', OR: subjects.map((s) => ({ sourceKind: s.kind, sourceId: s.id })) } });
    const ids: string[] = [];
    for (const id of new Set(rows.map((r) => r.targetId))) if (await this.may(sub, 'VIEW_ORG', id)) ids.push(id);
    const orgs = await this.prisma.masterOrganization.findMany({ where: { id: { in: ids } }, orderBy: { legalName: 'asc' } });
    return orgs.map((o) => ({ id: o.id, nameEn: o.legalName, nameAr: o.legalNameAr, status: o.status, roles: [...new Set(rows.filter((r) => r.targetId === o.id).map((r) => r.type))] }));
  }

  async home(sub: string, organizationId: string) {
    const org = await this.prisma.masterOrganization.findUnique({ where: { id: organizationId } });
    if (!org || !(await this.may(sub, 'VIEW_ORG', organizationId))) throw forbidden('ORGANIZATION_SCOPE_FORBIDDEN', 'Not authorised for this organisation');
    const [manage, money] = await Promise.all([this.may(sub, 'MANAGE_STAFF', organizationId), this.may(sub, 'VIEW_FINANCE', organizationId)]);

    const own = await this.prisma.identityRelationship.findMany({ where: { sourceKind: 'ORGANIZATION', sourceId: organizationId, status: { in: OPEN } }, orderBy: { createdAt: 'desc' } });
    const facilityIds = own.filter((r) => r.type === 'OPERATES' && r.targetKind === 'FACILITY' && r.status === 'ACTIVE').map((r) => r.targetId);
    const [branches, facilities] = await Promise.all([
      this.prisma.registryBranch.findMany({ where: { organizationId } }),
      this.prisma.registryFacility.findMany({ where: { id: { in: facilityIds } } }),
    ]);
    const refs = [organizationId, ...facilityIds, ...branches.map((b) => b.id)];
    const [incoming, registrations, credentials, mappings, links, affiliations, travel] = await Promise.all([
      this.prisma.identityRelationship.findMany({ where: { targetId: { in: refs }, targetKind: { in: ['ORGANIZATION', 'FACILITY', 'BRANCH'] }, status: { in: OPEN } }, orderBy: { createdAt: 'desc' } }),
      this.prisma.identityRegistration.findMany({ where: { entityId: { in: refs } } }),
      this.prisma.identityCredential.findMany({ where: { subjectId: { in: refs }, subjectKind: { in: ['ORGANIZATION', 'FACILITY', 'BRANCH'] } } }),
      this.prisma.identityMapping.findMany({ where: { canonicalId: { in: refs } } }),
      this.prisma.professionalLink.findMany({ where: { orgRef: { in: refs } } }),
      this.prisma.registryAffiliation.findMany({ where: { facilityId: { in: facilityIds }, status: { in: ['REQUESTED', 'ACTIVE', 'SUSPENDED'] } } }),
      this.marketOwned.travelAgreement.findMany({ where: { counterpartyId: { in: refs } }, orderBy: { createdAt: 'desc' } }),
    ]);
    const people = incoming.filter((r) => PEOPLE.includes(r.type));
    const partnerRows = [...own.filter((r) => ['CONTRACTS_WITH', 'COORDINATES_WITH'].includes(r.type)), ...incoming.filter((r) => ['CONTRACTS_WITH', 'COORDINATES_WITH'].includes(r.type))];
    const pracIds = [...affiliations.map((a) => a.practitionerId), ...[...people, ...partnerRows].filter((r) => r.sourceKind === 'PRACTITIONER').map((r) => r.sourceId)];
    const orgIds = partnerRows.flatMap((r) => [r.sourceKind === 'ORGANIZATION' ? r.sourceId : '', r.targetKind === 'ORGANIZATION' ? r.targetId : '']);
    const [practitioners, partners] = await Promise.all([
      this.prisma.registryPractitioner.findMany({ where: { id: { in: pracIds } }, select: { id: true, nameEn: true, nameAr: true, specialty: true, status: true, licenceValidTo: true } }),
      this.prisma.masterOrganization.findMany({ where: { id: { in: orgIds } }, select: { id: true, legalName: true, legalNameAr: true } }),
    ]);
    const nameOf = (kind: string, id: string) => {
      if (kind === 'PRACTITIONER') { const p = practitioners.find((x) => x.id === id); return { nameEn: p?.nameEn ?? null, nameAr: p?.nameAr ?? null }; }
      if (kind === 'ORGANIZATION') { const o = partners.find((x) => x.id === id); return { nameEn: o?.legalName ?? null, nameAr: o?.legalNameAr ?? null }; }
      return { nameEn: null, nameAr: null };
    };
    const soon = (at: Date | null) => !!at && at.getTime() - Date.now() <= SOON;
    const exceptions = [
      ...credentials.filter((c) => ['SUSPENDED', 'REVOKED', 'EXPIRED'].includes(c.status) || soon(c.expiresAt)).map((c) => ({ kind: 'CREDENTIAL', ref: c.type, status: c.status, at: c.expiresAt })),
      ...[...own, ...incoming].filter((r) => r.status === 'SUSPENDED' || soon(r.validTo)).map((r) => ({ kind: 'RELATIONSHIP', ref: r.type, status: r.status, at: r.validTo })),
      ...facilities.filter((f) => soon(f.licenceValidTo)).map((f) => ({ kind: 'FACILITY_LICENCE', ref: f.nameEn, status: f.status, at: f.licenceValidTo })),
    ];
    const group = money ? await this.finance.consolidated([
      { kind: 'ORGANIZATION', id: organizationId, nameEn: org.legalName, nameAr: org.legalNameAr },
      ...facilities.map((f) => ({ kind: 'FACILITY', id: f.id, nameEn: f.nameEn, nameAr: f.nameAr })),
      ...branches.map((b) => ({ kind: 'BRANCH', id: b.id, nameEn: b.nameEn, nameAr: b.nameAr })),
    ].map((m) => ({ ...m, productRefs: mappings.filter((x) => x.canonicalId === m.id && x.status === 'ACTIVE' && ['ORGANIZATION', 'FACILITY', 'BRANCH'].includes(x.entityType)).map((x) => ({ sources: PRODUCT_EARNING_SOURCES[x.product] ?? [], orgRef: x.localId })) }))) : null;
    return {
      organization: { id: org.id, legalName: org.legalName, legalNameAr: org.legalNameAr, tradingNames: org.tradingNames, classifications: org.classifications, market: org.market, status: org.status, registrationAuthority: org.registrationAuthority, registrationNumber: org.registrationNumber },
      access: { manageStaff: manage, viewFinance: money },
      legalRegistrations: registrations.map((r) => ({ entityId: r.entityId, authority: r.authority, scheme: r.scheme, value: r.value, status: r.status, validTo: r.validTo })),
      facilities: facilities.map((f) => ({ id: f.id, nameEn: f.nameEn, nameAr: f.nameAr, kind: f.kind, status: f.status })),
      branches: branches.map((b) => ({ id: b.id, nameEn: b.nameEn, nameAr: b.nameAr, status: b.status })),
      subscriptions: own.filter((r) => r.type === 'SUBSCRIBES_TO').map((r) => ({ product: r.targetId, status: r.status, validTo: r.validTo })),
      products: [...new Set([...own.filter((r) => r.type === 'SUBSCRIBES_TO' && r.status === 'ACTIVE').map((r) => r.targetId), ...mappings.map((m) => m.product), ...links.map((l) => l.product)])],
      integrations: [
        ...mappings.map((m) => ({ product: m.product, kind: 'IDENTITY_MAPPING', entityType: m.entityType, status: m.status, lastSyncAt: null as Date | null })),
        ...links.map((l) => ({ product: l.product, kind: 'CALENDAR_LINK', entityType: 'PRACTITIONER', status: 'ACTIVE', lastSyncAt: l.lastSyncAt })),
      ],
      members: manage ? people.map((r) => ({ relationshipId: r.id, kind: r.sourceKind, ...nameOf(r.sourceKind, r.sourceId), account: r.sourceKind === 'ACCOUNT' ? r.sourceId : null, role: r.type, permissions: r.permissions, status: r.status, validTo: r.validTo, targetId: r.targetId })) : null,
      affiliations: affiliations.map((a) => ({ practitionerId: a.practitionerId, ...nameOf('PRACTITIONER', a.practitionerId), facilityId: a.facilityId, status: a.status, validTo: a.validTo })),
      partners: partnerRows.map((r) => {
        const outward = r.sourceKind === 'ORGANIZATION' && r.sourceId === organizationId;
        const [kind, id] = outward ? [r.targetKind, r.targetId] : [r.sourceKind, r.sourceId];
        return { type: r.type, kind, id, ...nameOf(kind, id), status: r.status, validTo: r.validTo };
      }),
      contracts: manage ? [
        ...[...own, ...incoming].filter((r) => r.agreementRef).map((r) => ({ kind: r.type, reference: r.agreementRef as string, status: r.status, validFrom: r.validFrom, validTo: r.validTo })),
        ...travel.map((t) => ({ kind: 'MEDICAL_TRAVEL_AGREEMENT', reference: `${t.agreementRef} v${t.version}`, status: t.status, validFrom: t.validFrom, validTo: t.validTo })),
      ] : null,
      credentials: credentials.map((c) => ({ type: c.type, issuer: c.issuer, status: c.status, expiresAt: c.expiresAt, subjectKind: c.subjectKind })),
      consolidated: group?.totals ?? null,
      consolidatedMembers: group?.members ?? null,
      consolidatedSources: group?.sources ?? null,
      finance: money ? await Promise.all(facilityIds.map(async (id) => ({ facilityId: id, totals: (await this.finance.organization(id)).totals }))) : null,
      exceptions,
    };
  }

  /** The facility scheduling screens accept either the operations grant or a SCHEDULE relationship through the operating organisation. */
  async maySchedule(sub: string, facilityId: string): Promise<boolean> {
    if (await this.marketOwned.surgicalActorScope.findFirst({ where: { sub, kind: 'FACILITY', ref: facilityId, active: true }, select: { id: true } })) return true;
    const operators = await this.prisma.identityRelationship.findMany({ where: { type: 'OPERATES', targetKind: 'FACILITY', targetId: facilityId, status: 'ACTIVE' } });
    for (const o of operators) if ((await this.identity.authorize(this.prisma, sub, 'SCHEDULE', { organizationId: o.sourceId, facilityId })).allowed) return true;
    return false;
  }

  /** Who may read and answer a provider's reviews: whoever schedules the hospital, or an active member of the travel agency. */
  async mayAnswer(sub: string, providerType: string, ref: string): Promise<void> {
    if (providerType === 'HOSPITAL') { await this.facility(sub, ref); return; }
    if (providerType === 'TRAVEL_AGENCY' && (await this.marketOwned.travelAgencyMember.findFirst({ where: { agencyId: ref, sub, active: true }, select: { id: true } }))) return;
    throw forbidden('ORGANIZATION_SCOPE_FORBIDDEN', 'Not authorised for this organisation');
  }

  async facility(sub: string, facilityId: string) {
    const f = await this.prisma.registryFacility.findUnique({ where: { id: facilityId } });
    if (!f) throw notFound('REGISTRY_RECORD_NOT_FOUND', 'Facility not found');
    if (!(await this.maySchedule(sub, facilityId))) throw forbidden('ORGANIZATION_SCOPE_FORBIDDEN', 'Not authorised for this organisation');
    return f;
  }
}
