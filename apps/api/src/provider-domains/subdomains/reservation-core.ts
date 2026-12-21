/** V7 section 08: pure reservation rules. Server time only; nothing here reads a client clock. */
export const RESERVATION_DEFAULT_TTL_MS = 24 * 3600_000;
export const RESERVATION_MAX_TOTAL_MS = 72 * 3600_000;
export const RESERVATION_MAX_EXTENSIONS = 2;
export type ReservationPurpose = 'INITIAL' | 'RENAME';
export type ReservationStatus = 'ACTIVE' | 'CONSUMED' | 'RELEASED' | 'EXPIRED';

export interface ReservationRecord {
  id: string; siteId: string; organizationId: string; purpose: ReservationPurpose; slug: string; status: ReservationStatus;
  idempotencyKey: string | null; expiresAt: string; hardExpiresAt: string; extensions: number; reminderSentAt: string | null; endedAt: string | null; createdAt: string;
}
export interface ReservationPolicy {
  ttlMs: number; maxTotalMs: number; maxExtensions: number;
  /** Per organisation: reservations created within `windowMs`. */
  createLimit: { max: number; windowMs: number };
  /** Availability checks per actor within `windowMs` (the endpoint is debounced client-side; this is the server backstop). */
  checkLimit: { max: number; windowMs: number };
  /** The reminder hook fires when this much time is left. */
  reminderBeforeMs: number;
}
export function loadReservationPolicy(env: NodeJS.ProcessEnv = process.env): ReservationPolicy {
  const hours = (v: string | undefined, d: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number(v) || d)) * 3600_000;
  return {
    ttlMs: hours(env.PROVIDER_SITE_RESERVATION_TTL_HOURS, 24, 1, 72), maxTotalMs: RESERVATION_MAX_TOTAL_MS, maxExtensions: RESERVATION_MAX_EXTENSIONS,
    createLimit: { max: Number(env.PROVIDER_SITE_RESERVATION_CREATES_PER_DAY) || 10, windowMs: 24 * 3600_000 },
    checkLimit: { max: Number(env.PROVIDER_SITE_CHECKS_PER_MINUTE) || 60, windowMs: 60_000 },
    reminderBeforeMs: 3 * 3600_000,
  };
}
/** Server-authoritative: a reservation past `expiresAt` is dead whether or not the sweeper has marked it. */
export const isLive = (r: Pick<ReservationRecord, 'status' | 'expiresAt'>, now: Date): boolean => r.status === 'ACTIVE' && Date.parse(r.expiresAt) > now.getTime();
export function newExpiry(now: Date, p: ReservationPolicy): { expiresAt: string; hardExpiresAt: string } {
  return { expiresAt: new Date(now.getTime() + p.ttlMs).toISOString(), hardExpiresAt: new Date(now.getTime() + p.maxTotalMs).toISOString() };
}
/** Extension adds one TTL from the current expiry, never beyond the 72 h hard limit from creation. */
export function extendExpiry(r: ReservationRecord, now: Date, p: ReservationPolicy): { ok: true; expiresAt: string } | { ok: false; reason: 'NOT_LIVE' | 'MAX_EXTENSIONS' | 'AT_HARD_LIMIT' } {
  if (!isLive(r, now)) return { ok: false, reason: 'NOT_LIVE' };
  if (r.extensions >= p.maxExtensions) return { ok: false, reason: 'MAX_EXTENSIONS' };
  const hard = Date.parse(r.hardExpiresAt);
  const cur = Date.parse(r.expiresAt);
  if (cur >= hard) return { ok: false, reason: 'AT_HARD_LIMIT' };
  return { ok: true, expiresAt: new Date(Math.min(hard, cur + p.ttlMs)).toISOString() };
}
/** Sliding-window counter over event timestamps (ms). */
export function withinLimit(events: readonly number[], now: Date, lim: { max: number; windowMs: number }): boolean {
  return events.filter((t) => t > now.getTime() - lim.windowMs).length < lim.max;
}
