import { Injectable } from '@nestjs/common';
import { badRequest, conflict, forbidden } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';

export const EARNING_KINDS = ['CONSULTATION', 'PROFESSIONAL_SERVICE', 'SURGEON_FEE', 'HOSPITAL_PAYMENT', 'AGENCY_PAYMENT', 'TELEMEDICINE', 'ADJUSTMENT', 'REFUND'] as const;

export interface EarningInput { practitionerId: string; orgRef: string; source: string; sourceRef: string; kind: (typeof EARNING_KINDS)[number]; amountMinor: number; currency: string; status: 'EXPECTED' | 'SETTLED'; occurredAt: Date; settledAt?: Date }

/** Earning sources each product may write under its own organisation ids. */
export const PRODUCT_EARNING_SOURCES: Record<string, string[]> = { KIORLY_CLINIC: ['CLINIC', 'NURSE', 'TELEMEDICINE', 'HOSPITAL'], KIORLY_DENTAL: ['DENTAL'], KIORLY_NURSE: ['NURSE'] };
export interface GroupMember { id: string; productRefs: Array<{ sources: string[]; orgRef: string }> }

type Row = { kind: string; status: string; currency: string; amountMinor: number };
const totals = (rows: Row[]) => {
  const by: Record<string, { currency: string; outstandingMinor: number; settledMinor: number }> = {};
  for (const r of rows) {
    const t = (by[r.currency] ??= { currency: r.currency, outstandingMinor: 0, settledMinor: 0 });
    if (r.status === 'SETTLED') t.settledMinor += r.amountMinor; else t.outstandingMinor += r.amountMinor;
  }
  return Object.values(by);
};

/**
 * Two views over the same facts that never merge: a practitioner sees their own money from every organisation; an organisation sees only what concerns itself.
 * No other revenue of an organisation, and no other organisation of a practitioner, is reachable from either.
 */
@Injectable()
export class ProfessionalFinanceService {
  constructor(private readonly prisma: PrismaService) {}

  /** The only writer: the domain that owns the money calls this. Re-sending the same fact is harmless; changing the amount is refused (post an adjustment). */
  async recordEarning(e: EarningInput) {
    if (!Number.isInteger(e.amountMinor)) throw badRequest('INVALID_AMOUNT', 'Amounts are whole minor units');
    const key = { source_sourceRef_kind: { source: e.source, sourceRef: e.sourceRef, kind: e.kind } };
    const prior = await this.prisma.professionalEarning.findUnique({ where: key });
    if (prior && (prior.amountMinor !== e.amountMinor || prior.currency !== e.currency || prior.practitionerId !== e.practitionerId || prior.orgRef !== e.orgRef)) {
      throw conflict('EARNING_IMMUTABLE', 'This entry exists with different facts; record an adjustment');
    }
    const settledAt = e.status === 'SETTLED' ? (e.settledAt ?? new Date()) : null;
    return this.prisma.professionalEarning.upsert({ where: key, create: { ...e, settledAt }, update: prior?.status === 'SETTLED' ? {} : { status: e.status, settledAt } });
  }

  async personal(practitionerId: string) {
    const rows = await this.prisma.professionalEarning.findMany({ where: { practitionerId }, orderBy: { occurredAt: 'desc' }, take: 500 });
    return { view: 'PERSONAL', totals: totals(rows), entries: rows.map(({ practitionerId: _p, ...r }) => r) };
  }

  async assertFinanceGrant(sub: string, orgRef: string) {
    if (!(await this.prisma.professionalFinanceGrant.findUnique({ where: { sub_orgRef: { sub, orgRef } } }))) {
      throw forbidden('ORGANIZATION_FINANCE_FORBIDDEN', 'You do not have financial access for this organisation');
    }
  }

  async organization(orgRef: string) {
    const rows = await this.prisma.professionalEarning.findMany({ where: { orgRef }, orderBy: { occurredAt: 'desc' }, take: 500 });
    return { view: 'ORGANIZATION', orgRef, totals: totals(rows), entries: rows.map((r) => ({ id: r.id, practitionerId: r.practitionerId, kind: r.kind, amountMinor: r.amountMinor, currency: r.currency, status: r.status, occurredAt: r.occurredAt, settledAt: r.settledAt })) };
  }

  /**
   * Group view of professional payments: a plain sum by currency over the organisation's members (itself, its facilities and branches), including what a
   * product filed under its own organisation id when that id is mapped to a member. Each entry counts once, for one member, so the members add up to the
   * total. No currency conversion and no intercompany elimination: those need an accounting treatment a finance owner has not approved.
   */
  async consolidated<M extends GroupMember>(members: M[]) {
    const where = members.flatMap((m) => [{ orgRef: m.id }, ...m.productRefs.map((r) => ({ source: { in: r.sources }, orgRef: r.orgRef }))]);
    const rows = where.length ? await this.prisma.professionalEarning.findMany({ where: { OR: where }, select: { source: true, orgRef: true, kind: true, status: true, currency: true, amountMinor: true } }) : [];
    const owner = (r: { source: string; orgRef: string }) => members.find((m) => m.id === r.orgRef) ?? members.find((m) => m.productRefs.some((p) => p.orgRef === r.orgRef && p.sources.includes(r.source)));
    return {
      totals: totals(rows),
      members: members.map(({ productRefs: _p, ...m }) => ({ ...m, totals: totals(rows.filter((r) => owner(r)?.id === m.id)) })),
      sources: [...new Set(rows.map((r) => r.source))].sort(),
    };
  }

  grant(actor: string, sub: string, orgRef: string, active: boolean) {
    if (active) return this.prisma.professionalFinanceGrant.upsert({ where: { sub_orgRef: { sub, orgRef } }, create: { sub, orgRef, grantedBy: actor }, update: { grantedBy: actor } });
    return this.prisma.professionalFinanceGrant.deleteMany({ where: { sub, orgRef } });
  }
}
