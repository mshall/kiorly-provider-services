import { Injectable, Inject } from '@nestjs/common';
import { MARKETPLACE_OWNED_READS, type MarketplaceOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ProfessionalCalendarService } from './calendar.service';
import { ProfessionalFinanceService } from './finance.service';

export interface Task {
  id: string;
  kind: string;
  severity: 'INFO' | 'WARNING' | 'URGENT';
  /** Where the work lives; acting on a task always happens there. */
  product: string;
  orgRef: string | null;
  orgNameEn: string | null;
  orgNameAr: string | null;
  dueAt: Date | null;
  link: string | null;
  /** Only product notifications carry their own words; derived tasks are named from `kind`. */
  titleEn?: string;
  titleAr?: string;
}
export type TaskSource = (who: { sub: string; practitionerId: string }) => Promise<Task[]>;

const DAY = 86_400_000;
export const EXPIRY_WARNING_DAYS = 60;
const DONE_JOURNEYS = ['CLOSED', 'CANCELLED', 'COMPLETED'];
const ASSESSMENT_DONE = ['COMPLETED', 'PROPOSED', 'UNSUITABLE', 'REFERRED'];
const IN_RECOVERY = ['IN_PROGRESS', 'ESCALATED', 'FOLLOW_UP_IN_PROGRESS'];

type Practitioner = { id: string; accountSub: string | null; nameEn: string; nameAr: string; specialty: string; market: string; status: string; licenceAuthority: string; licenceNumber: string; licenceValidTo: Date | null };

@Injectable()
export class ProfessionalWorkspaceService {
  private readonly sources: TaskSource[] = [];
  constructor(private readonly prisma: PrismaService, private readonly calendar: ProfessionalCalendarService, private readonly finance: ProfessionalFinanceService, @Inject(MARKETPLACE_OWNED_READS) private readonly marketOwned: MarketplaceOwnedReads) {}

  /** Other modules add their own tasks here; they are derived on read, never copied. */
  addTaskSource(source: TaskSource) { this.sources.push(source); }

  private expiry(base: Omit<Task, 'severity' | 'dueAt'>, at: Date | null): Task[] {
    if (!at || at.getTime() - Date.now() > EXPIRY_WARNING_DAYS * DAY) return [];
    return [{ ...base, dueAt: at, severity: at.getTime() <= Date.now() ? 'URGENT' : 'WARNING' }];
  }

  private async relationships(practitionerId: string) {
    const affiliations = await this.prisma.registryAffiliation.findMany({ where: { practitionerId, status: { in: ['REQUESTED', 'ACTIVE', 'SUSPENDED'] } }, orderBy: { createdAt: 'desc' } });
    const [facilities, privileges] = await Promise.all([
      this.prisma.registryFacility.findMany({ where: { id: { in: affiliations.map((a) => a.facilityId) } } }),
      this.prisma.registryPrivilege.findMany({ where: { affiliationId: { in: affiliations.map((a) => a.id) } } }),
    ]);
    return affiliations.map((a) => {
      const f = facilities.find((x) => x.id === a.facilityId);
      return {
        id: a.id, status: a.status, validTo: a.validTo, facilityId: a.facilityId, facilityNameEn: f?.nameEn ?? null, facilityNameAr: f?.nameAr ?? null, facilityKind: f?.kind ?? null,
        privileges: privileges.filter((p) => p.affiliationId === a.id).map((p) => ({ id: p.id, procedureId: p.procedureId, status: p.status, validTo: p.validTo })),
      };
    });
  }

  /** Cases assigned to this clinician. Workflow state only: no intake, evidence or consent content leaves the surgical domain. */
  private async assignedCases(sub: string | null) {
    if (!sub) return [];
    const cases = await this.marketOwned.surgicalCase.findMany({
      where: { clinicianRef: sub, journeyStatus: { notIn: DONE_JOURNEYS } }, orderBy: { updatedAt: 'desc' }, take: 100,
      select: { id: true, patientDisplayRef: true, procedureId: true, facilityRef: true, journeyStatus: true, medicalReadiness: true, clinicalConsentRecorded: true, updatedAt: true, market: true },
    });
    const [procedures, facilities] = await Promise.all([
      this.marketOwned.surgicalProcedure.findMany({ where: { procedureId: { in: cases.map((c) => c.procedureId ?? '') } } }),
      this.prisma.registryFacility.findMany({ where: { id: { in: cases.map((c) => c.facilityRef ?? '') } } }),
    ]);
    return cases.map((c) => {
      const s = procedures.find((x) => x.procedureId === c.procedureId);
      const f = facilities.find((x) => x.id === c.facilityRef);
      return { ...c, procedureNameEn: s?.nameEn ?? null, procedureNameAr: s?.nameAr ?? null, facilityNameEn: f?.nameEn ?? null, facilityNameAr: f?.nameAr ?? null };
    });
  }

  async tasks(p: Practitioner): Promise<Task[]> {
    const [rel, cases, conflicts] = await Promise.all([this.relationships(p.id), this.assignedCases(p.accountSub), this.calendar.conflicts(p.id)]);
    const none = { orgRef: null, orgNameEn: null, orgNameAr: null };
    const out: Task[] = [...this.expiry({ id: `licence:${p.id}`, kind: 'LICENCE_EXPIRY', product: 'KIORLY', ...none, link: null }, p.licenceValidTo)];
    for (const a of rel) {
      const org = { orgRef: a.facilityId, orgNameEn: a.facilityNameEn, orgNameAr: a.facilityNameAr };
      if (a.status === 'REQUESTED') out.push({ id: `affiliation:${a.id}`, kind: 'AFFILIATION_PENDING', severity: 'INFO', product: 'KIORLY', ...org, dueAt: null, link: null });
      if (a.status !== 'ACTIVE') continue;
      out.push(...this.expiry({ id: `affiliation:${a.id}`, kind: 'AFFILIATION_EXPIRY', product: 'KIORLY', ...org, link: null }, a.validTo));
      for (const v of a.privileges.filter((x) => x.status === 'ACTIVE')) out.push(...this.expiry({ id: `privilege:${v.id}`, kind: 'PRIVILEGE_EXPIRY', product: 'KIORLY', ...org, link: null }, v.validTo));
    }
    for (const c of cases.filter((x) => x.medicalReadiness !== 'APPROVED')) {
      out.push({ id: `case:${c.id}`, kind: 'CASE_AWAITING_CLINICIAN', severity: 'WARNING', product: 'SURGICAL_CARE', orgRef: c.facilityRef, orgNameEn: c.facilityNameEn, orgNameAr: c.facilityNameAr, dueAt: null, link: `/surgical-care/cases/${c.id}` });
    }
    for (const { a } of conflicts) out.push({ id: `conflict:${a.id}`, kind: 'CALENDAR_CONFLICT', severity: 'URGENT', product: a.source, ...none, dueAt: a.startsAt, link: '/pro/calendar' });
    for (const source of this.sources) out.push(...(await source({ sub: p.accountSub ?? '', practitionerId: p.id })));
    const rank = { URGENT: 0, WARNING: 1, INFO: 2 };
    return out.sort((a, b) => rank[a.severity] - rank[b.severity] || (a.dueAt?.getTime() ?? Infinity) - (b.dueAt?.getTime() ?? Infinity));
  }

  async home(p: Practitioner) {
    const now = new Date();
    const [relationships, upcoming, tasks, money, orgs] = await Promise.all([
      this.relationships(p.id), this.calendar.entries(p.id, now, new Date(now.getTime() + 14 * DAY)), this.tasks(p), this.finance.personal(p.id),
      this.marketOwned.surgicalActorScope.findMany({ where: { sub: p.accountSub ?? '', kind: 'FACILITY', active: true } }),
    ]);
    const managed = await this.prisma.registryFacility.findMany({ where: { id: { in: orgs.map((o) => o.ref) } } });
    return {
      profile: { id: p.id, nameEn: p.nameEn, nameAr: p.nameAr, specialty: p.specialty, market: p.market, status: p.status, licenceAuthority: p.licenceAuthority, licenceNumber: p.licenceNumber, licenceValidTo: p.licenceValidTo },
      affiliations: relationships, upcoming: upcoming.slice(0, 20), tasks, finance: { totals: money.totals },
      organizations: orgs.map((o) => { const f = managed.find((x) => x.id === o.ref); return { orgRef: o.ref, nameEn: f?.nameEn ?? null, nameAr: f?.nameAr ?? null }; }),
    };
  }

  /** The surgeon's view: where they may operate, what for, their cases and what each one needs next, and only money that is their own. */
  async surgeon(p: Practitioner) {
    const now = new Date();
    const [relationships, mine, entries, money] = await Promise.all([
      this.relationships(p.id),
      p.accountSub
        ? this.marketOwned.surgicalCase.findMany({ where: { clinicianRef: p.accountSub, journeyStatus: { not: 'CANCELLED' } }, orderBy: { updatedAt: 'desc' }, take: 200, select: { id: true, patientDisplayRef: true, procedureId: true, facilityRef: true, journeyStatus: true, medicalReadiness: true, clinicalConsentRecorded: true, domainStates: true } })
        : [],
      this.calendar.entries(p.id, now, new Date(now.getTime() + 90 * DAY)),
      this.finance.personal(p.id),
    ]);
    const siteIds = relationships.map((a) => a.facilityId);
    const [procedures, facilities, hours, quotations, disputes] = await Promise.all([
      this.marketOwned.surgicalProcedure.findMany({ where: { procedureId: { in: [...relationships.flatMap((a) => a.privileges.map((v) => v.procedureId)), ...mine.map((c) => c.procedureId ?? '')] } } }),
      this.prisma.registryFacility.findMany({ where: { id: { in: mine.map((c) => c.facilityRef ?? '') } } }),
      this.prisma.professionalFacilityHours.findMany({ where: { facilityId: { in: siteIds } }, orderBy: [{ weekday: 'asc' }, { startMinute: 'asc' }] }),
      this.marketOwned.surgicalQuotation.findMany({ where: { caseId: { in: mine.map((c) => c.id) } }, orderBy: { createdAt: 'desc' }, take: 100, select: { quotationId: true, caseId: true, status: true, validUntil: true, medicalApprovalBy: true } }),
      this.marketOwned.raDispute.findMany({ where: { caseId: { in: mine.map((c) => c.id) } }, orderBy: { createdAt: 'desc' }, take: 100, select: { id: true, caseId: true, kind: true, state: true, reviewDueAt: true } }),
    ]);
    const name = (procedureId: string | null) => procedures.find((x) => x.procedureId === procedureId);
    const cases = mine.map((c) => {
      const d = (c.domainStates ?? {}) as { clinicalAssessment?: string; recovery?: string };
      const f = facilities.find((x) => x.id === c.facilityRef);
      const open = !DONE_JOURNEYS.includes(c.journeyStatus);
      const recovering = IN_RECOVERY.includes(d.recovery ?? '');
      const next = recovering ? 'FOLLOW_UP' : !open ? null : !ASSESSMENT_DONE.includes(d.clinicalAssessment ?? '') ? 'ASSESS' : !c.clinicalConsentRecorded ? 'CONSENT' : c.medicalReadiness !== 'APPROVED' ? 'READINESS' : null;
      return { id: c.id, patientDisplayRef: c.patientDisplayRef, procedureId: c.procedureId, facilityRef: c.facilityRef, journeyStatus: c.journeyStatus, medicalReadiness: c.medicalReadiness, procedureNameEn: name(c.procedureId)?.nameEn ?? null, procedureNameAr: name(c.procedureId)?.nameAr ?? null, facilityNameEn: f?.nameEn ?? null, facilityNameAr: f?.nameAr ?? null, next, open };
    });
    const sites = relationships.map((a) => ({
      ...a,
      hours: hours.filter((h) => h.facilityId === a.facilityId).map((h) => ({ weekday: h.weekday, startMinute: h.startMinute, endMinute: h.endMinute, timezone: h.timezone })),
      privileges: a.privileges.map((v) => ({ ...v, nameEn: name(v.procedureId)?.nameEn ?? null, nameAr: name(v.procedureId)?.nameAr ?? null, usable: a.status === 'ACTIVE' && v.status === 'ACTIVE' && (!v.validTo || v.validTo > now) && (!a.validTo || a.validTo > now) && p.status === 'VERIFIED' && (!p.licenceValidTo || p.licenceValidTo > now) })),
    }));
    const expiring = [
      ...this.expiry({ id: `licence:${p.id}`, kind: 'LICENCE_EXPIRY', product: 'KIORLY', orgRef: null, orgNameEn: null, orgNameAr: null, link: null }, p.licenceValidTo),
      ...sites.filter((a) => a.status === 'ACTIVE').flatMap((a) => {
        const org = { orgRef: a.facilityId, orgNameEn: a.facilityNameEn, orgNameAr: a.facilityNameAr, link: null, product: 'KIORLY' };
        return [...this.expiry({ id: `affiliation:${a.id}`, kind: 'AFFILIATION_EXPIRY', ...org }, a.validTo), ...a.privileges.filter((v) => v.status === 'ACTIVE').flatMap((v) => this.expiry({ id: `privilege:${v.id}`, kind: 'PRIVILEGE_EXPIRY', ...org }, v.validTo))];
      }),
    ];
    return {
      profile: { nameEn: p.nameEn, nameAr: p.nameAr, specialty: p.specialty, status: p.status, licenceAuthority: p.licenceAuthority, licenceNumber: p.licenceNumber, licenceValidTo: p.licenceValidTo },
      sites,
      cases: cases.filter((c) => c.open || c.next),
      surgeries: entries.filter((e) => e.category === 'SURGERY'),
      expiring,
      // the patient's price is not the surgeon's money, so a quotation shows its state only
      quotations: quotations.map((q) => ({ quotationId: q.quotationId, caseId: q.caseId, status: q.status, validUntil: q.validUntil, approvedByMe: q.medicalApprovalBy === p.accountSub })),
      disputes,
      earnings: money.totals,
    };
  }

  /** One organisation's own workspace. Another organisation's commitments, patients and money never appear here, not even as counts. */
  async organization(facilityId: string) {
    const now = new Date();
    const horizon = new Date(now.getTime() + 14 * DAY);
    const facility = await this.prisma.registryFacility.findUnique({ where: { id: facilityId } });
    const [branches, affiliations] = await Promise.all([
      this.prisma.registryFacility.findMany({ where: { parentId: facilityId }, select: { id: true, nameEn: true, nameAr: true, status: true, kind: true } }),
      this.prisma.registryAffiliation.findMany({ where: { facilityId, status: { in: ['REQUESTED', 'ACTIVE', 'SUSPENDED'] } } }),
    ]);
    const [people, privileges, entries] = await Promise.all([
      this.prisma.registryPractitioner.findMany({ where: { id: { in: affiliations.map((a) => a.practitionerId) } } }),
      this.prisma.registryPrivilege.findMany({ where: { affiliationId: { in: affiliations.map((a) => a.id) } } }),
      this.calendar.facilityEntries(facilityId, now, horizon),
    ]);
    const exceptions: Array<{ kind: string; practitionerId: string | null; at: Date | null }> = [];
    const soon = (at: Date | null) => !!at && at.getTime() - now.getTime() <= EXPIRY_WARNING_DAYS * DAY;
    if (facility && soon(facility.licenceValidTo)) exceptions.push({ kind: 'FACILITY_LICENCE_EXPIRY', practitionerId: null, at: facility.licenceValidTo });
    for (const a of affiliations.filter((x) => x.status === 'ACTIVE')) {
      const p = people.find((x) => x.id === a.practitionerId);
      if (p && p.status !== 'VERIFIED') exceptions.push({ kind: 'PRACTITIONER_NOT_VERIFIED', practitionerId: p.id, at: null });
      if (p && soon(p.licenceValidTo)) exceptions.push({ kind: 'PRACTITIONER_LICENCE_EXPIRY', practitionerId: p.id, at: p.licenceValidTo });
      for (const v of privileges.filter((x) => x.affiliationId === a.id && x.status === 'ACTIVE' && soon(x.validTo))) exceptions.push({ kind: 'PRIVILEGE_EXPIRY', practitionerId: a.practitionerId, at: v.validTo });
    }
    for (const e of entries.filter((x) => !x.enforced)) exceptions.push({ kind: 'CALENDAR_CONFLICT', practitionerId: e.practitionerId, at: e.startsAt });
    return {
      facility: facility && { id: facility.id, nameEn: facility.nameEn, nameAr: facility.nameAr, kind: facility.kind, status: facility.status, market: facility.market, licenceValidTo: facility.licenceValidTo, procedureCapabilities: facility.procedureCapabilities },
      branches,
      practitioners: affiliations.map((a) => {
        const p = people.find((x) => x.id === a.practitionerId);
        return { affiliationId: a.id, status: a.status, practitionerId: a.practitionerId, nameEn: p?.nameEn ?? null, nameAr: p?.nameAr ?? null, specialty: p?.specialty ?? null, privileges: privileges.filter((v) => v.affiliationId === a.id).map((v) => ({ procedureId: v.procedureId, status: v.status, validTo: v.validTo })) };
      }),
      upcoming: entries.map((e) => ({ practitionerId: e.practitionerId, category: e.category, state: e.state, startsAt: e.startsAt, endsAt: e.endsAt })),
      exceptions,
    };
  }
}
