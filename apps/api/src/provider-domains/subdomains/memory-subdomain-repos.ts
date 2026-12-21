import { randomUUID } from 'node:crypto';
import type { ReservationPurpose, ReservationRecord, ReservationStatus } from './reservation-core';
import { PurposeBusyError, SlugHeldError, type RedirectRecord, type RedirectRepo, type ReservationRepo, type ReviewRecord, type ReviewRepo } from './subdomain.port';

/** In-memory ports with the same atomicity as the SQL ones (single-threaded synchronous checks). Unit tests and local fixtures only. */
export class MemoryReservations implements ReservationRepo {
  readonly rows = new Map<string, ReservationRecord>();
  private c<T>(v: T): T { return structuredClone(v); }
  async insertActive(r: ReservationRecord) {
    if (r.idempotencyKey) for (const x of this.rows.values()) if (x.siteId === r.siteId && x.idempotencyKey === r.idempotencyKey) return this.c(x);
    for (const x of this.rows.values()) {
      if (x.status !== 'ACTIVE') continue;
      if (x.slug === r.slug) throw new SlugHeldError(r.slug);
      if (x.siteId === r.siteId && x.purpose === r.purpose) throw new PurposeBusyError(this.c(x));
    }
    const rec = this.c({ ...r, id: r.id || randomUUID(), status: 'ACTIVE' as const });
    this.rows.set(rec.id, rec); return this.c(rec);
  }
  async get(id: string) { const r = this.rows.get(id); return r ? this.c(r) : null; }
  async activeBySlug(slug: string) { for (const r of this.rows.values()) if (r.status === 'ACTIVE' && r.slug === slug) return this.c(r); return null; }
  async activeBySitePurpose(siteId: string, p: ReservationPurpose) { for (const r of this.rows.values()) if (r.status === 'ACTIVE' && r.siteId === siteId && r.purpose === p) return this.c(r); return null; }
  async listActiveBySite(siteId: string) { return [...this.rows.values()].filter((r) => r.status === 'ACTIVE' && r.siteId === siteId).map((r) => this.c(r)); }
  async end(id: string, to: Exclude<ReservationStatus, 'ACTIVE'>, now: Date, onlyIfExpiredBy?: Date) {
    const r = this.rows.get(id);
    if (!r || r.status !== 'ACTIVE') return null;
    if (onlyIfExpiredBy && Date.parse(r.expiresAt) > onlyIfExpiredBy.getTime()) return null;
    r.status = to; r.endedAt = now.toISOString(); return this.c(r);
  }
  async extend(id: string, expected: number, expiresAt: string, now: Date) {
    const r = this.rows.get(id);
    if (!r || r.status !== 'ACTIVE' || Date.parse(r.expiresAt) <= now.getTime() || r.extensions !== expected) return null;
    r.expiresAt = expiresAt; r.extensions += 1; r.reminderSentAt = null; return this.c(r);
  }
  async listExpired(now: Date, limit: number) { return [...this.rows.values()].filter((r) => r.status === 'ACTIVE' && Date.parse(r.expiresAt) <= now.getTime()).slice(0, limit).map((r) => this.c(r)); }
  async listNeedingReminder(now: Date, beforeMs: number, limit: number) {
    return [...this.rows.values()].filter((r) => r.status === 'ACTIVE' && !r.reminderSentAt && Date.parse(r.expiresAt) > now.getTime() && Date.parse(r.expiresAt) - now.getTime() <= beforeMs).slice(0, limit).map((r) => this.c(r));
  }
  async markReminder(id: string, now: Date) { const r = this.rows.get(id); if (r) r.reminderSentAt = now.toISOString(); }
  async countCreatedSince(org: string, since: Date) { return [...this.rows.values()].filter((r) => r.organizationId === org && Date.parse(r.createdAt) >= since.getTime()).length; }
}
export class MemoryRedirects implements RedirectRepo {
  readonly rows = new Map<string, RedirectRecord>();
  async create(r: RedirectRecord) { this.rows.set(r.id, structuredClone(r)); return structuredClone(r); }
  async get(id: string) { const r = this.rows.get(id); return r ? structuredClone(r) : null; }
  async listBySite(siteId: string) { return [...this.rows.values()].filter((r) => r.siteId === siteId).map((r) => structuredClone(r)); }
  async revoke(id: string, now: Date) { const r = this.rows.get(id); if (r && !r.revokedAt) r.revokedAt = now.toISOString(); }
}
export class MemoryReviews implements ReviewRepo {
  readonly rows = new Map<string, ReviewRecord>();
  async get(slug: string) { const r = this.rows.get(slug); return r ? structuredClone(r) : null; }
  async open(r: ReviewRecord) { const e = this.rows.get(r.slug); if (e) return structuredClone(e); this.rows.set(r.slug, structuredClone(r)); return structuredClone(r); }
  async decide(slug: string, status: 'APPROVED' | 'REJECTED', by: string, now: Date) {
    const r = this.rows.get(slug); if (!r || r.status !== 'PENDING') return null;
    r.status = status; r.decidedBy = by; r.decidedAt = now.toISOString(); return structuredClone(r);
  }
  async listPending(limit: number) { return [...this.rows.values()].filter((r) => r.status === 'PENDING').slice(0, limit).map((r) => structuredClone(r)); }
}
