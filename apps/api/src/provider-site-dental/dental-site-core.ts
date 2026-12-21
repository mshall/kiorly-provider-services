import { createHash } from 'node:crypto';

/**
 * V6-H Dental adapter, pure core (no I/O). Three rule sets live here so they can be proven without a database or a clinic:
 *  1. scheduling: clinician, chair, equipment, duration, branch and opening hours are checked TOGETHER against one set of facts;
 *  2. plans and money: authorised plan versions, deposits that survive a revision, declined proposals, partial instalment refunds, who may pay for whom;
 *  3. media: before/after and team images need an explicit, current, publication-specific right plus an approved review; withdrawal names every derivative and cache tag to remove.
 * Product systems (Kiorly Dental) own the real calendar, plans and balances; this file only decides and computes from facts they hand over.
 */

export const MIN = 60_000;
export const DENTAL_PRODUCT = 'DENTAL' as const;
export const QUOTE_TTL_MS = 15 * MIN;
export const HOLD_TTL_MS = 15 * MIN;
export const SLOT_STEP_MINUTES = 15;
export const MAX_SLOT_OPTIONS = 12;

export interface Window { start: string; end: string }
const t = (iso: string): number => Date.parse(iso);
const overlaps = (aS: number, aE: number, bS: number, bE: number): boolean => aS < bE && bS < aE;
const covers = (ws: readonly Window[], s: number, e: number): boolean => ws.some((w) => t(w.start) <= s && t(w.end) >= e);

// ───────────── 1. scheduling ─────────────
export interface DClinician { id: string; branchIds: string[]; specialties: string[]; working: Window[]; absences: Window[] }
export interface DChair { id: string; branchId: string; capabilities: string[]; downtime: Window[] }
export interface DEquipment { id: string; branchId: string; kind: string; downtime: Window[] }
export interface DBooking { appointmentRef: string; branchId: string; clinicianId: string; chairId: string; equipmentIds: string[]; start: string; end: string }
/** Concrete facts for one branch and one date range. `bookings` MUST include the clinician's bookings in every branch (a clinician listed in two branches cannot be double booked). */
export interface DentalResources {
  branchId: string; branchOpen: Window[]; clinicians: DClinician[]; chairs: DChair[]; equipment: DEquipment[]; bookings: DBooking[];
  /** Cleaning and turnover minutes kept free after each booking on the same chair. */
  turnoverMinutes: number;
}
export interface ServiceNeed { durationMinutes: number; specialty: string | null; chairCapabilities: string[]; equipmentKinds: string[] }
export interface Assignment { clinicianId: string; chairId: string; equipmentIds: string[] }
export type ScheduleConflict =
  | 'BRANCH_CLOSED' | 'CLINICIAN_NOT_AVAILABLE' | 'CLINICIAN_ABSENT' | 'CLINICIAN_BUSY' | 'CLINICIAN_WRONG_BRANCH' | 'CLINICIAN_WRONG_SPECIALTY'
  | 'NO_CHAIR' | 'CHAIR_BUSY' | 'CHAIR_DOWN' | 'CHAIR_LACKS_CAPABILITY' | 'NO_EQUIPMENT' | 'EQUIPMENT_BUSY' | 'EQUIPMENT_DOWN' | 'BELOW_LEAD_TIME';
export type ScheduleDecision = { ok: true; assignment: Assignment; start: string; end: string } | { ok: false; conflicts: ScheduleConflict[] };

export interface ScheduleQuery { start: string; need: ServiceNeed; now: Date; leadMinutes: number; pinClinicianId?: string | null; pinChairId?: string | null; ignoreBookingRef?: string | null }

const endOf = (start: string, minutes: number): string => new Date(t(start) + minutes * MIN).toISOString();

function clinicianReasons(w: DentalResources, c: DClinician, s: number, e: number, need: ServiceNeed, ignore: string | null): ScheduleConflict[] {
  const r: ScheduleConflict[] = [];
  if (!c.branchIds.includes(w.branchId)) r.push('CLINICIAN_WRONG_BRANCH');
  if (need.specialty && !c.specialties.includes(need.specialty)) r.push('CLINICIAN_WRONG_SPECIALTY');
  if (!covers(c.working, s, e)) r.push('CLINICIAN_NOT_AVAILABLE');
  if (c.absences.some((a) => overlaps(s, e, t(a.start), t(a.end)))) r.push('CLINICIAN_ABSENT');
  if (w.bookings.some((b) => b.clinicianId === c.id && b.appointmentRef !== ignore && overlaps(s, e, t(b.start), t(b.end)))) r.push('CLINICIAN_BUSY');
  return r;
}
function chairReasons(w: DentalResources, ch: DChair, s: number, e: number, need: ServiceNeed, ignore: string | null): ScheduleConflict[] {
  const r: ScheduleConflict[] = [];
  if (!need.chairCapabilities.every((c) => ch.capabilities.includes(c))) r.push('CHAIR_LACKS_CAPABILITY');
  if (ch.downtime.some((d) => overlaps(s, e, t(d.start), t(d.end)))) r.push('CHAIR_DOWN');
  // The turnover tail of an earlier booking and the tail of THIS booking both count: a chair needs cleaning between patients.
  const tail = w.turnoverMinutes * MIN;
  if (w.bookings.some((b) => b.chairId === ch.id && b.appointmentRef !== ignore && overlaps(s, e + tail, t(b.start), t(b.end) + tail))) r.push('CHAIR_BUSY');
  return r;
}
function pickEquipment(w: DentalResources, kinds: readonly string[], s: number, e: number, ignore: string | null): { ids: string[] } | { reasons: ScheduleConflict[] } {
  const ids: string[] = []; const reasons = new Set<ScheduleConflict>();
  for (const kind of kinds) {
    const pool = w.equipment.filter((q) => q.kind === kind && q.branchId === w.branchId && !ids.includes(q.id));
    if (!pool.length) { reasons.add('NO_EQUIPMENT'); continue; }
    const free = pool.find((q) => !q.downtime.some((d) => overlaps(s, e, t(d.start), t(d.end))) && !w.bookings.some((b) => b.appointmentRef !== ignore && b.equipmentIds.includes(q.id) && overlaps(s, e, t(b.start), t(b.end))));
    if (free) ids.push(free.id);
    else reasons.add(pool.some((q) => !q.downtime.some((d) => overlaps(s, e, t(d.start), t(d.end)))) ? 'EQUIPMENT_BUSY' : 'EQUIPMENT_DOWN');
  }
  return reasons.size ? { reasons: [...reasons] } : { ids };
}

/**
 * One decision over every resource at once. Success names a concrete clinician, chair and equipment set (first fit, stable order); failure lists the reasons seen on the closest candidates,
 * so the same code appears on the public page ("no availability") and in the staff log ("why").
 */
export function checkSchedule(w: DentalResources, q: ScheduleQuery): ScheduleDecision {
  const s = t(q.start); const e = t(endOf(q.start, q.need.durationMinutes));
  if (!Number.isFinite(s) || q.need.durationMinutes <= 0) return { ok: false, conflicts: ['CLINICIAN_NOT_AVAILABLE'] };
  if (s < q.now.getTime() + q.leadMinutes * MIN) return { ok: false, conflicts: ['BELOW_LEAD_TIME'] };
  if (!covers(w.branchOpen, s, e)) return { ok: false, conflicts: ['BRANCH_CLOSED'] };
  const ignore = q.ignoreBookingRef ?? null;
  const clinicians = w.clinicians.filter((c) => !q.pinClinicianId || c.id === q.pinClinicianId).sort((a, b) => a.id.localeCompare(b.id));
  const chairs = w.chairs.filter((c) => c.branchId === w.branchId && (!q.pinChairId || c.id === q.pinChairId)).sort((a, b) => a.id.localeCompare(b.id));
  const seen = new Set<ScheduleConflict>();
  if (!clinicians.length) seen.add('CLINICIAN_NOT_AVAILABLE');
  if (!chairs.length) seen.add('NO_CHAIR');
  for (const c of clinicians) {
    const cr = clinicianReasons(w, c, s, e, q.need, ignore);
    if (cr.length) { cr.forEach((x) => seen.add(x)); continue; }
    for (const ch of chairs) {
      const hr = chairReasons(w, ch, s, e, q.need, ignore);
      if (hr.length) { hr.forEach((x) => seen.add(x)); continue; }
      const eq = pickEquipment(w, q.need.equipmentKinds, s, e, ignore);
      if ('reasons' in eq) { eq.reasons.forEach((x) => seen.add(x)); continue; }
      return { ok: true, assignment: { clinicianId: c.id, chairId: ch.id, equipmentIds: eq.ids }, start: q.start, end: endOf(q.start, q.need.durationMinutes) };
    }
  }
  return { ok: false, conflicts: [...seen] };
}

export interface SlotOption { start: string; end: string; clinicianId: string; chairId: string; equipmentIds: string[] }
/** Earliest suitable starts inside [from, to). Steps by SLOT_STEP_MINUTES; one option per start (the first resource set that fits). */
export function findSlots(w: DentalResources, need: ServiceNeed, from: Date, to: Date, now: Date, leadMinutes: number, pin: { clinicianId?: string | null } = {}, limit = MAX_SLOT_OPTIONS): { options: SlotOption[]; emptyReason: 'NONE' | 'NO_AVAILABILITY' | 'BRANCH_CLOSED' } {
  const out: SlotOption[] = []; let anyOpen = false;
  const step = SLOT_STEP_MINUTES * MIN;
  const first = Math.ceil(from.getTime() / step) * step;
  for (let s = first; s < to.getTime() && out.length < limit; s += step) {
    const start = new Date(s).toISOString();
    if (covers(w.branchOpen, s, s + need.durationMinutes * MIN)) anyOpen = true;
    const d = checkSchedule(w, { start, need, now, leadMinutes, pinClinicianId: pin.clinicianId ?? null });
    if (d.ok) out.push({ start: d.start, end: d.end, ...d.assignment });
  }
  if (out.length) return { options: out, emptyReason: 'NONE' };
  return { options: [], emptyReason: anyOpen ? 'NO_AVAILABILITY' : 'BRANCH_CLOSED' };
}

// opaque slot reference (no secrets: the server re-validates everything at quote time and never trusts it)
export interface SlotRef { branchId: string; serviceRef: string; clinicianId: string; start: string }
export const encodeSlotRef = (r: SlotRef): string => `ds1.${Buffer.from(JSON.stringify([r.branchId, r.serviceRef, r.clinicianId, r.start])).toString('base64url')}`;
export function decodeSlotRef(s: unknown): SlotRef | null {
  if (typeof s !== 'string' || !s.startsWith('ds1.') || s.length > 400) return null;
  try { const a = JSON.parse(Buffer.from(s.slice(4), 'base64url').toString('utf8')) as unknown; if (!Array.isArray(a) || a.length !== 4 || a.some((x) => typeof x !== 'string')) return null; const [branchId, serviceRef, clinicianId, start] = a as string[]; if (!Number.isFinite(t(start!))) return null; return { branchId: branchId!, serviceRef: serviceRef!, clinicianId: clinicianId!, start: new Date(t(start!)).toISOString() }; } catch { return null; }
}
export const REF_RE = /^[A-Za-z0-9_.:-]{1,80}$/;

// ───────────── 2. plans and money ─────────────
export type PlanState = 'PROPOSED' | 'ACCEPTED' | 'DECLINED' | 'SUPERSEDED' | 'CANCELLED';
export interface PlanItem { itemId: string; label: string; sessions: number; sessionsDone: number; priceMinor: number }
export interface PlanVersion { planId: string; version: number; state: PlanState; items: PlanItem[]; totalMinor: number; currency: string; proposedAt: string; decidedAt: string | null; depositRequiredMinor: number }
export interface Refund { refundId: string; amountMinor: number; at: string; reason: string }
export interface PaymentRow { paymentId: string; planId: string; kind: 'DEPOSIT' | 'INSTALMENT'; amountMinor: number; status: 'PENDING' | 'CAPTURED' | 'FAILED'; payerSub: string; atPlanVersion: number; instalmentNo: number | null; dueOn: string | null; refunds: Refund[]; capturedAt: string | null }

export interface InstalmentView { paymentId: string; kind: 'DEPOSIT' | 'INSTALMENT'; instalmentNo: number | null; dueOn: string | null; amountMinor: number; status: PaymentRow['status']; refundedMinor: number; netMinor: number; atPlanVersion: number }
export interface Ledger {
  planId: string; currency: string;
  /** Latest version the patient agreed to; null while only proposals exist. */
  effectiveVersion: number | null; pendingVersion: number | null; planState: 'NO_PLAN' | 'PROPOSED' | 'ACTIVE' | 'REVISION_PROPOSED' | 'DECLINED' | 'CANCELLED';
  totalMinor: number; capturedMinor: number; refundedMinor: number; paidMinor: number; outstandingMinor: number;
  /** Money held that no accepted plan version covers (declined proposal, cancelled plan, or a revision that cost less than was paid). The clinic owes it back. */
  refundDueMinor: number;
  /** Deposit paid against an earlier version and counted on the current one (no second charge). */
  depositCreditMinor: number;
  instalments: InstalmentView[]; nextDue: { paymentId: string; dueOn: string | null; amountMinor: number } | null;
}
const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);
export const refundedOf = (p: PaymentRow): number => sum(p.refunds.map((r) => r.amountMinor));

/** Money view of one plan. Payments belong to the PLAN, not to a version: a deposit paid on version 1 is credited to version 2 automatically. Never negative; refunds reduce what counts as paid. */
export function ledgerOf(planId: string, versions: readonly PlanVersion[], payments: readonly PaymentRow[]): Ledger {
  const vs = versions.filter((v) => v.planId === planId).sort((a, b) => a.version - b.version);
  const ps = payments.filter((p) => p.planId === planId);
  const currency = vs[vs.length - 1]?.currency ?? 'EGP';
  const effective = [...vs].reverse().find((v) => v.state === 'ACCEPTED') ?? null;
  const latest = vs[vs.length - 1] ?? null;
  const pending = latest && latest.state === 'PROPOSED' && (!effective || latest.version > effective.version) ? latest : null;
  const captured = sum(ps.filter((p) => p.status === 'CAPTURED').map((p) => p.amountMinor));
  const refunded = sum(ps.filter((p) => p.status === 'CAPTURED').map(refundedOf));
  const paid = captured - refunded;
  const total = effective?.totalMinor ?? 0;
  const terminal = !effective && latest !== null && (latest.state === 'DECLINED' || latest.state === 'CANCELLED');
  const cancelled = latest?.state === 'CANCELLED';
  const planState: Ledger['planState'] = !latest ? 'NO_PLAN' : cancelled ? 'CANCELLED' : terminal ? 'DECLINED' : effective ? (pending ? 'REVISION_PROPOSED' : 'ACTIVE') : 'PROPOSED';
  const outstanding = effective && !cancelled ? Math.max(0, total - paid) : 0;
  const refundDue = terminal || cancelled ? Math.max(0, paid) : effective ? Math.max(0, paid - total) : 0;
  const depositCredit = effective ? sum(ps.filter((p) => p.kind === 'DEPOSIT' && p.status === 'CAPTURED' && p.atPlanVersion < effective.version).map((p) => p.amountMinor - refundedOf(p))) : 0;
  const instalments: InstalmentView[] = ps.slice().sort((a, b) => (a.instalmentNo ?? 0) - (b.instalmentNo ?? 0) || a.paymentId.localeCompare(b.paymentId)).map((p) => ({ paymentId: p.paymentId, kind: p.kind, instalmentNo: p.instalmentNo, dueOn: p.dueOn, amountMinor: p.amountMinor, status: p.status, refundedMinor: refundedOf(p), netMinor: p.status === 'CAPTURED' ? p.amountMinor - refundedOf(p) : 0, atPlanVersion: p.atPlanVersion }));
  const due = ps.filter((p) => p.status === 'PENDING' && p.kind === 'INSTALMENT').sort((a, b) => (a.dueOn ?? '9').localeCompare(b.dueOn ?? '9'))[0];
  return { planId, currency, effectiveVersion: effective?.version ?? null, pendingVersion: pending?.version ?? null, planState, totalMinor: total, capturedMinor: captured, refundedMinor: refunded, paidMinor: paid, outstandingMinor: outstanding, refundDueMinor: refundDue, depositCreditMinor: depositCredit, instalments, nextDue: due ? { paymentId: due.paymentId, dueOn: due.dueOn, amountMinor: due.amountMinor } : null };
}

export type MoneyDecision = { ok: true } | { ok: false; code: 'AMOUNT_INVALID' | 'NOTHING_DUE' | 'OVERPAYMENT' | 'PLAN_NOT_ACCEPTED' | 'REFUND_EXCEEDS_PAID' | 'PAYMENT_NOT_CAPTURED' };
/** A payment may only cover what is outstanding on an ACCEPTED version (or the deposit a proposal asks for). The client never names the price: only an amount up to the server's figure. */
export function canStartPayment(ledger: Ledger, pendingProposal: PlanVersion | null, amountMinor: number): MoneyDecision {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) return { ok: false, code: 'AMOUNT_INVALID' };
  if (ledger.effectiveVersion === null) {
    if (!pendingProposal || pendingProposal.depositRequiredMinor <= 0) return { ok: false, code: 'PLAN_NOT_ACCEPTED' };
    const room = pendingProposal.depositRequiredMinor - ledger.paidMinor;
    if (room <= 0) return { ok: false, code: 'NOTHING_DUE' };
    return amountMinor > room ? { ok: false, code: 'OVERPAYMENT' } : { ok: true };
  }
  if (ledger.outstandingMinor <= 0) return { ok: false, code: 'NOTHING_DUE' };
  return amountMinor > ledger.outstandingMinor ? { ok: false, code: 'OVERPAYMENT' } : { ok: true };
}
/** A refund can never exceed what that payment still holds. */
export function canRefund(p: PaymentRow, amountMinor: number): MoneyDecision {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) return { ok: false, code: 'AMOUNT_INVALID' };
  if (p.status !== 'CAPTURED') return { ok: false, code: 'PAYMENT_NOT_CAPTURED' };
  return amountMinor > p.amountMinor - refundedOf(p) ? { ok: false, code: 'REFUND_EXCEEDS_PAID' } : { ok: true };
}

// Visibility: who sees what in the private experience. A payer is not a medical delegate.
export type DelegateScope = 'PAY' | 'APPOINTMENTS' | 'PLAN' | 'IMAGES' | 'CONSENT';
export const DELEGATE_SCOPES: readonly DelegateScope[] = ['PAY', 'APPOINTMENTS', 'PLAN', 'IMAGES', 'CONSENT'];
export type PrivateActor = { kind: 'SELF' } | { kind: 'DELEGATE'; scopes: readonly DelegateScope[] };
export const MIN_PRIVATE_SECTIONS = ['ledger', 'appointments', 'plan', 'sessions', 'consents', 'images'] as const;
export type PrivateSection = (typeof MIN_PRIVATE_SECTIONS)[number];
export function allowedSections(a: PrivateActor): ReadonlySet<PrivateSection> {
  if (a.kind === 'SELF') return new Set(MIN_PRIVATE_SECTIONS);
  const s = new Set<PrivateSection>();
  if (a.scopes.includes('PAY')) s.add('ledger');
  if (a.scopes.includes('APPOINTMENTS')) s.add('appointments');
  if (a.scopes.includes('PLAN')) { s.add('plan'); s.add('sessions'); }
  if (a.scopes.includes('IMAGES')) s.add('images');
  if (a.scopes.includes('CONSENT')) s.add('consents');
  return s;
}
/** The money view that a PAY-only delegate sees: totals and instalments, never the clinical items behind them. */
export const ledgerForPayer = (l: Ledger): Ledger => l;
export const planForView = (v: PlanVersion, withItems: boolean): Omit<PlanVersion, 'items'> & { items?: PlanItem[]; itemCount: number } => { const { items, ...rest } = v; return { ...rest, itemCount: items.length, ...(withItems ? { items } : {}) }; };

// ───────────── 3. media ─────────────
export type MediaKind = 'FACILITY' | 'TEAM' | 'BEFORE_AFTER';
export type ConsentKind = 'MEDIA_PUBLICATION' | 'TREATMENT' | 'NONE';
export interface MediaDerivative { derivativeId: string; kind: 'THUMBNAIL' | 'WEBP' | 'SOCIAL_PREVIEW' | 'CDN_COPY'; cacheTags: string[] }
export interface MediaRights { consentKind: ConsentKind; consentId: string | null; grantedAt: string | null; expiresAt: string | null; withdrawnAt: string | null }
export interface MediaAsset {
  assetId: string; organizationId: string; branchId: string | null; kind: MediaKind; /** Patient or staff the image shows; null for rooms and equipment. */ subjectRef: string | null;
  contentHash: string; reviewState: 'PENDING' | 'APPROVED' | 'REJECTED'; reviewedHash: string | null; reviewedBy: string | null; reviewedAt: string | null;
  rights: MediaRights; derivatives: MediaDerivative[]; version: number;
}
export type MediaReason = 'NO_PUBLICATION_RIGHT' | 'TREATMENT_CONSENT_IS_NOT_PUBLICATION_RIGHT' | 'RIGHT_NOT_YET_VALID' | 'RIGHT_EXPIRED' | 'RIGHT_WITHDRAWN' | 'REVIEW_NOT_APPROVED' | 'REVIEW_STALE' | 'REVIEWER_MISSING';
export function mediaDecision(a: MediaAsset, now: Date): { publishable: boolean; reasons: MediaReason[] } {
  const r: MediaReason[] = [];
  // A room or a piece of equipment shows nobody; everything else shows a person and needs that person's own, publication-specific right.
  if (a.kind !== 'FACILITY' || a.subjectRef) {
    const g = a.rights;
    if (g.withdrawnAt) r.push('RIGHT_WITHDRAWN');
    else if (g.consentKind === 'TREATMENT') r.push('TREATMENT_CONSENT_IS_NOT_PUBLICATION_RIGHT');
    else if (g.consentKind !== 'MEDIA_PUBLICATION' || !g.consentId || !g.grantedAt) r.push('NO_PUBLICATION_RIGHT');
    else if (Date.parse(g.grantedAt) > now.getTime()) r.push('RIGHT_NOT_YET_VALID');
    else if (g.expiresAt && Date.parse(g.expiresAt) <= now.getTime()) r.push('RIGHT_EXPIRED');
  }
  if (a.reviewState !== 'APPROVED') r.push('REVIEW_NOT_APPROVED');
  else { if (!a.reviewedBy) r.push('REVIEWER_MISSING'); if (a.reviewedHash !== a.contentHash) r.push('REVIEW_STALE'); }
  return { publishable: r.length === 0, reasons: r };
}
export const mediaCacheTag = (assetId: string): string => `dental-media:${assetId}`;
/** Everything that must disappear when a right is withdrawn: the asset's own tag and every derivative with its tags. Deduplicated and sorted so the plan is the same on every replay. */
export function withdrawalPlan(a: MediaAsset): { tags: string[]; derivativeIds: string[] } {
  const tags = new Set<string>([mediaCacheTag(a.assetId)]); const ids: string[] = [];
  for (const d of a.derivatives) { ids.push(d.derivativeId); d.cacheTags.forEach((x) => tags.add(x)); }
  return { tags: [...tags].sort(), derivativeIds: ids.sort() };
}

// ───────────── urgent requests ─────────────
export const URGENT_NOTICE = {
  receipt: 'REQUEST_RECEIVED' as const,
  guaranteedImmediateCare: false as const,
  expectedResponse: 'URGENT_TRIAGE_NO_GUARANTEE' as const,
  /** Shown beside every urgent receipt. A request received is never an appointment and never a promise of immediate care. */
  emergencyAdvice: 'IF_SEVERE_SWELLING_BREATHING_OR_BLEEDING_CALL_EMERGENCY_SERVICES' as const,
};

// ───────────── shared helpers ─────────────
export const GUEST_PREFIX = 'g:';
export const guestSessionHash = (siteId: string, sessionId: string): string => createHash('sha256').update(`dental-guest:${siteId}:${sessionId}`).digest('hex');
export const actorKeyOf = (siteId: string, a: { kind: 'GUEST' | 'PASSPORT' | 'DELEGATE'; subjectId?: string }): string | null => {
  if (!a.subjectId) return null;
  return a.kind === 'GUEST' ? `${GUEST_PREFIX}${guestSessionHash(siteId, a.subjectId).slice(0, 32)}` : `p:${a.subjectId}`;
};
export const phoneHash = (siteId: string, phone: string): string => createHash('sha256').update(`dental-phone:${siteId}:${phone.replace(/[^\d+]/g, '')}`).digest('hex');
export function validContact(c: Record<string, string> | undefined): { ok: true; name: string; phone: string } | { ok: false } {
  const name = (c?.name ?? '').trim(); const phone = (c?.phone ?? '').trim();
  return name.length >= 2 && name.length <= 80 && /^\+?[\d\s-]{7,20}$/.test(phone) ? { ok: true, name, phone } : { ok: false };
}
/** Late cancellation keeps the deposit; the cut-off and the amounts come from the clinic's published policy, never from the client. */
export function depositOnCancel(i: { depositPaidMinor: number; startsAt: string; cancelAt: Date; cutoffHours: number }): { refundMinor: number; retainedMinor: number } {
  if (i.depositPaidMinor <= 0) return { refundMinor: 0, retainedMinor: 0 };
  const early = Date.parse(i.startsAt) - i.cancelAt.getTime() >= i.cutoffHours * 60 * MIN;
  return early ? { refundMinor: i.depositPaidMinor, retainedMinor: 0 } : { refundMinor: 0, retainedMinor: i.depositPaidMinor };
}
