import type { ReservationPurpose, ReservationRecord, ReservationStatus } from './reservation-core';

export class SlugHeldError extends Error { constructor(public readonly slug: string) { super(`slug held: ${slug}`); } }
export class PurposeBusyError extends Error { constructor(public readonly existing: ReservationRecord) { super('site already has an active reservation for this purpose'); } }

/** Atomic guarantees every implementation MUST give: at most one ACTIVE row per slug and at most one ACTIVE row per (site, purpose); (site, idempotencyKey) is unique. */
export interface ReservationRepo {
  /** Inserts an ACTIVE reservation. Throws SlugHeldError / PurposeBusyError. A repeated (siteId, idempotencyKey) returns the stored row unchanged. */
  insertActive(r: ReservationRecord): Promise<ReservationRecord>;
  get(id: string): Promise<ReservationRecord | null>;
  activeBySlug(slug: string): Promise<ReservationRecord | null>;
  activeBySitePurpose(siteId: string, purpose: ReservationPurpose): Promise<ReservationRecord | null>;
  listActiveBySite(siteId: string): Promise<ReservationRecord[]>;
  /** ACTIVE -> `to`, only if still ACTIVE (and, when `onlyIfExpiredBy` is given, only if expiresAt <= it). Returns the row if this call ended it, else null. */
  end(id: string, to: Exclude<ReservationStatus, 'ACTIVE'>, now: Date, onlyIfExpiredBy?: Date): Promise<ReservationRecord | null>;
  /** Sets a new expiry only if still ACTIVE, still live at `now` and extensions == expected. */
  extend(id: string, expectedExtensions: number, expiresAt: string, now: Date): Promise<ReservationRecord | null>;
  listExpired(now: Date, limit: number): Promise<ReservationRecord[]>;
  listNeedingReminder(now: Date, beforeMs: number, limit: number): Promise<ReservationRecord[]>;
  markReminder(id: string, now: Date): Promise<void>;
  countCreatedSince(organizationId: string, since: Date): Promise<number>;
}

export interface RedirectRecord { id: string; siteId: string; kind: 'QR'; label: string | null; revokedAt: string | null; createdAt: string }
export interface RedirectRepo {
  create(r: RedirectRecord): Promise<RedirectRecord>;
  get(id: string): Promise<RedirectRecord | null>;
  listBySite(siteId: string): Promise<RedirectRecord[]>;
  revoke(id: string, now: Date): Promise<void>;
}

export interface ReviewRecord { slug: string; siteId: string; organizationId: string; reason: string; status: 'PENDING' | 'APPROVED' | 'REJECTED'; decidedBy: string | null; decidedAt: string | null; createdAt: string }
export interface ReviewRepo {
  get(slug: string): Promise<ReviewRecord | null>;
  /** Creates PENDING unless a row exists (any status): idempotent. */
  open(r: ReviewRecord): Promise<ReviewRecord>;
  decide(slug: string, status: 'APPROVED' | 'REJECTED', by: string, now: Date): Promise<ReviewRecord | null>;
  listPending(limit: number): Promise<ReviewRecord[]>;
}
