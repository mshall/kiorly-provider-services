import { Injectable, OnModuleInit, Inject } from '@nestjs/common';
import { MARKETPLACE_OWNED_READS, type MarketplaceOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { IdentitySupport } from '@kiorly/platform/relationships/relationships-public';
import { ProfessionalWorkspaceService, type Task } from './workspace.service';

const DAY = 86_400_000;
const SOON = 60 * DAY;

/** Contracts, memberships, roles and notifications of the signed-in account. Everything is read from its source; only "seen" is stored here. */
@Injectable()
export class ProfessionalInboxService implements OnModuleInit {
  constructor(private readonly prisma: PrismaService, private readonly identity: IdentitySupport, private readonly workspace: ProfessionalWorkspaceService, @Inject(MARKETPLACE_OWNED_READS) private readonly marketOwned: MarketplaceOwnedReads) {}

  onModuleInit() { this.workspace.addTaskSource((who) => this.tasks(who)); }

  private async relationshipsOf(sub: string) {
    const subjects = await this.identity.subjectsOf(this.prisma, sub);
    const mine = subjects.map((s) => ({ sourceKind: s.kind, sourceId: s.id }));
    const rows = await this.prisma.identityRelationship.findMany({ where: { OR: mine, status: { in: ['PENDING_COUNTERPARTY', 'UNDER_VERIFICATION', 'ACTIVE', 'SUSPENDED'] } }, orderBy: { createdAt: 'desc' } });
    const ids = rows.map((r) => r.targetId);
    const [orgs, facilities] = await Promise.all([
      this.prisma.masterOrganization.findMany({ where: { id: { in: ids } }, select: { id: true, legalName: true, legalNameAr: true } }),
      this.prisma.registryFacility.findMany({ where: { id: { in: ids } }, select: { id: true, nameEn: true, nameAr: true } }),
    ]);
    return rows.map((r) => {
      const o = orgs.find((x) => x.id === r.targetId), f = facilities.find((x) => x.id === r.targetId);
      return { ...r, nameEn: o?.legalName ?? f?.nameEn ?? null, nameAr: o?.legalNameAr ?? f?.nameAr ?? null };
    });
  }

  /** Memberships and contracts of this person, never anyone else's. */
  async memberships(sub: string) {
    return (await this.relationshipsOf(sub)).map((r) => ({ id: r.id, type: r.type, targetKind: r.targetKind, targetId: r.targetId, nameEn: r.nameEn, nameAr: r.nameAr, status: r.status, agreementRef: r.agreementRef, validFrom: r.validFrom, validTo: r.validTo, permissions: r.permissions }));
  }

  /**
   * The hats this account can wear. A mode only chooses which screens open; every request is still authorised on its own.
   * The patient mode carries no professional data and the professional modes carry no health records.
   */
  async roles(sub: string) {
    const [p, rels, scopes, agencies] = await Promise.all([
      this.prisma.registryPractitioner.findUnique({ where: { accountSub: sub } }),
      this.relationshipsOf(sub),
      // D12: Marketplace-owned reads must not fail the whole role discovery when Marketplace is down.
      this.marketOwned.surgicalActorScope.findMany({ where: { sub, kind: 'FACILITY', active: true } }).catch(() => []),
      this.marketOwned.travelAgencyMember.findMany({ where: { sub, active: true } }).catch(() => []),
    ]);
    const [facilities, agencyRows] = await Promise.all([
      this.prisma.registryFacility.findMany({ where: { id: { in: scopes.map((s) => s.ref) } } }),
      this.marketOwned.travelAgency.findMany({ where: { id: { in: agencies.map((a) => a.agencyId) } } }).catch(() => []),
    ]);
    const out: Array<{ mode: string; ref: string | null; nameEn: string | null; nameAr: string | null; path: string }> = [{ mode: 'PATIENT', ref: null, nameEn: null, nameAr: null, path: '/my-care' }];
    if (p) out.push({ mode: 'PRACTITIONER', ref: p.id, nameEn: p.nameEn, nameAr: p.nameAr, path: '/pro' });
    for (const r of rels.filter((x) => x.status === 'ACTIVE' && x.targetKind === 'ORGANIZATION' && x.permissions.includes('VIEW_ORG'))) {
      if (out.some((x) => x.ref === r.targetId)) continue;
      out.push({ mode: r.type === 'OWNS' ? 'OWNER' : r.permissions.includes('MANAGE_STAFF') ? 'ORG_ADMIN' : 'ORG_MEMBER', ref: r.targetId, nameEn: r.nameEn, nameAr: r.nameAr, path: `/pro/legal/${r.targetId}` });
    }
    for (const f of facilities) out.push({ mode: 'FACILITY', ref: f.id, nameEn: f.nameEn, nameAr: f.nameAr, path: `/pro/organizations/${f.id}` });
    for (const a of agencyRows) out.push({ mode: 'AGENCY', ref: a.id, nameEn: a.nameEn, nameAr: a.nameAr, path: '/medical-travel/agency' });
    return out;
  }

  /** Approvals waiting on this person, agreements about to end, money still owed, and what products pushed. */
  async tasks(who: { sub: string; practitionerId: string }): Promise<Task[]> {
    if (!who.sub) return [];
    const [rels, earnings, notices, credentials] = await Promise.all([
      this.relationshipsOf(who.sub),
      this.prisma.professionalEarning.findMany({ where: { practitionerId: who.practitionerId, status: 'EXPECTED', occurredAt: { lt: new Date(Date.now() - 30 * DAY) } }, take: 50 }),
      this.prisma.professionalNotice.findMany({ where: { practitionerId: who.practitionerId, resolvedAt: null }, orderBy: { createdAt: 'desc' }, take: 100 }),
      this.prisma.identityCredential.findMany({ where: { subjectKind: 'PRACTITIONER', subjectId: who.practitionerId } }),
    ]);
    const out: Task[] = [];
    for (const r of rels) {
      const org = { product: 'KIORLY', orgRef: r.targetId, orgNameEn: r.nameEn, orgNameAr: r.nameAr, link: null };
      if (r.status === 'PENDING_COUNTERPARTY' && r.requestedSide === 'TARGET') out.push({ id: `invitation:${r.id}`, kind: 'INVITATION_PENDING', severity: 'WARNING', dueAt: null, ...org });
      if (r.status === 'ACTIVE' && r.validTo && r.validTo.getTime() - Date.now() <= SOON) out.push({ id: `contract:${r.id}`, kind: 'CONTRACT_RENEWAL', severity: 'WARNING', dueAt: r.validTo, ...org });
    }
    for (const c of credentials.filter((x) => x.expiresAt && x.expiresAt.getTime() - Date.now() <= SOON && x.status === 'VERIFIED')) {
      out.push({ id: `credential:${c.id}`, kind: 'CREDENTIAL_EXPIRY', severity: 'WARNING', product: 'KIORLY', orgRef: null, orgNameEn: c.issuer, orgNameAr: c.issuer, dueAt: c.expiresAt, link: null });
    }
    if (earnings.length) out.push({ id: `settlements:${who.practitionerId}`, kind: 'PAYMENTS_OUTSTANDING', severity: 'INFO', product: 'KIORLY', orgRef: null, orgNameEn: null, orgNameAr: null, dueAt: null, link: '/pro/finance' });
    for (const n of notices) out.push({ id: `notice:${n.id}`, kind: 'NOTICE', severity: 'INFO', product: n.source, orgRef: n.orgRef, orgNameEn: null, orgNameAr: null, titleEn: n.titleEn, titleAr: n.titleAr, dueAt: n.dueAt, link: null });
    return out;
  }

  async notifications(practitioner: Parameters<ProfessionalWorkspaceService['tasks']>[0]) {
    const [tasks, read] = await Promise.all([this.workspace.tasks(practitioner), this.prisma.professionalNoticeRead.findMany({ where: { sub: practitioner.accountSub ?? '' } })]);
    const seen = new Set(read.map((r) => r.key));
    const items = tasks.map((t) => ({ ...t, read: seen.has(t.id) }));
    return { unread: items.filter((i) => !i.read).length, items };
  }

  async markRead(sub: string, keys: string[]) {
    await this.prisma.professionalNoticeRead.createMany({ data: keys.map((key) => ({ sub, key })), skipDuplicates: true });
    return { read: keys.length };
  }
}
