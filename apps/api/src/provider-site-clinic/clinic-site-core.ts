import { createHash } from 'node:crypto';
import { AXES, applyEvent, transitionsOf, type Axis, type Compensation, type JourneyState } from '../provider-sites/provider-sites-public';

/**
 * V6-E: pure decisions of the Clinic adapter for provider sites. No Nest, no Prisma, no I/O.
 * The booking system (BookingService + the Clinic calendar) stays the authority for appointments, slots and deposits; everything here only decides what the site may show,
 * accept or refuse, and how a booking maps onto the shared journey axes.
 */

export const CLINIC_PRODUCT = 'CLINIC' as const;
export const CLINIC_MODULES = ['clinic.booking', 'clinic.practitioners'] as const;
/** Hold shown to the patient when the Clinic gave none. Quotes live shorter than a hold so a price never outlives the slot it priced. */
export const QUOTE_TTL_MS = 10 * 60_000;
export const PAGE_SIZE = 20;
export const MAX_SLOT_OPTIONS = 50;
export const MAX_WINDOW_DAYS = 31;

// ───────────── opaque references ─────────────
export type Ref =
  | { kind: 'PRACTITIONER'; providerId: string }
  | { kind: 'BRANCH'; clinicId: string }
  | { kind: 'SERVICE'; providerId: string; typeId: string }
  | { kind: 'EARLIEST'; specialty: string; branch: string | null; durationMinutes: number | null }
  | { kind: 'SLOT'; providerId: string; typeId: string; startsAt: string };

const SAFE = /^[A-Za-z0-9_-]{1,80}$/;
const enc = (s: string): string => Buffer.from(s, 'utf8').toString('base64url');
const dec = (s: string): string | null => { try { const v = Buffer.from(s, 'base64url').toString('utf8'); return enc(v) === s ? v : null; } catch { return null; } };
/** Ids are encoded, so no provider-supplied character can break out of the ref grammar. */
export const refOf = (r: Ref): string => {
  switch (r.kind) {
    case 'PRACTITIONER': return `pr.${enc(r.providerId)}`;
    case 'BRANCH': return `br.${enc(r.clinicId)}`;
    case 'SERVICE': return `sv.${enc(r.providerId)}.${enc(r.typeId)}`;
    case 'EARLIEST': return `er.${enc(r.specialty)}.${enc(r.branch ?? '*')}.${r.durationMinutes ?? '*'}`;
    case 'SLOT': return `sl.${enc(r.providerId)}.${enc(r.typeId)}.${enc(r.startsAt)}`;
  }
};
export function parseRef(raw: unknown): Ref | null {
  if (typeof raw !== 'string' || raw.length > 400) return null;
  const [k, ...p] = raw.split('.');
  const d = (i: number): string | null => (p[i] && /^[A-Za-z0-9_-]+$/.test(p[i]!) ? dec(p[i]!) : null);
  if (k === 'pr' && p.length === 1) { const a = d(0); return a && SAFE.test(a) ? { kind: 'PRACTITIONER', providerId: a } : null; }
  if (k === 'br' && p.length === 1) { const a = d(0); return a && SAFE.test(a) ? { kind: 'BRANCH', clinicId: a } : null; }
  if (k === 'sv' && p.length === 2) { const a = d(0), b = d(1); return a && b && SAFE.test(a) && SAFE.test(b) ? { kind: 'SERVICE', providerId: a, typeId: b } : null; }
  if (k === 'er' && p.length === 3) {
    const s = d(0), b = d(1); const dur = p[2] === '*' ? null : Number(p[2]);
    if (!s || !b || s.length > 60 || (dur !== null && (!Number.isInteger(dur) || dur < 5 || dur > 480))) return null;
    return { kind: 'EARLIEST', specialty: s, branch: b === '*' ? null : b, durationMinutes: dur };
  }
  if (k === 'sl' && p.length === 3) {
    const a = d(0), b = d(1), t = d(2);
    if (!a || !b || !t || !SAFE.test(a) || !SAFE.test(b) || Number.isNaN(Date.parse(t)) || new Date(t).toISOString() !== t) return null;
    return { kind: 'SLOT', providerId: a, typeId: b, startsAt: t };
  }
  return null;
}

// ───────────── time and slot rules ─────────────
export interface Window { from: string; to: string }
export interface SlotRow { startsAt: string; endsAt: string }
const ms = (iso: string): number => Date.parse(iso);

/** Validates a requested search window: future-bounded, ordered, at most MAX_WINDOW_DAYS. */
export function normaliseWindow(from: unknown, to: unknown, now: Date): { ok: true; from: Date; to: Date } | { ok: false; code: 'WINDOW_INVALID' | 'WINDOW_TOO_LARGE' } {
  const f = typeof from === 'string' ? new Date(from) : null; const t = typeof to === 'string' ? new Date(to) : null;
  if (!f || !t || Number.isNaN(f.getTime()) || Number.isNaN(t.getTime()) || t <= f) return { ok: false, code: 'WINDOW_INVALID' };
  const start = f < now ? now : f;
  if (t <= start) return { ok: false, code: 'WINDOW_INVALID' };
  if (t.getTime() - start.getTime() > MAX_WINDOW_DAYS * 86_400_000) return { ok: false, code: 'WINDOW_TOO_LARGE' };
  return { ok: true, from: start, to: t };
}

/** A slot survives only if it is in the future, after the lead time, and overlaps no absence window of the clinician. Applied again at request time: a cached slot list never beats an absence. */
export function usableSlots(slots: readonly SlotRow[], absences: readonly Window[], now: Date, leadMinutes = 0): SlotRow[] {
  const earliest = now.getTime() + leadMinutes * 60_000;
  return slots.filter((s) => ms(s.startsAt) >= earliest && !absences.some((a) => ms(s.startsAt) < ms(a.to) && ms(s.endsAt) > ms(a.from))).sort((a, b) => ms(a.startsAt) - ms(b.startsAt));
}
export const slotIsAbsent = (s: SlotRow, absences: readonly Window[]): boolean => absences.some((a) => ms(s.startsAt) < ms(a.to) && ms(s.endsAt) > ms(a.from));

/** Earliest suitable slot across practitioners: soonest start, then shortest wait for the same start by stable provider id (deterministic, no hidden preference). */
export function earliestOptions<T extends { startsAt: string; providerId: string }>(options: readonly T[], limit = MAX_SLOT_OPTIONS): T[] {
  return [...options].sort((a, b) => ms(a.startsAt) - ms(b.startsAt) || (a.providerId < b.providerId ? -1 : a.providerId > b.providerId ? 1 : 0)).slice(0, limit);
}

export type EmptyReason = 'NONE' | 'NO_AVAILABILITY' | 'BRANCH_CLOSED' | 'SERVICE_PAUSED';
export function emptyReason(i: { optionCount: number; providersInScope: number; providersLive: number; branchOpen: boolean }): EmptyReason {
  if (i.optionCount > 0) return 'NONE';
  if (!i.branchOpen) return 'BRANCH_CLOSED';
  if (i.providersInScope > 0 && i.providersLive === 0) return 'SERVICE_PAUSED';
  return 'NO_AVAILABILITY';
}

// ───────────── follow-up (free) ─────────────
export interface PriorVisit { clinicianId: string; clinicId: string; typeId: string; completedAt: string; /** Visit that itself was a free follow-up never starts a new window. */ wasFollowUp: boolean }
export type FollowUpDecision = { free: false; reason: 'NO_POLICY' | 'NO_PRIOR_VISIT' | 'WINDOW_ELAPSED' | 'IDENTITY_NOT_VERIFIED' | 'ALREADY_USED' } | { free: true; reason: 'WITHIN_WINDOW'; anchoredOn: string };
/**
 * Free follow-up: only when the clinic PUBLISHED a window (days) for the visit type, the patient is a verified Passport holder (a guest cannot prove history), the prior visit was completed
 * with the SAME clinician, in the same clinic, and the new visit starts inside the window. A follow-up never opens another follow-up (no chain of free visits).
 */
export function followUpDecision(i: { windowDays: number | null; subjectVerified: boolean; prior: readonly PriorVisit[]; clinicId: string; clinicianId: string; startsAt: string }): FollowUpDecision {
  if (!i.windowDays || i.windowDays < 1 || i.windowDays > 90) return { free: false, reason: 'NO_POLICY' };
  if (!i.subjectVerified) return { free: false, reason: 'IDENTITY_NOT_VERIFIED' };
  const same = i.prior.filter((p) => p.clinicianId === i.clinicianId && p.clinicId === i.clinicId && ms(p.completedAt) <= ms(i.startsAt));
  if (!same.length) return { free: false, reason: 'NO_PRIOR_VISIT' };
  const anchor = same.filter((p) => !p.wasFollowUp).sort((a, b) => ms(b.completedAt) - ms(a.completedAt))[0];
  if (!anchor) return { free: false, reason: 'ALREADY_USED' };
  const used = same.some((p) => p.wasFollowUp && ms(p.completedAt) > ms(anchor.completedAt));
  if (used) return { free: false, reason: 'ALREADY_USED' };
  if (ms(i.startsAt) - ms(anchor.completedAt) > i.windowDays * 86_400_000) return { free: false, reason: 'WINDOW_ELAPSED' };
  return { free: true, reason: 'WITHIN_WINDOW', anchoredOn: anchor.completedAt };
}

// ───────────── price and deposit ─────────────
export interface FeeFacts { feeMinor: number; currency: string; depositRequired: boolean; depositMinor: number }
export interface PriceDecision { totalMinor: number; depositMinor: number; depositRequired: boolean; currency: string; freeFollowUp: boolean }
/** Server pricing. A free follow-up costs nothing and asks no deposit. The deposit can never exceed the visit fee. */
export function priceVisit(f: FeeFacts, follow: FollowUpDecision): PriceDecision {
  if (follow.free) return { totalMinor: 0, depositMinor: 0, depositRequired: false, currency: f.currency, freeFollowUp: true };
  const dep = f.depositRequired ? Math.min(Math.max(0, Math.trunc(f.depositMinor)), f.feeMinor) : 0;
  return { totalMinor: Math.max(0, Math.trunc(f.feeMinor)), depositMinor: dep, depositRequired: f.depositRequired && dep > 0, currency: f.currency, freeFollowUp: false };
}

export type DepositCheck = { ok: true } | { ok: false; code: 'DEPOSIT_POLICY_CHANGED' | 'DEPOSIT_CURRENCY_CHANGED' | 'DEPOSIT_EXCEEDS_FEE' };
/** The booking system computes the deposit when it holds the slot. If it differs from what the patient was quoted, the patient must see the new figure before committing. */
export function validateDeposit(quoted: { depositMinor: number; depositRequired: boolean; currency: string; totalMinor: number }, actual: { depositMinor: number; depositRequired: boolean; currency: string }): DepositCheck {
  if (quoted.currency !== actual.currency) return { ok: false, code: 'DEPOSIT_CURRENCY_CHANGED' };
  if (actual.depositMinor > quoted.totalMinor && quoted.totalMinor > 0) return { ok: false, code: 'DEPOSIT_EXCEEDS_FEE' };
  if (quoted.depositRequired !== actual.depositRequired || quoted.depositMinor !== actual.depositMinor) return { ok: false, code: 'DEPOSIT_POLICY_CHANGED' };
  return { ok: true };
}

// ───────────── booking status mapped onto the journey axes ─────────────
export type BookingStatus = 'INTENT' | 'HELD' | 'PENDING_CLINIC' | 'CONFIRMED' | 'CHECKED_IN' | 'COMPLETED' | 'NO_SHOW' | 'CANCELLED' | 'EXPIRED';
export type DepositStatus = 'NONE' | 'REQUIRED' | 'PAID' | 'REFUNDED' | 'FORFEITED' | 'RELEASED' | 'HOLD_FOR_REVIEW';
export interface DerivedAxes { request: string; payment: string; fulfillment: string; release: string }
/** Pure mapping. "Held" is only a reservation (RECEIVED), never a confirmed appointment; payment pending is not paid; completed is not released. */
export function deriveAxes(i: { status: string; depositStatus: string; refundRequested?: boolean; documentsReleased: boolean; failureCode?: string | null }): DerivedAxes {
  // A reservation the patient gave up (RELEASED_BY_PATIENT) is a cancellation, not an expiry.
  const request = i.status === 'EXPIRED' && i.failureCode === 'RELEASED_BY_PATIENT' ? 'CANCELLED' : ({ INTENT: 'RECEIVED', HELD: 'RECEIVED', PENDING_CLINIC: 'UNDER_REVIEW', CONFIRMED: 'CONFIRMED', CHECKED_IN: 'CONFIRMED', COMPLETED: 'CONFIRMED', NO_SHOW: 'CONFIRMED', CANCELLED: 'CANCELLED', EXPIRED: 'EXPIRED' } as Record<string, string>)[i.status] ?? 'RECEIVED';
  const payment = ({ NONE: 'NOT_REQUIRED', REQUIRED: 'PENDING', PAID: 'PAID', FORFEITED: 'PAID', RELEASED: 'PAID', HOLD_FOR_REVIEW: 'PAID', REFUNDED: 'REFUNDED' } as Record<string, string>)[i.depositStatus] ?? 'PENDING';
  const fulfillment = i.status === 'CHECKED_IN' ? 'IN_PROGRESS' : i.status === 'COMPLETED' ? 'COMPLETED' : i.status === 'NO_SHOW' ? 'FAILED' : 'NOT_STARTED';
  return { request, payment: i.refundRequested && payment === 'PAID' ? 'REFUND_PENDING' : payment, fulfillment, release: i.documentsReleased ? 'RELEASED' : 'NOT_RELEASED' };
}

/** Shortest legal path between two states of an axis (the shared journey tables were drawn for pick-up flows; a clinic visit passes its intermediate states in one step). */
export function pathTo(axis: Axis, from: string, to: string): string[] | null {
  if (from === to) return [];
  const t = transitionsOf(axis); const q: Array<{ s: string; p: string[] }> = [{ s: from, p: [] }]; const seen = new Set([from]);
  while (q.length) { const { s, p } = q.shift()!; for (const n of t[s] ?? []) { if (seen.has(n)) continue; if (n === to) return [...p, n]; seen.add(n); q.push({ s: n, p: [...p, n] }); } }
  return null;
}

/**
 * Brings a journey in line with the derived axes by applying ordinary journey events (so duplicates, reordering, expiry and compensations behave exactly as the engine defines).
 * Event ids are derived from (journey, axis, target, bookingVersion), so replaying the same observation is a no-op. Returns the new state and the NEW compensations.
 */
export function syncJourney(s: JourneyState, d: DerivedAxes, at: string, observation: string): { state: JourneyState; compensations: Compensation[]; changed: boolean } {
  let state = s; const comps: Compensation[] = []; let changed = false;
  // Payment first so that money seen together with a terminal request is recognised as such, then request, then the rest.
  for (const axis of ['payment', 'request', 'fulfillment', 'release'] as const) {
    const target = d[axis];
    const path = pathTo(axis, state[axis] as string, target);
    if (!path) continue; // backwards or unreachable observation: the journey never moves backwards, the product's own record stays authoritative
    for (const to of path) {
      const r = applyEvent(state, { eventId: `${s.journeyId}:${axis}:${to}:${observation}`, axis, to, seq: state.seq[axis] + 1, at, correlationId: s.correlationId });
      if (r.outcome === 'APPLIED') { changed = true; comps.push(...r.compensations); }
      state = r.state;
    }
  }
  return { state, compensations: comps, changed };
}
export const journeyAxes = AXES;

// ───────────── ownership, guest and claim ─────────────
export const GUEST_PREFIX = 'guest:';
export const isGuestSub = (sub: string): boolean => sub.startsWith(GUEST_PREFIX);
const h = (tag: string, v: string): string => createHash('sha256').update(`${tag}:${v}`).digest('hex');
export const guestSessionHash = (siteId: string, sessionId: string): string => h('clinic-site-guest', `${siteId}|${sessionId}`);
export const phoneHash = (siteId: string, phone: string): string => h('clinic-site-phone', `${siteId}|${normalisePhone(phone) ?? phone}`);
export const actorKeyOf = (kind: string, subjectId: string): string => h('clinic-site-actor', `${kind}|${subjectId}`);
/** Digits with an optional leading plus, 8 to 15 digits. Anything else is refused: the number is used to match a later claim. */
export function normalisePhone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.replace(/[\s().-]/g, '');
  return /^\+?[0-9]{8,15}$/.test(s) ? (s.startsWith('+') ? s : `+${s}`) : null;
}
export function validContact(c: unknown): { ok: true; name: string; phone: string } | { ok: false; code: 'CONTACT_REQUIRED' | 'CONTACT_INVALID' } {
  if (!c || typeof c !== 'object') return { ok: false, code: 'CONTACT_REQUIRED' };
  const o = c as Record<string, unknown>;
  const name = typeof o.name === 'string' ? o.name.trim() : '';
  const phone = normalisePhone(o.phone);
  if (!name || o.phone === undefined) return { ok: false, code: 'CONTACT_REQUIRED' };
  if (name.length < 2 || name.length > 80 || /[<>\u0000-\u001f]/.test(name) || !phone) return { ok: false, code: 'CONTACT_INVALID' };
  return { ok: true, name, phone };
}

export interface ClaimFacts {
  ownerKind: 'GUEST' | 'PASSPORT'; contactPhoneHash: string | null; siteId: string; claimedAt: string | null;
  claimant: { sub: string; verifiedPhone: string | null; phoneVerified: boolean };
}
export type ClaimDecision = { ok: true } | { ok: false; code: 'NOT_A_GUEST_BOOKING' | 'ALREADY_CLAIMED' | 'CLAIM_UNVERIFIED' | 'CLAIM_CONTACT_MISMATCH' | 'CLAIMANT_IS_GUEST' };
/** A guest booking is claimed only by a Passport holder whose phone is VERIFIED and equals the contact phone given at booking. An unverified claimant gets nothing, and nothing says why beyond that. */
export function decideClaim(f: ClaimFacts): ClaimDecision {
  if (isGuestSub(f.claimant.sub)) return { ok: false, code: 'CLAIMANT_IS_GUEST' };
  if (f.claimedAt) return { ok: false, code: 'ALREADY_CLAIMED' };
  if (f.ownerKind !== 'GUEST') return { ok: false, code: 'NOT_A_GUEST_BOOKING' };
  if (!f.claimant.phoneVerified || !f.claimant.verifiedPhone) return { ok: false, code: 'CLAIM_UNVERIFIED' };
  if (!f.contactPhoneHash || phoneHash(f.siteId, f.claimant.verifiedPhone) !== f.contactPhoneHash) return { ok: false, code: 'CLAIM_CONTACT_MISMATCH' };
  return { ok: true };
}

// ───────────── branch transfer, reschedule ─────────────
export interface TransferFacts {
  organizationId: string; fromClinicId: string; toClinicId: string; targetInScope: boolean; sameSite: boolean;
  requestState: string; startsAt: string; now: string; minNoticeMinutes: number;
}
export type TransferDecision = { ok: true; keepsAttribution: true; needsFreshQuote: true } | { ok: false; code: 'TRANSFER_NOT_ALLOWED_STATE' | 'TRANSFER_SAME_BRANCH' | 'TRANSFER_TARGET_OUT_OF_SCOPE' | 'TRANSFER_TOO_LATE' | 'TRANSFER_OTHER_SITE' };
/** A branch transfer is a NEW reservation priced and checked from scratch at the target; the old one is released only after the new one exists. Same organisation and same site only. */
export function decideTransfer(f: TransferFacts): TransferDecision {
  if (!['RECEIVED', 'UNDER_REVIEW', 'CONFIRMED'].includes(f.requestState)) return { ok: false, code: 'TRANSFER_NOT_ALLOWED_STATE' };
  if (f.fromClinicId === f.toClinicId) return { ok: false, code: 'TRANSFER_SAME_BRANCH' };
  if (!f.sameSite || !f.targetInScope) return { ok: false, code: f.sameSite ? 'TRANSFER_TARGET_OUT_OF_SCOPE' : 'TRANSFER_OTHER_SITE' };
  if (ms(f.startsAt) - ms(f.now) < f.minNoticeMinutes * 60_000) return { ok: false, code: 'TRANSFER_TOO_LATE' };
  return { ok: true, keepsAttribution: true, needsFreshQuote: true };
}

export const ACTIONS_BY_REQUEST: Record<string, readonly string[]> = {
  RECEIVED: ['CONFIRM', 'CANCEL'], UNDER_REVIEW: ['CANCEL'], CONFIRMED: ['CANCEL', 'RESCHEDULE', 'TRANSFER', 'CHECK_IN'], DECLINED: ['REBOOK'], EXPIRED: ['REBOOK'], CANCELLED: ['REBOOK'],
};
/** What the patient may do now, from the derived state only (the server still re-checks every action). */
export function availableActions(i: { status: string; request: string; payment: string; fulfillment: string; startsAt: string; now: string }): string[] {
  const a = new Set(ACTIONS_BY_REQUEST[i.request] ?? []);
  if (i.status !== 'CONFIRMED') { a.delete('RESCHEDULE'); a.delete('TRANSFER'); a.delete('CHECK_IN'); }
  if (i.payment === 'PENDING' && ['RECEIVED', 'UNDER_REVIEW', 'CONFIRMED'].includes(i.request)) a.add('PAY_DEPOSIT');
  if (i.fulfillment === 'COMPLETED' || i.status === 'NO_SHOW') a.add('REBOOK');
  if (i.fulfillment !== 'NOT_STARTED' || ms(i.startsAt) < ms(i.now) - 12 * 3_600_000) { a.delete('RESCHEDULE'); a.delete('TRANSFER'); }
  return [...a];
}

/** A request stays on the sweeper's list while anything can still change: a live request, money in flight, or a visit not yet finished. */
export function isOpenJourney(j: { request: string; payment: string; fulfillment: string }): boolean {
  const terminal = ['DECLINED', 'EXPIRED', 'CANCELLED'].includes(j.request);
  const moneyInFlight = j.payment === 'PAID' || j.payment === 'REFUND_PENDING' || j.payment === 'PENDING' || j.payment === 'AUTHORIZED';
  if (terminal) return moneyInFlight && j.payment !== 'PENDING';
  return !(['COMPLETED', 'FAILED'].includes(j.fulfillment) && !moneyInFlight);
}
