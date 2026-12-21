import { createHash } from 'node:crypto';
import { normalizeDistrict } from '@kiorly/platform/common/district';

/**
 * V6-L Nursing: pure rules of the home-care provider site. No I/O, no clock reads (callers pass `now`).
 *
 * Two things are kept apart on purpose and never share a state:
 *  - the REQUESTED visit (what the patient or a verified family member asked for: area, preferred window, duration, number of visits), and
 *  - the ASSIGNED visit (a named staff member, an exact time, accepted or declined by that staff member).
 * A request is never "confirmed" because a form arrived. It is confirmed only after an eligibility review, an accepted assignment and the requester's own confirmation.
 */
export const NURSING_PRODUCT = 'NURSING' as const;
export const QUOTE_TTL_MS = 30 * 60_000;
export const MAX_VISITS = 60;
export const MAX_RECURRENCE_WEEKS = 12;
export const MIN_LEAD_HOURS = 4;
export const MAX_ADVANCE_DAYS = 60;
export const MIN_DURATION_MINUTES = 15;
export const MAX_DURATION_MINUTES = 480;
export const ARRIVAL_WINDOW_MINUTES = 120;
export const GUEST_PREFIX = 'guest_nsg_';

/** Public routes of a Nursing site, relative to the product prefix `/nursing`. Each one is a Nursing page, never a doctor profile. */
export const NURSING_ROUTES = [
  { path: '', page: 'HOME', module: 'nursing.visit_request' },
  { path: '/services', page: 'SERVICES', module: 'nursing.visit_request' },
  { path: '/coverage', page: 'COVERAGE', module: 'nursing.coverage' },
  { path: '/packages', page: 'PACKAGES', module: 'nursing.packages' },
  { path: '/request', page: 'REQUEST', module: 'nursing.visit_request' },
  { path: '/family', page: 'FAMILY_REQUEST', module: 'nursing.family_request' },
  { path: '/request/:requestId', page: 'REQUEST_STATUS', module: 'nursing.visit_request' },
] as const;
export type NursingPage = (typeof NURSING_ROUTES)[number]['page'];

/** Closed list of care needs. The public form never takes free text (no clinical detail leaves the secure flow). */
export const CARE_NEEDS = ['VITALS_MONITORING', 'WOUND_CARE', 'INJECTION', 'IV_THERAPY', 'ELDERLY_CARE', 'POST_OP_CARE', 'CATHETER_CARE', 'OTHER_HOME_CARE'] as const;
export type CareNeed = (typeof CARE_NEEDS)[number];

export const CREDENTIAL_RANK = { NURSE_AIDE: 1, LPN: 2, RN: 3 } as const;
export type CredentialKind = keyof typeof CREDENTIAL_RANK;

const iso = (d: Date): string => d.toISOString();
const ms = (s: string): number => Date.parse(s);
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
export const guestSessionHash = (siteId: string, sessionId: string): string => sha(`nursing-guest|${siteId}|${sessionId}`);
export const phoneHash = (siteId: string, phone: string): string => sha(`nursing-phone|${siteId}|${phone.replace(/[^\d+]/g, '')}`);
export const isGuestSub = (sub: string): boolean => sub.startsWith(GUEST_PREFIX);
export const actorKeyOf = (kind: string, id: string): string => sha(`nursing-actor|${kind}|${id}`).slice(0, 32);

// ───────────── references ─────────────
export type Ref = { kind: 'SERVICE'; providerId: string; typeId: string } | { kind: 'PACKAGE'; providerId: string; packageId: string };
const REF_PART = /^[A-Za-z0-9_.-]{1,80}$/;
export function refOf(r: Ref): string { return r.kind === 'SERVICE' ? `svc:${r.providerId}:${r.typeId}` : `pkg:${r.providerId}:${r.packageId}`; }
export function parseRef(raw: unknown): Ref | null {
  if (typeof raw !== 'string') return null;
  const [k, a, b, extra] = raw.split(':');
  if (extra !== undefined || !a || !b || !REF_PART.test(a) || !REF_PART.test(b)) return null;
  if (k === 'svc') return { kind: 'SERVICE', providerId: a, typeId: b };
  if (k === 'pkg') return { kind: 'PACKAGE', providerId: a, packageId: b };
  return null;
}

// ───────────── what the provider publishes (server side) ─────────────
export interface NursingService {
  typeId: string; nameEn: string | null; nameAr: string | null; amountMinor: number; currency: string; durationMinutes: number;
  /** Minimum credential for this service (a published rule of the provider; default RN for IV therapy and wound care, else LPN). */
  minCredential: CredentialKind;
}
export interface NursingPackage {
  packageId: string; typeId: string; nameEn: string | null; nameAr: string | null; visits: number; priceMinor: number; currency: string; validDays: number;
}
export interface Recurrence { enabled: boolean; maxVisitsPerWeek: number; maxWeeks: number }
export interface NursingProviderRow {
  providerId: string; clinicId: string; status: string; market: string; nameEn: string | null; nameAr: string | null; edition: 'NURSE' | 'CLINIC' | 'OTHER';
  coverageDistricts: string[]; travelFeeMinor: number; travelFeeByDistrict: Record<string, number>; currency: string;
  services: NursingService[]; packages: NursingPackage[]; recurrence: Recurrence;
  cancellationHours: number; noShowConsumesVisit: boolean; cancellationPolicy: string | null;
}

// ───────────── coverage: approximate location first ─────────────
export type Coverage = { ok: true; district: string } | { ok: false; code: 'DISTRICT_REQUIRED' | 'OUT_OF_COVERAGE'; district: string | null; covered: string[] };
/** District is the only location granularity here. A street, a building or a coordinate never validates as a district. */
export function checkCoverage(rawDistrict: unknown, covered: readonly string[]): Coverage {
  const d = normalizeDistrict(rawDistrict);
  if (!d) return { ok: false, code: 'DISTRICT_REQUIRED', district: null, covered: [...covered] };
  if (covered.length === 0 || !covered.includes(d)) return { ok: false, code: 'OUT_OF_COVERAGE', district: d, covered: [...covered] };
  return { ok: true, district: d };
}
/** Keys that carry a precise address, a position or a document. Refused on the public path; the secure portal flow takes them. */
const PRECISE_KEY = /^(address|addressline|addressline1|addressline2|street|building|apartment|flat|floor|lat|lng|latitude|longitude|location|coordinates|geo|document|documents|file|files|attachment|attachments|image|photo|prescription|idnumber|nationalid|insurancenumber)$/i;
export function findPreciseKey(input: unknown, path = '$'): string | null {
  if (Array.isArray(input)) { for (let i = 0; i < input.length; i++) { const r = findPreciseKey(input[i], `${path}[${i}]`); if (r) return r; } return null; }
  if (typeof input === 'object' && input !== null) {
    for (const [k, v] of Object.entries(input)) { if (PRECISE_KEY.test(k)) return `${path}.${k}`; const r = findPreciseKey(v, `${path}.${k}`); if (r) return r; }
  }
  return null;
}

// ───────────── price ─────────────
export interface PriceInput { unitFeeMinor: number; travelFeeMinor: number; visits: number; currency: string; pkg?: { visits: number; priceMinor: number } | null }
export interface Price { visits: number; perVisitServiceMinor: number; serviceTotalMinor: number; travelTotalMinor: number; totalMinor: number; currency: string; basis: 'PER_VISIT' | 'PACKAGE' }
/** Server-side arithmetic only. A package is priced as published; its visits include the travel fee only when the provider publishes a travel fee, which is always charged per visit. */
export function priceVisits(i: PriceInput): Price {
  const visits = i.pkg ? i.pkg.visits : i.visits;
  const serviceTotalMinor = i.pkg ? i.pkg.priceMinor : i.unitFeeMinor * visits;
  const travelTotalMinor = i.travelFeeMinor * visits;
  return { visits, perVisitServiceMinor: visits > 0 ? Math.floor(serviceTotalMinor / visits) : 0, serviceTotalMinor, travelTotalMinor, totalMinor: serviceTotalMinor + travelTotalMinor, currency: i.currency, basis: i.pkg ? 'PACKAGE' : 'PER_VISIT' };
}
export function travelFeeFor(p: Pick<NursingProviderRow, 'travelFeeMinor' | 'travelFeeByDistrict'>, district: string): number {
  const v = p.travelFeeByDistrict[district];
  return typeof v === 'number' && v >= 0 ? v : p.travelFeeMinor;
}

// ───────────── windows and recurrence ─────────────
export interface Win { from: string; to: string }
export type WindowCheck = { ok: true; from: string; to: string } | { ok: false; code: 'WINDOW_INVALID' | 'WINDOW_TOO_SOON' | 'WINDOW_TOO_FAR' | 'WINDOW_TOO_NARROW' };
/** The patient states when they are home (start and end of a window), not an exact time; the exact time is set by the assignment. */
export function checkPreferredWindow(from: unknown, to: unknown, now: Date, durationMinutes: number): WindowCheck {
  if (typeof from !== 'string' || typeof to !== 'string') return { ok: false, code: 'WINDOW_INVALID' };
  const a = ms(from); const b = ms(to);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return { ok: false, code: 'WINDOW_INVALID' };
  if (a < now.getTime() + MIN_LEAD_HOURS * 3_600_000) return { ok: false, code: 'WINDOW_TOO_SOON' };
  if (a > now.getTime() + MAX_ADVANCE_DAYS * 86_400_000) return { ok: false, code: 'WINDOW_TOO_FAR' };
  if (b - a < durationMinutes * 60_000) return { ok: false, code: 'WINDOW_TOO_NARROW' };
  return { ok: true, from: iso(new Date(a)), to: iso(new Date(b)) };
}
export interface RecurrenceInput { visits: number; perWeek: number }
export type RecurrenceCheck = { ok: true; visits: number; perWeek: number; weeks: number } | { ok: false; code: 'RECURRENCE_UNSUPPORTED' | 'RECURRENCE_INVALID' | 'RECURRENCE_TOO_LONG' | 'TOO_MANY_VISITS' };
export function checkRecurrence(i: RecurrenceInput, rec: Recurrence): RecurrenceCheck {
  if (!Number.isInteger(i.visits) || i.visits < 1) return { ok: false, code: 'RECURRENCE_INVALID' };
  if (i.visits > MAX_VISITS) return { ok: false, code: 'TOO_MANY_VISITS' };
  if (i.visits === 1) return { ok: true, visits: 1, perWeek: 1, weeks: 1 };
  if (!rec.enabled) return { ok: false, code: 'RECURRENCE_UNSUPPORTED' };
  if (!Number.isInteger(i.perWeek) || i.perWeek < 1 || i.perWeek > Math.min(7, rec.maxVisitsPerWeek)) return { ok: false, code: 'RECURRENCE_INVALID' };
  const weeks = Math.ceil(i.visits / i.perWeek);
  if (weeks > Math.min(MAX_RECURRENCE_WEEKS, rec.maxWeeks)) return { ok: false, code: 'RECURRENCE_TOO_LONG' };
  return { ok: true, visits: i.visits, perWeek: i.perWeek, weeks };
}
/** Target days of each planned visit, spread evenly inside a week from the first preferred day. Only a proposal: every occurrence is still assigned and accepted on its own. */
export function planOccurrences(firstFrom: string, visits: number, perWeek: number): string[] {
  const out: string[] = []; const gap = perWeek >= 7 ? 1 : Math.max(1, Math.floor(7 / perWeek));
  for (let i = 0; i < visits; i++) {
    const week = Math.floor(i / perWeek); const k = i % perWeek;
    out.push(iso(new Date(ms(firstFrom) + (week * 7 + k * gap) * 86_400_000)));
  }
  return out;
}

// ───────────── workforce ─────────────
export interface WeeklyWindow { dow: number; fromMin: number; toMin: number }
export interface StaffRecord {
  staffId: string; providerId: string; siteScope: string; active: boolean;
  /** Public display: first name only and a credential label, shown to a patient only once the staff member accepted a visit. Null = never shown. */
  publicFirstName: string | null; credential: { kind: CredentialKind; verified: boolean; validUntil: string };
  districts: string[]; weekly: WeeklyWindow[]; tzOffsetMinutes: number; travelBufferMinutes: number; leaves: Win[]; version: number;
}
export type StaffCheck = { ok: true } | { ok: false; code: 'STAFF_INACTIVE' | 'CREDENTIAL_UNVERIFIED' | 'CREDENTIAL_EXPIRED' | 'CREDENTIAL_TOO_LOW' | 'DISTRICT_NOT_COVERED' | 'OUTSIDE_AVAILABILITY' | 'ON_LEAVE' };
const localMinuteOfWeek = (t: number, tz: number): { dow: number; min: number } => { const d = new Date(t + tz * 60_000); return { dow: d.getUTCDay(), min: d.getUTCHours() * 60 + d.getUTCMinutes() }; };
export function withinWeekly(staff: Pick<StaffRecord, 'weekly' | 'tzOffsetMinutes'>, startsAt: string, endsAt: string): boolean {
  const a = ms(startsAt); const b = ms(endsAt);
  if (!(b > a)) return false;
  const s = localMinuteOfWeek(a, staff.tzOffsetMinutes); const e = localMinuteOfWeek(b - 1, staff.tzOffsetMinutes);
  if (s.dow !== e.dow || e.min < s.min) return false; // a visit never crosses local midnight
  return staff.weekly.some((w) => w.dow === s.dow && w.fromMin <= s.min && w.toMin >= e.min + 1);
}
/** Everything the server checks before a name can be put on a visit. Order matters: the first failing rule is the answer. */
export function staffCanTake(s: StaffRecord, need: { minCredential: CredentialKind; district: string; startsAt: string; endsAt: string }): StaffCheck {
  if (!s.active) return { ok: false, code: 'STAFF_INACTIVE' };
  if (!s.credential.verified) return { ok: false, code: 'CREDENTIAL_UNVERIFIED' };
  if (ms(s.credential.validUntil) < ms(need.endsAt)) return { ok: false, code: 'CREDENTIAL_EXPIRED' };
  if (CREDENTIAL_RANK[s.credential.kind] < CREDENTIAL_RANK[need.minCredential]) return { ok: false, code: 'CREDENTIAL_TOO_LOW' };
  if (!s.districts.includes(need.district)) return { ok: false, code: 'DISTRICT_NOT_COVERED' };
  if (s.leaves.some((l) => ms(l.from) < ms(need.endsAt) && ms(l.to) > ms(need.startsAt))) return { ok: false, code: 'ON_LEAVE' };
  if (!withinWeekly(s, need.startsAt, need.endsAt)) return { ok: false, code: 'OUTSIDE_AVAILABILITY' };
  return { ok: true };
}
/** The span a visit occupies for its staff member: the visit plus travel on both sides. Two visits of one person may not overlap in this span. */
export function blockSpan(startsAt: string, endsAt: string, bufferMinutes: number): Win {
  return { from: iso(new Date(ms(startsAt) - bufferMinutes * 60_000)), to: iso(new Date(ms(endsAt) + bufferMinutes * 60_000)) };
}
export const overlaps = (a: Win, b: Win): boolean => ms(a.from) < ms(b.to) && ms(b.from) < ms(a.to);

// ───────────── assigned visit state machine ─────────────
export const VISIT_STATES = ['ASSIGNED', 'ACCEPTED', 'DECLINED', 'STARTED', 'COMPLETED', 'MISSED', 'REPLACED', 'CANCELLED'] as const;
export type VisitState = (typeof VISIT_STATES)[number];
const VT: Record<VisitState, readonly VisitState[]> = {
  ASSIGNED: ['ACCEPTED', 'DECLINED', 'REPLACED', 'CANCELLED'],
  ACCEPTED: ['STARTED', 'MISSED', 'REPLACED', 'CANCELLED'],
  STARTED: ['COMPLETED', 'MISSED'],
  DECLINED: [], COMPLETED: [], MISSED: [], REPLACED: [], CANCELLED: [],
};
/** A state that still holds the staff member's time. */
export const HOLDS_TIME: readonly VisitState[] = ['ASSIGNED', 'ACCEPTED', 'STARTED'];
export const isHolding = (s: VisitState): boolean => HOLDS_TIME.includes(s);
export const canMove = (from: VisitState, to: VisitState): boolean => VT[from].includes(to);

export interface VisitRecord {
  visitId: string; requestId: string; siteId: string; organizationId: string; branchId: string | null; providerId: string; seq: number; staffId: string;
  startsAt: string; endsAt: string; blockFrom: string; blockTo: string; status: VisitState; replacedFrom: string | null; assignKey: string;
  completionKey: string | null; completedAt: string | null; actualStartedAt: string | null; shiftMinutes: number | null;
  /** How the visit ended when it did not complete, and whether it consumed one of the purchased visits. */
  endKind: 'STAFF_NO_SHOW' | 'PATIENT_NO_ACCESS' | 'PATIENT_CANCEL_LATE' | 'PATIENT_CANCEL' | 'DISPATCH_CANCEL' | 'REPLACED' | 'DECLINED' | null;
  consumed: boolean; handover: { checklist: string[]; noteRef: string | null; fromStaffId: string } | null; version: number; createdAt: string; updatedAt: string;
}
export type VisitOutcome = { ok: true; next: VisitState; changed: boolean } | { ok: false; code: 'ILLEGAL_TRANSITION'; from: VisitState; to: VisitState };
/** Forward only. Repeating the move already made is not an error and changes nothing (a replayed accept after the nurse already started must not step the visit back). */
export function moveVisit(from: VisitState, to: VisitState): VisitOutcome {
  if (from === to) return { ok: true, next: to, changed: false };
  if (canMove(from, to)) return { ok: true, next: to, changed: true };
  return { ok: false, code: 'ILLEGAL_TRANSITION', from, to };
}
/** Replayed events from a phone that lost connectivity: anything that would move a visit backwards or sideways is answered with the visit as it is now. */
export function isStaleReplay(from: VisitState, to: VisitState): boolean {
  const rank: Record<VisitState, number> = { ASSIGNED: 0, ACCEPTED: 1, STARTED: 2, COMPLETED: 3, DECLINED: 3, MISSED: 3, REPLACED: 3, CANCELLED: 3 };
  return rank[to] < rank[from] || (rank[from] === 3 && to !== from);
}

// ───────────── eligibility review ─────────────
export const ELIGIBILITY = ['PENDING', 'ELIGIBLE', 'NEEDS_INFO', 'INELIGIBLE'] as const;
export type Eligibility = (typeof ELIGIBILITY)[number];
export const REVIEW_REASONS = ['CARE_NEED_NOT_SUPPORTED', 'AREA_NOT_SERVED', 'NEEDS_PHYSICIAN_ORDER', 'NEEDS_MORE_DETAIL', 'UNSAFE_HOME_SETTING', 'REQUIRES_FACILITY_CARE', 'OTHER'] as const;
export type ReviewDecision = { decision: 'ELIGIBLE' | 'NEEDS_INFO' | 'INELIGIBLE'; reason?: (typeof REVIEW_REASONS)[number] };
export type ReviewCheck = { ok: true } | { ok: false; code: 'REASON_REQUIRED' | 'REASON_UNKNOWN' | 'ADDRESS_NOT_IN_SECURE_FLOW' };
export function checkReview(d: ReviewDecision, addressState: 'NOT_PROVIDED' | 'SECURE_REF'): ReviewCheck {
  if (d.decision !== 'ELIGIBLE') { if (!d.reason) return { ok: false, code: 'REASON_REQUIRED' }; if (!(REVIEW_REASONS as readonly string[]).includes(d.reason)) return { ok: false, code: 'REASON_UNKNOWN' }; }
  if (d.decision === 'ELIGIBLE' && addressState !== 'SECURE_REF') return { ok: false, code: 'ADDRESS_NOT_IN_SECURE_FLOW' };
  return { ok: true };
}

// ───────────── remaining visits and reconciliation ─────────────
export interface Reconciliation {
  visitsTotal: number; consumed: number; remaining: number; open: number;
  paidMinor: number; refundedMinor: number; valueConsumedMinor: number; refundDueMinor: number; netHeldMinor: number; shiftMinutes: number;
  problems: string[];
}
export interface ReconcileInput {
  visitsTotal: number; totalMinor: number; paidMinor: number; refundedMinor: number; visits: readonly Pick<VisitRecord, 'visitId' | 'seq' | 'status' | 'consumed' | 'shiftMinutes' | 'completionKey' | 'staffId' | 'startsAt'>[];
  /** True once the request is cancelled or every purchased visit is consumed or abandoned: no further visit will happen. */
  closed: boolean;
}
/** Value of one visit is the quoted total split evenly with the remainder carried by the last visit, so the parts always sum to the quote exactly. */
export function visitValue(totalMinor: number, visitsTotal: number, seq: number): number {
  if (visitsTotal <= 0) return 0;
  const base = Math.floor(totalMinor / visitsTotal); return seq === visitsTotal ? totalMinor - base * (visitsTotal - 1) : base;
}
/** Package, payment and shift reconciliation. Pure: returns the amounts and every discrepancy it finds; it never repairs. */
export function reconcile(i: ReconcileInput): Reconciliation {
  const problems: string[] = [];
  const done = i.visits.filter((v) => v.status === 'COMPLETED');
  const seqSeen = new Map<number, number>();
  for (const v of i.visits) if (v.consumed) seqSeen.set(v.seq, (seqSeen.get(v.seq) ?? 0) + 1);
  for (const [seq, n] of seqSeen) if (n > 1) problems.push(`DUPLICATE_CONSUMPTION:${seq}`);
  const consumedSeqs = new Set([...seqSeen.keys()]);
  const consumed = consumedSeqs.size;
  const open = new Set(i.visits.filter((v) => isHolding(v.status)).map((v) => v.seq)).size;
  const remaining = Math.max(0, i.visitsTotal - consumed);
  if (consumed > i.visitsTotal) problems.push('CONSUMED_EXCEEDS_PURCHASED');
  for (const v of done) { if (!v.consumed) problems.push(`COMPLETED_NOT_CONSUMED:${v.seq}`); if (v.shiftMinutes == null || v.shiftMinutes <= 0) problems.push(`SHIFT_MISSING:${v.seq}`); }
  const keys = done.map((v) => v.completionKey).filter((k): k is string => !!k);
  if (new Set(keys).size !== keys.length) problems.push('DUPLICATE_COMPLETION_KEY');
  const valueConsumedMinor = [...consumedSeqs].reduce((s, q) => s + visitValue(i.totalMinor, i.visitsTotal, q), 0);
  const netHeld = i.paidMinor - i.refundedMinor;
  const refundDueMinor = i.closed ? Math.max(0, netHeld - valueConsumedMinor) : 0;
  if (i.refundedMinor > i.paidMinor) problems.push('REFUNDED_EXCEEDS_PAID');
  if (i.closed && i.paidMinor > 0 && netHeld < valueConsumedMinor) problems.push('UNDERPAID_FOR_CONSUMED');
  // A staff member cannot have two shifts at the same start (a duplicated completion posted twice would show here).
  const shiftKeys = done.map((v) => `${v.staffId}|${v.startsAt}`); if (new Set(shiftKeys).size !== shiftKeys.length) problems.push('DUPLICATE_SHIFT');
  return { visitsTotal: i.visitsTotal, consumed, remaining, open, paidMinor: i.paidMinor, refundedMinor: i.refundedMinor, valueConsumedMinor, refundDueMinor, netHeldMinor: netHeld, shiftMinutes: done.reduce((s, v) => s + (v.shiftMinutes ?? 0), 0), problems };
}

/** Fulfilment shown to the patient is derived from the visits (the engine journey only carries request and payment for Nursing). */
export function deriveFulfillment(visits: readonly Pick<VisitRecord, 'status' | 'consumed'>[], visitsTotal: number): 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED' | 'FAILED' {
  const consumed = visits.filter((v) => v.consumed).length;
  if (consumed >= visitsTotal && visitsTotal > 0) return 'COMPLETED';
  if (visits.some((v) => v.status === 'STARTED' || v.status === 'COMPLETED' || v.status === 'MISSED')) return 'IN_PROGRESS';
  return 'NOT_STARTED';
}

// ───────────── contact ─────────────
export function validContact(c: Record<string, string> | undefined): { ok: true; name: string; phone: string } | { ok: false; code: 'CONTACT_REQUIRED' } {
  const name = (c?.name ?? '').trim(); const phone = (c?.phone ?? '').replace(/[\s-]/g, '');
  if (name.length < 2 || name.length > 80 || !/^\+?\d{8,15}$/.test(phone)) return { ok: false, code: 'CONTACT_REQUIRED' };
  return { ok: true, name, phone };
}

/** Feedback: a score and closed tags only. No free text reaches the public record. */
export const FEEDBACK_TAGS = ['ON_TIME', 'RESPECTFUL', 'CLEAR_EXPLANATION', 'SKILLED', 'LATE', 'RUSHED', 'PRICE_UNCLEAR', 'OTHER'] as const;
export function checkFeedback(score: unknown, tags: unknown): { ok: true; score: number; tags: string[] } | { ok: false; code: 'SCORE_INVALID' | 'TAG_UNKNOWN' } {
  if (!Number.isInteger(score) || (score as number) < 1 || (score as number) > 5) return { ok: false, code: 'SCORE_INVALID' };
  const t = Array.isArray(tags) ? tags : [];
  if (t.length > 4 || t.some((x) => !(FEEDBACK_TAGS as readonly string[]).includes(x))) return { ok: false, code: 'TAG_UNKNOWN' };
  return { ok: true, score: score as number, tags: [...new Set(t as string[])] };
}
