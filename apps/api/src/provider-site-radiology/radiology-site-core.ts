/**
 * V6-I Radiology adapter: PURE rules (no I/O). Everything here is unit tested.
 *
 * What the provider site may show or start is decided here; the radiology product (RIS/PACS) stays the owner of the examination, the images and the report.
 *  - an examination type is listed only when it is eligible for the branch, its modality has equipment and the centre approved it;
 *  - preparation text is shown only when the centre approved it (never invented, never from a draft);
 *  - required checks are derived from the examination and the patient's declared answers, and routed ONLY to staff qualified for each check on that branch;
 *  - a reservation needs modality, machine, room, personnel and duration free together; machine downtime removes the machine, reassignment never double-books;
 *  - seven separate statuses (request, review, appointment, payment, examination, interpretation, release), forward-only, replay-safe;
 *  - a study is only ever opened for the request it belongs to (patient, accession, tenant, modality all match); a missing study never blocks the report;
 *  - sharing is patient-initiated, time-boxed, revocable and follows report revisions; there is no public image URL.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { I18nText } from '../provider-sites/provider-sites-public';

export const MODALITY_CLASSES = ['XR', 'US', 'CT', 'MR', 'MG', 'DX', 'NM', 'PT', 'FL', 'BMD', 'OPG', 'CBCT', 'CEPH', 'OTHER'] as const;
export type ModalityClass = (typeof MODALITY_CLASSES)[number];
export const IONISING_CLASSES: ReadonlySet<string> = new Set(['XR', 'CT', 'MG', 'DX', 'NM', 'PT', 'FL', 'BMD', 'OPG', 'CBCT', 'CEPH']);

// ───────────────────────── operating mode and effective scope ─────────────────────────
export type OperatingMode = 'INDEPENDENT_CENTRE' | 'INTERNAL_DEPARTMENT';
export interface Branding { displayName: I18nText; logoRef: string | null; themeRef: string | null }
export interface FinancialScope { entity: 'CENTRE' | 'PARENT_FACILITY'; ledgerRef: string; payeeRef: string; costCentre: string | null; currency: string }
export interface CentreProfile {
  facilityId: string; organizationId: string; mode: OperatingMode;
  /** INTERNAL_DEPARTMENT only: the hospital or clinic organisation the department belongs to. */
  parentOrganizationId: string | null; departmentId: string | null;
  branding: Branding;
  /** INTERNAL_DEPARTMENT only: the parent facility's branding (the department may override it, never the reverse). */
  parentBranding: Branding | null;
  staffPoolRef: string; parentStaffPoolRef: string | null;
  permissionSetRef: string; parentPermissionSetRef: string | null;
  ledgerRef: string; parentLedgerRef: string | null; payeeRef: string; parentPayeeRef: string | null; costCentre: string | null; currency: string;
}
export interface EffectiveScope {
  mode: OperatingMode; organizationId: string; departmentId: string | null;
  branding: Branding & { source: 'OWN' | 'DEPARTMENT_OVERRIDE' | 'PARENT' };
  staffPoolRef: string; permissionSetRef: string; financial: FinancialScope;
}
const hasBrand = (b: Branding | null): b is Branding => !!b && Object.values(b.displayName ?? {}).some((v) => typeof v === 'string' && v.trim().length > 0);
/**
 * The branding, staffing, permissions and financial scope this request runs under. An independent centre is entirely its own. A department keeps its own staff pool and
 * permission set (bounded by the parent's policy, never wider) and brands itself when it has a brand, otherwise it shows the parent facility's; its money belongs to the
 * PARENT facility's ledger under the department cost centre and never to a centre ledger.
 */
export function resolveEffectiveScope(p: CentreProfile): EffectiveScope {
  if (p.mode === 'INDEPENDENT_CENTRE') {
    return { mode: p.mode, organizationId: p.organizationId, departmentId: null, branding: { ...p.branding, source: 'OWN' }, staffPoolRef: p.staffPoolRef, permissionSetRef: p.permissionSetRef, financial: { entity: 'CENTRE', ledgerRef: p.ledgerRef, payeeRef: p.payeeRef, costCentre: null, currency: p.currency } };
  }
  if (!p.parentOrganizationId || !p.parentLedgerRef || !p.parentPayeeRef || !p.departmentId) throw new RadiologySiteError('DEPARTMENT_PARENT_MISSING', 'an internal department needs its parent facility, ledger and payee');
  const own = hasBrand(p.branding);
  const parent = hasBrand(p.parentBranding);
  if (!own && !parent) throw new RadiologySiteError('BRANDING_MISSING', 'neither the department nor the parent facility has a brand to show');
  return {
    mode: p.mode, organizationId: p.organizationId, departmentId: p.departmentId,
    branding: own ? { ...p.branding, source: 'DEPARTMENT_OVERRIDE' } : { ...(p.parentBranding as Branding), source: 'PARENT' },
    staffPoolRef: p.staffPoolRef, permissionSetRef: p.permissionSetRef,
    financial: { entity: 'PARENT_FACILITY', ledgerRef: p.parentLedgerRef, payeeRef: p.parentPayeeRef, costCentre: p.costCentre ?? p.departmentId, currency: p.currency },
  };
}

export class RadiologySiteError extends Error {
  constructor(readonly code: string, message: string, readonly detail?: Record<string, unknown>) { super(message); }
}

// ───────────────────────── catalog ─────────────────────────
export const PRICE_BASES = ['FIXED', 'FROM', 'QUOTE_ON_REVIEW', 'INSURANCE_ONLY'] as const;
export type PriceBasis = (typeof PRICE_BASES)[number];
export interface ApprovedText { text: I18nText; approvedBy: string | null; approvedAt: string | null; version: number }
export interface ExamType {
  examRef: string; modality: ModalityClass; code: string; name: I18nText; bodyPart: string | null;
  active: boolean; branchIds: readonly string[];
  priceBasis: PriceBasis; priceMinor: number | null; currency: string;
  durationMinutes: number; contrast: boolean;
  preparation: ApprovedText | null;
  insurance: { accepted: readonly string[]; preApprovalRequired: boolean };
  /** a referral is mandatory for every modality unless the centre's regulatory allow-list says otherwise (FD-R03); the adapter never relaxes it */
  referralRequired: boolean;
}
export interface Equipment { equipmentId: string; branchId: string; modality: ModalityClass; label: I18nText; roomId: string; status: 'IN_SERVICE' | 'OUT_OF_SERVICE' | 'CALIBRATION_LAPSED' | 'RETIRED' }
export interface Downtime { equipmentId: string; startsAt: string; endsAt: string | null }

export interface PublicExam {
  examRef: string; modality: ModalityClass; code: string; name: I18nText; bodyPart: string | null; branchIds: readonly string[];
  price: { basis: PriceBasis; amountMinor: number | null; currency: string; note: 'FINAL' | 'STARTING_FROM' | 'QUOTED_AFTER_REVIEW' | 'INSURANCE_COVERAGE_ONLY' };
  durationMinutes: number;
  insurance: { accepted: readonly string[]; preApprovalRequired: boolean };
  preparation: { text: I18nText; version: number } | null; preparationNote: 'CENTRE_APPROVED' | 'PROVIDED_AFTER_REVIEW';
  equipment: { modality: ModalityClass; available: boolean; labels: I18nText[] };
  requiredChecks: CheckKind[]; documentsRequired: DocumentKind[]; referralRequired: boolean;
}
/** Equipment is shown by modality and label only (no serial numbers, no room names), and `available` means at least one machine of that modality is in service at one of the exam's branches right now. */
export function publicExam(e: ExamType, equipment: readonly Equipment[], downtime: readonly Downtime[], now: Date): PublicExam {
  const machines = equipment.filter((m) => m.modality === e.modality && e.branchIds.includes(m.branchId) && m.status !== 'RETIRED');
  const up = machines.filter((m) => machineUsable(m, downtime, now));
  const pa = e.preparation && e.preparation.approvedBy && e.preparation.approvedAt ? e.preparation : null;
  const basisNote = { FIXED: 'FINAL', FROM: 'STARTING_FROM', QUOTE_ON_REVIEW: 'QUOTED_AFTER_REVIEW', INSURANCE_ONLY: 'INSURANCE_COVERAGE_ONLY' } as const;
  return {
    examRef: e.examRef, modality: e.modality, code: e.code, name: e.name, bodyPart: e.bodyPart, branchIds: e.branchIds,
    price: { basis: e.priceBasis, amountMinor: e.priceBasis === 'QUOTE_ON_REVIEW' || e.priceBasis === 'INSURANCE_ONLY' ? null : e.priceMinor, currency: e.currency, note: basisNote[e.priceBasis] },
    durationMinutes: e.durationMinutes, insurance: e.insurance,
    preparation: pa ? { text: pa.text, version: pa.version } : null, preparationNote: pa ? 'CENTRE_APPROVED' : 'PROVIDED_AFTER_REVIEW',
    equipment: { modality: e.modality, available: up.length > 0, labels: dedupeLabels(up.map((m) => m.label)) },
    requiredChecks: requiredChecks(e, { payer: 'SELF_PAY', pregnancyPossible: 'NO', implants: 'NO' }, true), documentsRequired: documentsRequired(e, 'SELF_PAY'), referralRequired: e.referralRequired,
  };
}
const dedupeLabels = (l: I18nText[]): I18nText[] => { const seen = new Set<string>(); return l.filter((x) => { const k = JSON.stringify(x); if (seen.has(k)) return false; seen.add(k); return true; }); };
/** Only exams that are active, belong to the branch scope of the site and are not hidden by a mismatch are listed. */
export function eligibleExams(all: readonly ExamType[], siteBranchId: string | null): ExamType[] {
  return all.filter((e) => e.active && e.branchIds.length > 0 && (!siteBranchId || e.branchIds.includes(siteBranchId))).map((e) => (siteBranchId ? { ...e, branchIds: [siteBranchId] } : e));
}

// ───────────────────────── checks and routing ─────────────────────────
export const CHECK_KINDS = ['REFERRAL_VERIFICATION', 'INSURANCE_PREAUTH', 'PREGNANCY_SCREEN', 'CONTRAST_SAFETY', 'RENAL_FUNCTION', 'IMPLANT_MR_SAFETY', 'PRIOR_IMAGING_REVIEW'] as const;
export type CheckKind = (typeof CHECK_KINDS)[number];
export const STAFF_ROLES = ['INTAKE', 'INSURANCE_OFFICER', 'RADIOGRAPHER', 'RADIOLOGIST', 'MR_SAFETY_OFFICER', 'SCHEDULER'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];
/** Which role is QUALIFIED to decide each check. Anyone else (including the requester and the front-desk for clinical checks) cannot complete it. */
export const QUALIFIED_ROLES: Record<CheckKind, readonly StaffRole[]> = {
  REFERRAL_VERIFICATION: ['INTAKE'], INSURANCE_PREAUTH: ['INSURANCE_OFFICER'], PREGNANCY_SCREEN: ['RADIOGRAPHER', 'RADIOLOGIST'],
  CONTRAST_SAFETY: ['RADIOLOGIST'], RENAL_FUNCTION: ['RADIOLOGIST'], IMPLANT_MR_SAFETY: ['MR_SAFETY_OFFICER'], PRIOR_IMAGING_REVIEW: ['RADIOLOGIST'],
};
export const DOCUMENT_KINDS = ['REFERRAL', 'INSURANCE_CARD', 'INSURANCE_APPROVAL', 'PRIOR_REPORT', 'LAB_RESULT'] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];
export interface PatientAnswers { payer: 'SELF_PAY' | 'INSURANCE'; pregnancyPossible: 'YES' | 'NO' | 'UNKNOWN'; implants: 'YES' | 'NO' | 'UNKNOWN'; priorImaging?: boolean }
/** Derived on the server from the examination and the answers, never from a client list. `forDisplay` returns the checks that can apply, for the public detail page. */
export function requiredChecks(e: ExamType, a: PatientAnswers, forDisplay = false): CheckKind[] {
  const c: CheckKind[] = [];
  if (e.referralRequired) c.push('REFERRAL_VERIFICATION');
  if (a.payer === 'INSURANCE' || forDisplay) if (e.insurance.preApprovalRequired || a.payer === 'INSURANCE') c.push('INSURANCE_PREAUTH');
  if (IONISING_CLASSES.has(e.modality) && (forDisplay || a.pregnancyPossible !== 'NO')) c.push('PREGNANCY_SCREEN');
  if (e.contrast) { c.push('CONTRAST_SAFETY'); if (e.modality === 'CT' || e.modality === 'MR') c.push('RENAL_FUNCTION'); }
  if (e.modality === 'MR' && (forDisplay || a.implants !== 'NO')) c.push('IMPLANT_MR_SAFETY');
  if (a.priorImaging) c.push('PRIOR_IMAGING_REVIEW');
  return [...new Set(c)];
}
export function documentsRequired(e: ExamType, payer: PatientAnswers['payer']): DocumentKind[] {
  const d: DocumentKind[] = [];
  if (e.referralRequired) d.push('REFERRAL');
  if (payer === 'INSURANCE') { d.push('INSURANCE_CARD'); if (e.insurance.preApprovalRequired) d.push('INSURANCE_APPROVAL'); }
  return d;
}
export interface StaffMember { staffId: string; branchIds: readonly string[]; roles: readonly StaffRole[]; active: boolean; organizationId: string }
export interface RoutedCheck { checkId: string; kind: CheckKind; status: 'PENDING' | 'PASSED' | 'FAILED' | 'WAIVED_BY_POLICY'; routedTo: StaffRole; assigneePool: string[]; decidedBy: string | null; decidedAt: string | null; note: string | null }
export interface RoutingResult { checks: RoutedCheck[]; unroutable: CheckKind[] }
/** Route each check to the qualified staff of THIS branch. A check nobody on the branch is qualified for is reported as unroutable: the request cannot be confirmed until someone is rostered. */
export function routeChecks(kinds: readonly CheckKind[], branchId: string, organizationId: string, roster: readonly StaffMember[], newId: () => string): RoutingResult {
  const checks: RoutedCheck[] = []; const unroutable: CheckKind[] = [];
  for (const kind of kinds) {
    const roles = QUALIFIED_ROLES[kind];
    const pool = roster.filter((s) => s.active && s.organizationId === organizationId && s.branchIds.includes(branchId) && s.roles.some((r) => roles.includes(r)));
    if (!pool.length) unroutable.push(kind);
    checks.push({ checkId: newId(), kind, status: 'PENDING', routedTo: roles[0], assigneePool: pool.map((p) => p.staffId).sort(), decidedBy: null, decidedAt: null, note: null });
  }
  return { checks, unroutable };
}
export type CheckDecision = { ok: true } | { ok: false; code: 'CHECK_NOT_FOUND' | 'CHECK_ALREADY_DECIDED' | 'NOT_QUALIFIED' | 'WRONG_ORGANIZATION' | 'WRONG_BRANCH' | 'STAFF_INACTIVE' | 'DOCUMENT_MISSING' };
/** Who may decide a check. Document-dependent checks also need a CLEAN document of the right kind. */
export function mayDecideCheck(c: RoutedCheck | undefined, staff: StaffMember | undefined, req: { organizationId: string; branchId: string }, cleanDocs: ReadonlySet<DocumentKind>, outcome: 'PASSED' | 'FAILED'): CheckDecision {
  if (!c) return { ok: false, code: 'CHECK_NOT_FOUND' };
  if (c.status !== 'PENDING') return { ok: false, code: 'CHECK_ALREADY_DECIDED' };
  if (!staff || !staff.active) return { ok: false, code: 'STAFF_INACTIVE' };
  if (staff.organizationId !== req.organizationId) return { ok: false, code: 'WRONG_ORGANIZATION' };
  if (!staff.branchIds.includes(req.branchId)) return { ok: false, code: 'WRONG_BRANCH' };
  if (!staff.roles.some((r) => QUALIFIED_ROLES[c.kind].includes(r))) return { ok: false, code: 'NOT_QUALIFIED' };
  if (outcome === 'PASSED') {
    if (c.kind === 'REFERRAL_VERIFICATION' && !cleanDocs.has('REFERRAL')) return { ok: false, code: 'DOCUMENT_MISSING' };
    if (c.kind === 'INSURANCE_PREAUTH' && !(cleanDocs.has('INSURANCE_CARD'))) return { ok: false, code: 'DOCUMENT_MISSING' };
  }
  return { ok: true };
}
export type InsuranceState = 'NOT_APPLICABLE' | 'PENDING' | 'APPROVED' | 'DENIED';
export type ConfirmGate = { ok: true } | { ok: false; code: 'CHECKS_PENDING' | 'CHECK_FAILED' | 'NO_QUALIFIED_STAFF' | 'INSURANCE_PENDING' | 'INSURANCE_DENIED' | 'RESERVATION_LOST' | 'REVIEW_NOT_APPROVED'; detail?: Record<string, unknown> };
/** The ONLY rule that lets a request become CONFIRMED: every required check passed by qualified staff, review approved, insurance not pending, and a live reservation. */
export function confirmGate(i: { checks: readonly RoutedCheck[]; unroutable: readonly CheckKind[]; review: ReviewState; insurance: InsuranceState; reservationLive: boolean }): ConfirmGate {
  if (i.unroutable.length) return { ok: false, code: 'NO_QUALIFIED_STAFF', detail: { kinds: i.unroutable } };
  if (i.checks.some((c) => c.status === 'FAILED')) return { ok: false, code: 'CHECK_FAILED' };
  if (i.checks.some((c) => c.status === 'PENDING')) return { ok: false, code: 'CHECKS_PENDING', detail: { pending: i.checks.filter((c) => c.status === 'PENDING').map((c) => c.kind) } };
  if (i.insurance === 'DENIED') return { ok: false, code: 'INSURANCE_DENIED' };
  if (i.insurance === 'PENDING') return { ok: false, code: 'INSURANCE_PENDING' };
  if (i.review !== 'APPROVED') return { ok: false, code: 'REVIEW_NOT_APPROVED' };
  if (!i.reservationLive) return { ok: false, code: 'RESERVATION_LOST' };
  return { ok: true };
}

// ───────────────────────── reservation planning ─────────────────────────
export interface Room { roomId: string; branchId: string; supports: readonly ModalityClass[] }
export interface Booking { bookingId: string; equipmentId: string; roomId: string; staffIds: readonly string[]; startsAt: string; endsAt: string }
export interface Reservation { reservationId: string; examRef: string; branchId: string; modality: ModalityClass; equipmentId: string; roomId: string; staff: Array<{ role: StaffRole; staffId: string }>; startsAt: string; endsAt: string; durationMinutes: number }
export const TURNOVER_MINUTES = 10;
const ms = (iso: string): number => Date.parse(iso);
const overlap = (aS: number, aE: number, bS: number, bE: number): boolean => aS < bE && bS < aE;
/** A machine can take a booking only while IN_SERVICE (a lapsed calibration or a breakdown removes it). */
export function machineUsable(m: Equipment, downtime: readonly Downtime[], now: Date, window?: { start: number; end: number }): boolean {
  if (m.status !== 'IN_SERVICE') return false;
  const s = window?.start ?? now.getTime(); const e = window?.end ?? now.getTime() + 1;
  return !downtime.some((d) => d.equipmentId === m.equipmentId && overlap(s, e, ms(d.startsAt), d.endsAt ? ms(d.endsAt) : Number.POSITIVE_INFINITY));
}
export interface PlanInput {
  exam: ExamType; branchId: string; from: string; to: string; stepMinutes?: number; openingHours: { startHour: number; endHour: number };
  equipment: readonly Equipment[]; rooms: readonly Room[]; downtime: readonly Downtime[]; bookings: readonly Booking[]; roster: readonly StaffMember[];
  staffBusy: readonly { staffId: string; startsAt: string; endsAt: string }[]; excludeEquipmentIds?: readonly string[]; excludeStaffIds?: readonly string[]; organizationId: string; now: Date;
}
export interface SlotOption { slotRef: string; startsAt: string; endsAt: string; branchId: string; modality: ModalityClass; equipmentId: string; roomId: string; staff: Array<{ role: StaffRole; staffId: string }> }
const SESSION_STAFF: (e: ExamType) => StaffRole[] = (e) => (e.contrast ? ['RADIOGRAPHER', 'RADIOLOGIST'] : e.modality === 'MR' ? ['RADIOGRAPHER', 'MR_SAFETY_OFFICER'] : ['RADIOGRAPHER']);
export const slotRefOf = (branchId: string, examRef: string, equipmentId: string, roomId: string, startsAt: string): string => `rs_${createHash('sha256').update([branchId, examRef, equipmentId, roomId, startsAt].join('|')).digest('base64url').slice(0, 24)}`;
/**
 * Deterministic, conflict-free options: modality equipment IN_SERVICE and out of downtime for the whole duration, a room that supports the modality, every required staff
 * role free, nothing else booked on any of them (plus the turnover gap), inside opening hours and never in the past. Sorted by start, then machine id.
 */
export function planSlots(p: PlanInput, limit = 24): SlotOption[] {
  const out: SlotOption[] = [];
  const step = (p.stepMinutes ?? 15) * 60_000; const dur = p.exam.durationMinutes * 60_000; const gap = TURNOVER_MINUTES * 60_000;
  const machines = p.equipment.filter((m) => m.modality === p.exam.modality && m.branchId === p.branchId && !(p.excludeEquipmentIds ?? []).includes(m.equipmentId)).sort((a, b) => a.equipmentId.localeCompare(b.equipmentId));
  const roles = SESSION_STAFF(p.exam);
  for (let t = Math.max(ms(p.from), p.now.getTime()); t + dur <= ms(p.to); t += step) {
    const d = new Date(t); const startHour = d.getUTCHours() + d.getUTCMinutes() / 60; const endD = new Date(t + dur); const endHour = endD.getUTCHours() + endD.getUTCMinutes() / 60 + (endD.getUTCDate() !== d.getUTCDate() ? 24 : 0);
    if (startHour < p.openingHours.startHour || endHour > p.openingHours.endHour) continue;
    for (const m of machines) {
      if (!machineUsable(m, p.downtime, p.now, { start: t, end: t + dur })) continue;
      const room = p.rooms.find((r) => r.roomId === m.roomId && r.branchId === p.branchId && r.supports.includes(p.exam.modality));
      if (!room) continue;
      const busy = (id: string, key: 'equipmentId' | 'roomId') => p.bookings.some((b) => b[key] === id && overlap(t - gap, t + dur + gap, ms(b.startsAt), ms(b.endsAt)));
      if (busy(m.equipmentId, 'equipmentId') || busy(room.roomId, 'roomId')) continue;
      const staff: SlotOption['staff'] = []; const used = new Set<string>(); let ok = true;
      for (const role of roles) {
        const cand = p.roster.filter((s) => s.active && s.organizationId === p.organizationId && s.branchIds.includes(p.branchId) && s.roles.includes(role) && !used.has(s.staffId) && !(p.excludeStaffIds ?? []).includes(s.staffId))
          .sort((a, b) => a.staffId.localeCompare(b.staffId))
          .find((s) => !p.bookings.some((b) => b.staffIds.includes(s.staffId) && overlap(t, t + dur, ms(b.startsAt), ms(b.endsAt))) && !p.staffBusy.some((b) => b.staffId === s.staffId && overlap(t, t + dur, ms(b.startsAt), ms(b.endsAt))));
        if (!cand) { ok = false; break; }
        used.add(cand.staffId); staff.push({ role, staffId: cand.staffId });
      }
      if (!ok) continue;
      const startsAt = d.toISOString(); const endsAt = new Date(t + dur).toISOString();
      out.push({ slotRef: slotRefOf(p.branchId, p.exam.examRef, m.equipmentId, room.roomId, startsAt), startsAt, endsAt, branchId: p.branchId, modality: p.exam.modality, equipmentId: m.equipmentId, roomId: room.roomId, staff });
      if (out.length >= limit) return out;
      break; // one option per start time: the lowest machine id that is free
    }
  }
  return out;
}
export type EmptyReason = 'NONE' | 'NO_AVAILABILITY' | 'BRANCH_CLOSED' | 'SERVICE_PAUSED';
/** Why there is nothing to book, so the page can say the right thing instead of "no slots". */
export function emptyReason(p: Pick<PlanInput, 'exam' | 'branchId' | 'equipment' | 'downtime' | 'now' | 'openingHours'>, options: readonly SlotOption[]): EmptyReason {
  if (options.length) return 'NONE';
  if (p.openingHours.endHour <= p.openingHours.startHour) return 'BRANCH_CLOSED';
  const machines = p.equipment.filter((m) => m.modality === p.exam.modality && m.branchId === p.branchId && m.status !== 'RETIRED');
  if (!machines.some((m) => machineUsable(m, p.downtime, p.now))) return 'SERVICE_PAUSED';
  return 'NO_AVAILABILITY';
}
export interface ReassignOutcome { reservationId: string; result: 'REASSIGNED' | 'NONE_AVAILABLE'; to?: SlotOption; reason: 'MACHINE_DOWNTIME' | 'STAFF_UNAVAILABLE' | 'ROOM_UNAVAILABLE' | 'MANUAL' }
/**
 * Move a reservation off a resource that failed. Keeps the same exam and branch, never earlier than the original start, never onto the failed resource and never onto a
 * resource another booking holds. No option = NONE_AVAILABLE: the patient is told and rebooks; nothing is silently dropped or double-booked.
 */
export function reassign(res: Reservation, reason: ReassignOutcome['reason'], base: Omit<PlanInput, 'from' | 'to' | 'excludeEquipmentIds' | 'excludeStaffIds'> & { horizonDays?: number }, failed: { equipmentId?: string; staffId?: string }): ReassignOutcome {
  const from = res.startsAt; const to = new Date(ms(res.startsAt) + (base.horizonDays ?? 14) * 86_400_000).toISOString();
  const others = base.bookings.filter((b) => b.bookingId !== res.reservationId);
  const options = planSlots({ ...base, bookings: others, from, to, ...(failed.equipmentId ? { excludeEquipmentIds: [failed.equipmentId] } : {}), ...(failed.staffId ? { excludeStaffIds: [failed.staffId] } : {}) }, 1);
  return options[0] ? { reservationId: res.reservationId, result: 'REASSIGNED', to: options[0], reason } : { reservationId: res.reservationId, result: 'NONE_AVAILABLE', reason };
}
/** Reservations that sit on a machine inside a downtime window: the list staff must move. */
export function affectedByDowntime(reservations: readonly Reservation[], d: Downtime): Reservation[] {
  return reservations.filter((r) => r.equipmentId === d.equipmentId && overlap(ms(r.startsAt), ms(r.endsAt), ms(d.startsAt), d.endsAt ? ms(d.endsAt) : Number.POSITIVE_INFINITY));
}

// ───────────────────────── seven separate statuses ─────────────────────────
export const REVIEW_STATES = ['NOT_STARTED', 'IN_REVIEW', 'APPROVED', 'REJECTED'] as const;
export const APPOINTMENT_STATES = ['NONE', 'HELD', 'CONFIRMED', 'RESCHEDULE_NEEDED', 'CANCELLED', 'ATTENDED', 'MISSED'] as const;
export const EXAMINATION_STATES = ['NOT_STARTED', 'IN_PROGRESS', 'ACQUIRED', 'FAILED'] as const;
export const INTERPRETATION_STATES = ['NOT_STARTED', 'PENDING_INTERPRETATION', 'IN_INTERPRETATION', 'FINAL', 'REVISED'] as const;
export type ReviewState = (typeof REVIEW_STATES)[number];
export type AppointmentState = (typeof APPOINTMENT_STATES)[number];
export type ExaminationState = (typeof EXAMINATION_STATES)[number];
export type InterpretationState = (typeof INTERPRETATION_STATES)[number];
export type RadiologyAxis = 'review' | 'appointment' | 'examination' | 'interpretation';
const RT = {
  review: { NOT_STARTED: ['IN_REVIEW', 'APPROVED', 'REJECTED'], IN_REVIEW: ['APPROVED', 'REJECTED'], APPROVED: ['IN_REVIEW'], REJECTED: [] },
  appointment: { NONE: ['HELD'], HELD: ['CONFIRMED', 'CANCELLED', 'RESCHEDULE_NEEDED'], CONFIRMED: ['RESCHEDULE_NEEDED', 'CANCELLED', 'ATTENDED', 'MISSED'], RESCHEDULE_NEEDED: ['HELD', 'CONFIRMED', 'CANCELLED'], CANCELLED: [], ATTENDED: [], MISSED: [] },
  examination: { NOT_STARTED: ['IN_PROGRESS'], IN_PROGRESS: ['ACQUIRED', 'FAILED'], ACQUIRED: [], FAILED: ['IN_PROGRESS'] },
  interpretation: { NOT_STARTED: ['PENDING_INTERPRETATION'], PENDING_INTERPRETATION: ['IN_INTERPRETATION'], IN_INTERPRETATION: ['FINAL'], FINAL: ['REVISED'], REVISED: ['FINAL'] },
} as const satisfies Record<RadiologyAxis, Record<string, readonly string[]>>;
export interface RadiologyState {
  review: ReviewState; appointment: AppointmentState; examination: ExaminationState; interpretation: InterpretationState;
  /** highest accepted sequence per axis, and event ids seen (bounded), as in the engine journey */
  seq: Record<RadiologyAxis, number>; seen: string[]; reportVersion: number; insurance: InsuranceState;
}
export const newRadiologyState = (insurance: InsuranceState): RadiologyState => ({ review: 'NOT_STARTED', appointment: 'NONE', examination: 'NOT_STARTED', interpretation: 'NOT_STARTED', seq: { review: 0, appointment: 0, examination: 0, interpretation: 0 }, seen: [], reportVersion: 0, insurance });
export interface RadiologyEvent { eventId: string; axis: RadiologyAxis; to: string; seq: number }
export type RadiologyOutcome = 'APPLIED' | 'DUPLICATE' | 'STALE' | 'ILLEGAL';
export function applyRadiologyEvent(s: RadiologyState, e: RadiologyEvent): { state: RadiologyState; outcome: RadiologyOutcome } {
  if (s.seen.includes(e.eventId)) return { state: s, outcome: 'DUPLICATE' };
  const mark = (x: RadiologyState): RadiologyState => ({ ...x, seen: [...x.seen, e.eventId].slice(-200) });
  if (e.seq <= s.seq[e.axis]) return { state: mark(s), outcome: 'STALE' };
  const allowed = (RT[e.axis] as Record<string, readonly string[]>)[s[e.axis] as string] ?? [];
  if (!allowed.includes(e.to)) return { state: mark({ ...s, seq: { ...s.seq, [e.axis]: e.seq } }), outcome: 'ILLEGAL' };
  let next: RadiologyState = mark({ ...s, [e.axis]: e.to, seq: { ...s.seq, [e.axis]: e.seq } } as RadiologyState);
  if (e.axis === 'interpretation' && e.to === 'FINAL') next = { ...next, reportVersion: next.reportVersion + 1 };
  return { state: next, outcome: 'APPLIED' };
}

// ───────────────────────── study match and viewer ─────────────────────────
export interface StudyFacts { studyRef: string; accession: string; subjectKey: string; organizationId: string; modality: string; performedAt: string | null; present: boolean }
export interface RequestFacts { accession: string | null; subjectKey: string; organizationId: string; modality: ModalityClass; appointmentStartsAt: string | null }
export type StudyMatch = { ok: true } | { ok: false; code: 'STUDY_MISSING' | 'STUDY_TENANT_MISMATCH' | 'STUDY_PATIENT_MISMATCH' | 'STUDY_ACCESSION_MISMATCH' | 'STUDY_MODALITY_MISMATCH' | 'STUDY_DATE_MISMATCH' };
/** A study opens for a request only when every identity fact agrees. A mismatch is never shown to the patient; it raises a staff incident (the caller records it). */
export function verifyStudyMatch(r: RequestFacts, s: StudyFacts | null): StudyMatch {
  if (!s || !s.present) return { ok: false, code: 'STUDY_MISSING' };
  if (s.organizationId !== r.organizationId) return { ok: false, code: 'STUDY_TENANT_MISMATCH' };
  if (s.subjectKey !== r.subjectKey) return { ok: false, code: 'STUDY_PATIENT_MISMATCH' };
  if (!r.accession || s.accession !== r.accession) return { ok: false, code: 'STUDY_ACCESSION_MISMATCH' };
  if (s.modality !== r.modality && !(r.modality === 'DX' && s.modality === 'XR') && !(r.modality === 'XR' && s.modality === 'DX')) return { ok: false, code: 'STUDY_MODALITY_MISMATCH' };
  if (s.performedAt && r.appointmentStartsAt && Math.abs(ms(s.performedAt) - ms(r.appointmentStartsAt)) > 3 * 86_400_000) return { ok: false, code: 'STUDY_DATE_MISMATCH' };
  return { ok: true };
}
export const VIEWER_MAX_TTL_S = 900;
const SENSITIVE_QUERY = /^(patient|patientid|pid|mrn|name|dob|accession|study|studyuid|studyinstanceuid|series|seriesuid|token|access_token|key|nid|national_?id)$/i;
/**
 * A viewer URL is acceptable only if it is https on an approved viewer origin, expires within 15 minutes and carries no identity or study identifier in the query or path.
 * The URL itself is an opaque, single-use, centre-issued reference: there is NO public image URL anywhere.
 */
export function checkViewerUrl(url: string, approvedOrigins: readonly string[], expiresAt: string, now: Date): { ok: true } | { ok: false; code: 'VIEWER_URL_NOT_HTTPS' | 'VIEWER_ORIGIN_NOT_APPROVED' | 'VIEWER_URL_LEAKS_IDENTITY' | 'VIEWER_EXPIRY_INVALID' } {
  let u: URL; try { u = new URL(url); } catch { return { ok: false, code: 'VIEWER_URL_NOT_HTTPS' }; }
  if (u.protocol !== 'https:') return { ok: false, code: 'VIEWER_URL_NOT_HTTPS' };
  if (!approvedOrigins.includes(u.origin)) return { ok: false, code: 'VIEWER_ORIGIN_NOT_APPROVED' };
  for (const k of u.searchParams.keys()) if (SENSITIVE_QUERY.test(k)) return { ok: false, code: 'VIEWER_URL_LEAKS_IDENTITY' };
  if (/\d+\.\d+\.\d+\.\d+\.\d+/.test(decodeURIComponent(u.pathname))) return { ok: false, code: 'VIEWER_URL_LEAKS_IDENTITY' }; // a DICOM UID in the path
  if (u.username || u.password || u.hash.length > 1) return { ok: false, code: 'VIEWER_URL_LEAKS_IDENTITY' };
  const ttl = (ms(expiresAt) - now.getTime()) / 1000;
  if (!(ttl > 0) || ttl > VIEWER_MAX_TTL_S) return { ok: false, code: 'VIEWER_EXPIRY_INVALID' };
  return { ok: true };
}
export type DeviceClass = 'VIEWER_CAPABLE' | 'UNSUPPORTED' | 'SCREEN_READER' | 'LOW_BANDWIDTH';
export type Fallback = { kind: 'NONE' } | { kind: 'REPORT_PAGE'; reason: 'DEVICE_UNSUPPORTED' | 'SCREEN_READER' | 'LOW_BANDWIDTH' | 'STUDY_UNAVAILABLE' | 'VIEWER_NOT_OFFERED'; next: 'READ_REPORT' | 'REQUEST_IMAGE_COPY_AT_CENTRE' };
/** Images are never the only way to learn the result: unsupported devices, screen readers, a missing study or a centre that does not offer images get the signed report page instead. */
export function chooseFallback(device: DeviceClass, imagesOffered: boolean, studyAvailable: boolean): Fallback {
  if (!imagesOffered) return { kind: 'REPORT_PAGE', reason: 'VIEWER_NOT_OFFERED', next: 'REQUEST_IMAGE_COPY_AT_CENTRE' };
  if (!studyAvailable) return { kind: 'REPORT_PAGE', reason: 'STUDY_UNAVAILABLE', next: 'REQUEST_IMAGE_COPY_AT_CENTRE' };
  if (device === 'UNSUPPORTED') return { kind: 'REPORT_PAGE', reason: 'DEVICE_UNSUPPORTED', next: 'READ_REPORT' };
  if (device === 'SCREEN_READER') return { kind: 'REPORT_PAGE', reason: 'SCREEN_READER', next: 'READ_REPORT' };
  if (device === 'LOW_BANDWIDTH') return { kind: 'REPORT_PAGE', reason: 'LOW_BANDWIDTH', next: 'READ_REPORT' };
  return { kind: 'NONE' };
}

// ───────────────────────── authorised sharing ─────────────────────────
export const SHARE_MIN_HOURS = 1; export const SHARE_MAX_HOURS = 168;
export interface ShareGrant { shareId: string; requestId: string; siteId: string; organizationId: string; audience: 'REFERRER' | 'THIRD_PARTY'; createdBySubject: string; tokenHash: string; expiresAt: string; revokedAt: string | null; uses: number; createdAt: string }
export const shareTokenHash = (token: string): string => createHash('sha256').update(`radiology-share:${token}`).digest('hex');
export type ShareAccess = { ok: true; serve: 'LATEST_RELEASED_REPORT'; revisedSinceShared: boolean } | { ok: false; code: 'SHARE_NOT_FOUND' | 'SHARE_EXPIRED' | 'SHARE_REVOKED' | 'REPORT_WITHDRAWN' | 'REPORT_NOT_RELEASED' };
/**
 * Access with a share token. Every miss (wrong token, other tenant, other site) is the same SHARE_NOT_FOUND. The share follows the report lineage: after a revision it serves the
 * latest RELEASED version (marked revised); while the report is withdrawn it serves nothing.
 */
export function decideShareAccess(grant: ShareGrant | null, presentedToken: string, ctx: { siteId: string; organizationId: string; now: Date; release: 'NOT_RELEASED' | 'RELEASED' | 'WITHDRAWN'; reportVersion: number; versionAtShare: number }): ShareAccess {
  if (!grant || grant.siteId !== ctx.siteId || grant.organizationId !== ctx.organizationId) return { ok: false, code: 'SHARE_NOT_FOUND' };
  const a = Buffer.from(grant.tokenHash, 'hex'); const b = Buffer.from(shareTokenHash(presentedToken), 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, code: 'SHARE_NOT_FOUND' };
  if (grant.revokedAt) return { ok: false, code: 'SHARE_REVOKED' };
  if (ms(grant.expiresAt) <= ctx.now.getTime()) return { ok: false, code: 'SHARE_EXPIRED' };
  if (ctx.release === 'WITHDRAWN') return { ok: false, code: 'REPORT_WITHDRAWN' };
  if (ctx.release !== 'RELEASED') return { ok: false, code: 'REPORT_NOT_RELEASED' };
  return { ok: true, serve: 'LATEST_RELEASED_REPORT', revisedSinceShared: ctx.reportVersion > ctx.versionAtShare };
}
export const clampShareHours = (h: unknown): number | null => (typeof h === 'number' && Number.isInteger(h) && h >= SHARE_MIN_HOURS && h <= SHARE_MAX_HOURS ? h : null);

// ───────────────────────── documents ─────────────────────────
export const DOC_MIME = ['application/pdf', 'image/jpeg', 'image/png'] as const;
export const DOC_MAX_BYTES = 5 * 1024 * 1024;
const MAGIC: Record<string, (b: Buffer) => boolean> = {
  'application/pdf': (b) => b.subarray(0, 5).toString('latin1') === '%PDF-',
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
};
export type DocumentCheck = { ok: true; sha256: string; sizeBytes: number } | { ok: false; code: 'DOCUMENT_KIND_INVALID' | 'DOCUMENT_MIME_NOT_ALLOWED' | 'DOCUMENT_EMPTY' | 'DOCUMENT_TOO_LARGE' | 'DOCUMENT_CONTENT_MISMATCH' };
/** The type is proven from the bytes, not from what the client claims. The file is held in quarantine until the scanner says CLEAN; staff never open a PENDING file. */
export function checkDocument(kind: unknown, mime: unknown, bytes: Buffer): DocumentCheck {
  if (!(DOCUMENT_KINDS as readonly string[]).includes(kind as string)) return { ok: false, code: 'DOCUMENT_KIND_INVALID' };
  if (!(DOC_MIME as readonly string[]).includes(mime as string)) return { ok: false, code: 'DOCUMENT_MIME_NOT_ALLOWED' };
  if (bytes.length === 0) return { ok: false, code: 'DOCUMENT_EMPTY' };
  if (bytes.length > DOC_MAX_BYTES) return { ok: false, code: 'DOCUMENT_TOO_LARGE' };
  if (!MAGIC[mime as string](bytes)) return { ok: false, code: 'DOCUMENT_CONTENT_MISMATCH' };
  return { ok: true, sha256: createHash('sha256').update(bytes).digest('hex'), sizeBytes: bytes.length };
}
