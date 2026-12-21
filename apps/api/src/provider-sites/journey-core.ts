/**
 * V6-B journey state: typed, independent axes for one patient request that started on a provider site. Pure, no I/O.
 *
 * The axes never imply each other: "request received" is not "appointment confirmed", "payment pending" is not "paid", "prepared" is not "handed over",
 * "completed" is not "released". Each axis has its own forward-only transition table. Events carry an id (duplicates are ignored) and a per-axis sequence
 * (out-of-order or replayed callbacks cannot move an axis backwards). Cross-axis conflicts (money after expiry, a reservation that outlived the request)
 * are not hidden: they produce explicit COMPENSATION actions for the owning system to execute once, idempotently.
 */
export const AXES = ['request', 'payment', 'fulfillment', 'release'] as const;
export type Axis = (typeof AXES)[number];

export const REQUEST_STATES = ['RECEIVED', 'UNDER_REVIEW', 'CONFIRMED', 'DECLINED', 'EXPIRED', 'CANCELLED'] as const;
export const PAYMENT_STATES = ['NOT_REQUIRED', 'PENDING', 'AUTHORIZED', 'PAID', 'FAILED', 'REFUND_PENDING', 'REFUNDED'] as const;
export const FULFILLMENT_STATES = ['NOT_STARTED', 'IN_PROGRESS', 'PREPARED', 'HANDED_OVER', 'COMPLETED', 'FAILED'] as const;
export const RELEASE_STATES = ['NOT_RELEASED', 'RELEASED', 'WITHDRAWN'] as const;
export type RequestState = (typeof REQUEST_STATES)[number];
export type PaymentState = (typeof PAYMENT_STATES)[number];
export type FulfillmentState = (typeof FULFILLMENT_STATES)[number];
export type ReleaseState = (typeof RELEASE_STATES)[number];

const T = {
  request: { RECEIVED: ['UNDER_REVIEW', 'CONFIRMED', 'DECLINED', 'EXPIRED', 'CANCELLED'], UNDER_REVIEW: ['CONFIRMED', 'DECLINED', 'EXPIRED', 'CANCELLED'], CONFIRMED: ['CANCELLED'], DECLINED: [], EXPIRED: [], CANCELLED: [] },
  payment: { NOT_REQUIRED: [], PENDING: ['AUTHORIZED', 'PAID', 'FAILED'], AUTHORIZED: ['PAID', 'FAILED'], PAID: ['REFUND_PENDING'], FAILED: ['PENDING'], REFUND_PENDING: ['REFUNDED', 'PAID'], REFUNDED: [] },
  fulfillment: { NOT_STARTED: ['IN_PROGRESS', 'FAILED'], IN_PROGRESS: ['PREPARED', 'FAILED'], PREPARED: ['HANDED_OVER', 'FAILED'], HANDED_OVER: ['COMPLETED'], COMPLETED: [], FAILED: ['IN_PROGRESS'] },
  release: { NOT_RELEASED: ['RELEASED'], RELEASED: ['WITHDRAWN'], WITHDRAWN: ['RELEASED'] },
} as const satisfies Record<Axis, Record<string, readonly string[]>>;
export const transitionsOf = (axis: Axis): Record<string, readonly string[]> => T[axis];

export interface JourneyState {
  journeyId: string;
  /** Opaque, stable across channels (web, app, staff worklist, payment callback, notification). */
  correlationId: string;
  siteId: string;
  product: string;
  request: RequestState; payment: PaymentState; fulfillment: FulfillmentState; release: ReleaseState;
  /** Highest accepted sequence per axis. */
  seq: Record<Axis, number>;
  /** Event ids already applied (bounded). */
  seen: string[];
  /** Reservation held at the product system, if any. */
  reservation: { held: boolean; expiresAt: string | null };
  /** Compensations already emitted (so they are never emitted twice). */
  emitted: string[];
  version: number;
}
export const SEEN_CAP = 200;
export function newJourney(p: { journeyId: string; correlationId: string; siteId: string; product: string; paymentRequired: boolean; reservationExpiresAt?: string | null }): JourneyState {
  return { journeyId: p.journeyId, correlationId: p.correlationId, siteId: p.siteId, product: p.product, request: 'RECEIVED', payment: p.paymentRequired ? 'PENDING' : 'NOT_REQUIRED', fulfillment: 'NOT_STARTED', release: 'NOT_RELEASED', seq: { request: 0, payment: 0, fulfillment: 0, release: 0 }, seen: [], reservation: { held: !!p.reservationExpiresAt, expiresAt: p.reservationExpiresAt ?? null }, emitted: [], version: 1 };
}

export interface JourneyEvent { eventId: string; axis: Axis; to: string; seq: number; at: string; correlationId: string }
export type Compensation =
  | { kind: 'REFUND_REQUIRED'; reason: 'PAID_AFTER_TERMINAL_REQUEST' | 'REQUEST_CANCELLED_AFTER_PAYMENT'; journeyId: string }
  | { kind: 'RELEASE_RESERVATION'; journeyId: string; reason: 'REQUEST_TERMINAL' | 'RESERVATION_EXPIRED' }
  | { kind: 'WITHDRAW_RELEASE'; journeyId: string; reason: 'REQUEST_CANCELLED' };
export type Outcome = 'APPLIED' | 'DUPLICATE' | 'STALE' | 'ILLEGAL' | 'WRONG_CORRELATION';
export interface ApplyResult { state: JourneyState; outcome: Outcome; compensations: Compensation[] }

const TERMINAL_REQUEST: readonly RequestState[] = ['DECLINED', 'EXPIRED', 'CANCELLED'];

/** Apply one event. Pure: returns the next state and any NEW compensations. Never throws on replays or reordering. */
export function applyEvent(s: JourneyState, e: JourneyEvent): ApplyResult {
  if (e.correlationId !== s.correlationId) return { state: s, outcome: 'WRONG_CORRELATION', compensations: [] };
  if (s.seen.includes(e.eventId)) return { state: s, outcome: 'DUPLICATE', compensations: [] };
  const cur = s[e.axis] as string;
  const mark = (state: JourneyState): JourneyState => ({ ...state, seen: [...state.seen, e.eventId].slice(-SEEN_CAP), version: state.version + 1 });
  if (e.seq <= s.seq[e.axis]) return { state: mark(s), outcome: 'STALE', compensations: [] };
  const allowed = (T[e.axis] as Record<string, readonly string[]>)[cur] ?? [];
  if (!allowed.includes(e.to)) return { state: mark({ ...s, seq: { ...s.seq, [e.axis]: Math.max(s.seq[e.axis], e.seq) } }), outcome: 'ILLEGAL', compensations: [] };
  let next: JourneyState = mark({ ...s, [e.axis]: e.to, seq: { ...s.seq, [e.axis]: e.seq } } as JourneyState);
  const comps: Compensation[] = [];
  const emit = (key: string, c: Compensation) => { if (!next.emitted.includes(key)) { next = { ...next, emitted: [...next.emitted, key] }; comps.push(c); } };
  if (TERMINAL_REQUEST.includes(next.request) && next.reservation.held) { next = { ...next, reservation: { held: false, expiresAt: null } }; emit('RELEASE_RESERVATION', { kind: 'RELEASE_RESERVATION', journeyId: s.journeyId, reason: 'REQUEST_TERMINAL' }); }
  if (TERMINAL_REQUEST.includes(next.request) && next.payment === 'PAID') emit('REFUND_REQUIRED', { kind: 'REFUND_REQUIRED', journeyId: s.journeyId, reason: next.request === 'CANCELLED' ? 'REQUEST_CANCELLED_AFTER_PAYMENT' : 'PAID_AFTER_TERMINAL_REQUEST' });
  if (next.request === 'CANCELLED' && next.release === 'RELEASED') emit('WITHDRAW_RELEASE', { kind: 'WITHDRAW_RELEASE', journeyId: s.journeyId, reason: 'REQUEST_CANCELLED' });
  return { state: next, outcome: 'APPLIED', compensations: comps };
}

/** Time-driven expiry: an unconfirmed request whose reservation lapsed becomes EXPIRED exactly once (payment arriving later is refunded by `applyEvent`). */
export function expireIfDue(s: JourneyState, now: Date, eventId: string, seq: number): ApplyResult {
  if (!(s.request === 'RECEIVED' || s.request === 'UNDER_REVIEW') || !s.reservation.held || !s.reservation.expiresAt || Date.parse(s.reservation.expiresAt) > now.getTime()) return { state: s, outcome: 'STALE', compensations: [] };
  return applyEvent(s, { eventId, axis: 'request', to: 'EXPIRED', seq, at: now.toISOString(), correlationId: s.correlationId });
}
