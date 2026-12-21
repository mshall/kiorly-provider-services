import { MARKETPLACE_OWNED_ACCESS, type MarketplaceOwnedAccess } from '@kiorly/platform/common/ports/owner-reads.port';
import { Injectable, Inject, Optional } from '@nestjs/common';
import { Prisma } from '@kiorly/prisma-client';
import { OWNER_ACCESS_FLOW, runOwnerAccessTx, type OwnerAccessFlow } from '@kiorly/platform/service-ports/service-ports-public';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { evaluateEligibility } from './eligibility';

type Db = Prisma.TransactionClient | PrismaService;
type Kind = 'practitioner' | 'facility';

/** Writes here are authorised by the caller's operation policy; the relationship rules (maker is not checker, nobody approves themselves) are enforced here. */
@Injectable()
export class ProviderRegistryService {
  constructor(private readonly prisma: PrismaService, @Inject(MARKETPLACE_OWNED_ACCESS) private readonly marketAccess: MarketplaceOwnedAccess, @Optional() @Inject(OWNER_ACCESS_FLOW) private readonly ownerFlow?: OwnerAccessFlow) {}

  private audit(db: Db, u: AuthUser, action: string, resource: string, resourceId: string, detail: Record<string, unknown> = {}) {
    return db.auditLog.create({ data: { actor: u.sub, action, resource, resourceId, metadata: detail as Prisma.InputJsonValue } });
  }

  private async unique<T>(code: string, fn: () => Promise<T>): Promise<T> {
    try { return await fn(); } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw conflict(code, 'A matching record already exists; review it instead of creating another');
      throw e;
    }
  }

  async registerPractitioner(u: AuthUser, input: { profession?: string; displayName?: string; titles?: string[]; subSpecialties?: string[]; languages?: string[]; market: string; nameEn: string; nameAr: string; specialty: string; licenceAuthority: string; licenceNumber: string; licenceValidTo?: string; accountSub?: string }) {
    const licenceValidTo = input.licenceValidTo ? new Date(input.licenceValidTo) : null;
    const row = await this.unique('PRACTITIONER_ALREADY_REGISTERED', () => this.prisma.registryPractitioner.create({ data: { ...input, licenceValidTo, createdBy: u.sub } }));
    await this.audit(this.prisma, u, 'registry.practitioner_registered', 'RegistryPractitioner', row.id);
    return row;
  }

  async registerFacility(u: AuthUser, input: { id?: string; parentId?: string; market: string; kind: string; nameEn: string; nameAr: string; licenceAuthority: string; licenceNumber: string; licenceValidTo?: string; procedureCapabilities?: string[] }) {
    if (input.parentId && !(await this.prisma.registryFacility.findUnique({ where: { id: input.parentId } }))) throw notFound('FACILITY_NOT_FOUND', 'Parent facility not found');
    const licenceValidTo = input.licenceValidTo ? new Date(input.licenceValidTo) : null;
    const row = await this.unique('FACILITY_ALREADY_REGISTERED', () => this.prisma.registryFacility.create({ data: { ...input, licenceValidTo, createdBy: u.sub } }));
    await this.audit(this.prisma, u, 'registry.facility_registered', 'RegistryFacility', row.id);
    return row;
  }

  /** Verify, suspend or reinstate. Verification needs a different person than the one who registered the record. */
  async setStatus(u: AuthUser, kind: Kind, id: string, status: 'VERIFIED' | 'SUSPENDED', reason: string) {
    return this.prisma.$transaction(async (tx) => {
      const find = kind === 'practitioner' ? tx.registryPractitioner.findUnique({ where: { id } }) : tx.registryFacility.findUnique({ where: { id } });
      const row = await find;
      if (!row) throw notFound('REGISTRY_RECORD_NOT_FOUND', 'Registry record not found');
      if (row.status === 'MERGED') throw conflict('REGISTRY_RECORD_MERGED', 'This record was merged into another; use the surviving record');
      if (status === 'VERIFIED' && row.createdBy === u.sub) throw forbidden('MAKER_CHECKER_SAME_PRINCIPAL', 'The person who registered a record cannot verify it');
      const data = { status, ...(status === 'VERIFIED' ? { verifiedBy: u.sub } : {}) };
      const next = kind === 'practitioner' ? await tx.registryPractitioner.update({ where: { id }, data }) : await tx.registryFacility.update({ where: { id }, data });
      await this.audit(tx, u, `registry.${kind}_${status.toLowerCase()}`, kind === 'practitioner' ? 'RegistryPractitioner' : 'RegistryFacility', id, { from: row.status, reason });
      return next;
    });
  }

  /**
   * Account claiming (identity-access owns the claim and its approval; call inside that transaction and audit it there). Links only a record with no account,
   * never a merged one, and never a second record for the same account.
   */
  async linkAccount(db: Db, practitionerId: string, accountSub: string): Promise<boolean> {
    if (await db.registryPractitioner.findUnique({ where: { accountSub } })) return false;
    const r = await db.registryPractitioner.updateMany({ where: { id: practitionerId, accountSub: null, status: { not: 'MERGED' } }, data: { accountSub } });
    return r.count === 1;
  }

  /** The publishable part of a verified practitioner: no account, licence evidence or contact data. Anything else reads as absent. */
  async publicProfile(id: string) {
    const p = await this.prisma.registryPractitioner.findUnique({ where: { id } });
    if (!p || p.status !== 'VERIFIED') throw notFound('REGISTRY_RECORD_NOT_FOUND', 'Registry record not found');
    return { id: p.id, market: p.market, nameEn: p.nameEn, nameAr: p.nameAr, displayName: p.displayName, titles: p.titles, profession: p.profession, specialty: p.specialty, subSpecialties: p.subSpecialties, languages: p.languages };
  }

  async requestAffiliation(u: AuthUser, practitionerId: string, facilityId: string, validTo?: string) {
    const [p, f] = await Promise.all([this.prisma.registryPractitioner.findUnique({ where: { id: practitionerId } }), this.prisma.registryFacility.findUnique({ where: { id: facilityId } })]);
    if (!p || !f) throw notFound('REGISTRY_RECORD_NOT_FOUND', 'Practitioner or facility not found');
    if (p.status === 'MERGED' || f.status === 'MERGED') throw conflict('REGISTRY_RECORD_MERGED', 'This record was merged into another; use the surviving record');
    const row = await this.unique('AFFILIATION_ALREADY_OPEN', () => this.prisma.registryAffiliation.create({ data: { practitionerId, facilityId, validTo: validTo ? new Date(validTo) : null, requestedBy: u.sub } }));
    await this.audit(this.prisma, u, 'registry.affiliation_requested', 'RegistryAffiliation', row.id);
    return row;
  }

  /** A facility's affiliation requests and links, with the publishable name of each practitioner. The caller authorizes the facility partner. */
  async affiliationsFor(facilityId: string) {
    const rows = await this.prisma.registryAffiliation.findMany({ where: { facilityId }, orderBy: { createdAt: 'desc' }, take: 200 });
    const people = await this.prisma.registryPractitioner.findMany({ where: { id: { in: rows.map((r) => r.practitionerId) } }, select: { id: true, nameEn: true, nameAr: true, specialty: true } });
    return rows.map((r) => ({ id: r.id, status: r.status, validTo: r.validTo, practitioner: people.find((p) => p.id === r.practitionerId) ?? null }));
  }

  private async affiliationAt(db: Db, facilityId: string, affiliationId: string) {
    const a = await db.registryAffiliation.findUnique({ where: { id: affiliationId } });
    // Another facility's affiliation reads as absent: a partner learns nothing about it.
    if (!a || a.facilityId !== facilityId) throw notFound('AFFILIATION_NOT_FOUND', 'Affiliation not found');
    const p = await db.registryPractitioner.findUniqueOrThrow({ where: { id: a.practitionerId } });
    if (p.status === 'MERGED') throw conflict('REGISTRY_RECORD_MERGED', 'This record was merged into another; use the surviving record');
    return { a, p };
  }

  async decideAffiliation(u: AuthUser, facilityId: string, affiliationId: string, decision: 'ACTIVE' | 'REJECTED') {
    return this.prisma.$transaction(async (tx) => {
      const { a, p } = await this.affiliationAt(tx, facilityId, affiliationId);
      if (p.accountSub === u.sub || a.requestedBy === u.sub) throw forbidden('AFFILIATION_SELF_APPROVAL', 'The facility must confirm through someone other than the practitioner or the requester');
      const changed = await tx.registryAffiliation.updateMany({ where: { id: affiliationId, status: 'REQUESTED' }, data: { status: decision, decidedBy: u.sub } });
      if (!changed.count) throw conflict('AFFILIATION_NOT_PENDING', 'The affiliation is no longer waiting for a decision');
      await this.audit(tx, u, `registry.affiliation_${decision.toLowerCase()}`, 'RegistryAffiliation', affiliationId);
      return tx.registryAffiliation.findUniqueOrThrow({ where: { id: affiliationId } });
    });
  }

  async grantPrivilege(u: AuthUser, facilityId: string, affiliationId: string, input: { procedureId: string; evidenceRef: string; validTo?: string }) {
    const { a, p } = await this.affiliationAt(this.prisma, facilityId, affiliationId);
    if (a.status !== 'ACTIVE') throw conflict('AFFILIATION_NOT_ACTIVE', 'Privileges need an active affiliation');
    if (p.accountSub === u.sub) throw forbidden('PRIVILEGE_SELF_GRANT', 'A practitioner cannot grant their own privileges');
    const facility = await this.prisma.registryFacility.findUniqueOrThrow({ where: { id: facilityId } });
    if (!facility.procedureCapabilities.includes(input.procedureId)) throw badRequest('FACILITY_PROCEDURE_NOT_SUPPORTED', 'The facility does not offer this procedure');
    const row = await this.unique('PRIVILEGE_ALREADY_OPEN', () => this.prisma.registryPrivilege.create({ data: { affiliationId, procedureId: input.procedureId, evidenceRef: input.evidenceRef, validTo: input.validTo ? new Date(input.validTo) : null, grantedBy: u.sub } }));
    await this.audit(this.prisma, u, 'registry.privilege_granted', 'RegistryPrivilege', row.id, { procedureId: input.procedureId });
    return row;
  }

  /** Ending a relationship blocks new bookings through eligibility. Existing cases are listed for a person to review; nothing is cancelled. */
  async endAffiliation(u: AuthUser, affiliationId: string, status: 'SUSPENDED' | 'REVOKED', reason: string) {
    return runOwnerAccessTx(this.ownerFlow, this.prisma, async (tx) => {
      const changed = await tx.registryAffiliation.updateMany({ where: { id: affiliationId, status: { in: ['REQUESTED', 'ACTIVE', 'SUSPENDED'] } }, data: { status, reason } });
      if (!changed.count) throw notFound('AFFILIATION_NOT_FOUND', 'No open affiliation with this id');
      const a = await tx.registryAffiliation.findUniqueOrThrow({ where: { id: affiliationId } });
      const p = await tx.registryPractitioner.findUniqueOrThrow({ where: { id: a.practitionerId } });
      const affected = p.accountSub
        ? (await this.marketAccess.surgicalCase(tx).findMany({ where: { clinicianRef: p.accountSub, facilityRef: a.facilityId }, select: { id: true } })).map((c) => c.id)
        : [];
      await this.audit(tx, u, `registry.affiliation_${status.toLowerCase()}`, 'RegistryAffiliation', affiliationId, { reason, casesToReview: affected });
      return { affiliation: a, casesToReview: affected };
    });
  }

  /** `practitioner` is either the registry id or the linked account subject. */
  async eligibility(db: Db, q: { practitionerId?: string; accountSub?: string; facilityId: string; procedureId: string | null; market: string }, at: Date) {
    const practitioner = q.practitionerId
      ? await db.registryPractitioner.findUnique({ where: { id: q.practitionerId } })
      : q.accountSub ? await db.registryPractitioner.findUnique({ where: { accountSub: q.accountSub } }) : null;
    const facility = await db.registryFacility.findUnique({ where: { id: q.facilityId } });
    const affiliation = practitioner && facility
      ? await db.registryAffiliation.findFirst({ where: { practitionerId: practitioner.id, facilityId: facility.id }, orderBy: { createdAt: 'desc' } })
      : null;
    const privilege = affiliation && q.procedureId
      ? await db.registryPrivilege.findFirst({ where: { affiliationId: affiliation.id, procedureId: q.procedureId }, orderBy: { createdAt: 'desc' } })
      : null;
    return evaluateEligibility({ market: q.market, procedureId: q.procedureId, practitioner, facility, affiliation, privilege }, at);
  }

  check(q: { practitionerId: string; facilityId: string; procedureId: string | null; market: string }, at: Date) {
    return this.eligibility(this.prisma, q, at);
  }

  /** Server-side gate for consequential writes; call it inside the writing transaction. */
  async assertEligible(db: Db, q: { accountSub: string; facilityId: string; procedureId: string | null; market: string }, at: Date) {
    const d = await this.eligibility(db, q, at);
    if (!d.eligible) throw conflict('SURGICAL_NOT_ELIGIBLE', 'This practitioner, facility and procedure combination is not eligible', { reasons: d.reasons });
  }
}
