import { Injectable } from '@nestjs/common';
import type { ProfessionalCalendarEntry } from '@kiorly/prisma-client';
import { Prisma } from '@kiorly/prisma-client';
import { badRequest, conflict, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { freeBusy, withinHours, type Hours, type Segment } from './availability';

type Tx = Prisma.TransactionClient;

export const CATEGORIES = ['APPOINTMENT', 'SURGERY', 'TELEMEDICINE', 'TRAVEL_CASE', 'NURSING', 'ON_CALL', 'EXTERNAL', 'PERSONAL_BLOCK'] as const;
export const HOLD_TTL_S = 600;
/** Minimum gap between two commitments at different facilities, unless the caller asks for more. */
export const TRAVEL_MIN = 30;
/** A source that has not reported for this long makes availability uncertain. */
export const SYNC_STALE_MS = 15 * 60_000;
const ACTIVE = ['HELD', 'CONFIRMED'];

export interface BookingRequest {
  practitionerId: string;
  source: string;
  sourceRef: string;
  category: string;
  orgRef?: string | null;
  facilityId?: string | null;
  /** A bounded resource of that facility; capacity is enforced across practitioners. */
  resourceKey?: string | null;
  startsAt: Date;
  endsAt: Date;
  prepMin?: number;
  recoveryMin?: number;
  holdTtlSeconds?: number;
  /** When the hold stops by a clock the source owns. Wins over holdTtlSeconds. */
  holdExpiresAt?: Date;
  /** Book as confirmed at once (a personal block, an already agreed commitment). */
  confirmed?: boolean;
  /** Refuse outside the practitioner's published hours. Not set where the source owns the hours (a clinic slot). */
  respectHours?: boolean;
  title?: string | null;
  actor: string;
}

/** The one writer of practitioner time. Every write takes the practitioner's advisory lock, and the database refuses an overlap even if a writer did not. */
@Injectable()
export class ProfessionalCalendarService {
  constructor(private readonly prisma: PrismaService) {}

  private async locked<T>(practitionerId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'procal:' + practitionerId}))`;
      await tx.professionalCalendarEntry.updateMany({ where: { practitionerId, state: 'HELD', holdExpiresAt: { lte: new Date() } }, data: { state: 'EXPIRED' } });
      return fn(tx);
    }, { maxWait: 15_000, timeout: 15_000 });
  }

  /** Active entries that collide with a window, counting travel time between different facilities. */
  private async clashes(tx: Tx, practitionerId: string, from: Date, to: Date, facilityId: string | null, exceptId?: string) {
    const margin = TRAVEL_MIN * 60_000;
    const near = await tx.professionalCalendarEntry.findMany({
      where: { practitionerId, state: { in: ACTIVE }, blockedFrom: { lt: new Date(to.getTime() + margin) }, blockedTo: { gt: new Date(from.getTime() - margin) }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    });
    return near.filter((e) => {
      const gap = facilityId && e.facilityId && e.facilityId !== facilityId ? margin : 0;
      return e.blockedFrom.getTime() < to.getTime() + gap && e.blockedTo.getTime() > from.getTime() - gap;
    });
  }

  private async isUncertain(db: Tx | PrismaService, practitionerId: string): Promise<boolean> {
    const links = await db.professionalLink.findMany({ where: { practitionerId, requiresSync: true } });
    return links.some((l) => !l.lastSyncAt || Date.now() - l.lastSyncAt.getTime() > SYNC_STALE_MS);
  }

  private async hours(db: Tx | PrismaService, practitionerId: string, facilityId?: string | null): Promise<Hours[]> {
    return db.professionalWorkingHours.findMany({ where: { practitionerId, ...(facilityId ? { OR: [{ facilityId }, { facilityId: null }] } : {}) } });
  }

  private windows(r: BookingRequest) {
    if (Number.isNaN(r.startsAt.getTime()) || Number.isNaN(r.endsAt.getTime()) || r.endsAt <= r.startsAt) throw badRequest('INVALID_WINDOW', 'endsAt must be after startsAt');
    if (r.endsAt.getTime() - r.startsAt.getTime() > 31 * 86_400_000) throw badRequest('INVALID_WINDOW', 'A single commitment cannot exceed 31 days');
    return { blockedFrom: new Date(r.startsAt.getTime() - (r.prepMin ?? 0) * 60_000), blockedTo: new Date(r.endsAt.getTime() + (r.recoveryMin ?? 0) * 60_000) };
  }

  /** The resource lock is always taken after the practitioner lock, so two writers can never wait on each other. */
  private async assertResource(tx: Tx, facilityId: string, resourceKey: string, w: { blockedFrom: Date; blockedTo: Date }, exceptId?: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`procal-res:${facilityId}:${resourceKey}`}))`;
    const limit = await tx.professionalResourceLimit.findUnique({ where: { facilityId_resourceKey: { facilityId, resourceKey } } });
    const used = await tx.professionalCalendarEntry.count({ where: { facilityId, resourceKey, ...this.activeWhere(w.blockedFrom, w.blockedTo), ...(exceptId ? { id: { not: exceptId } } : {}) } });
    if (used >= (limit?.capacity ?? 1)) throw conflict('RESOURCE_NOT_AVAILABLE', 'The facility resource is fully booked at that time');
  }

  /** No more than the facility's on-call minutes in any seven days that include the new shift; the required rest after it is blocked time. */
  private async assertOnCall(tx: Tx, r: BookingRequest, w: { blockedFrom: Date; blockedTo: Date }, exceptId?: string) {
    const limit = await tx.professionalOnCallLimit.findUnique({ where: { facilityId: r.facilityId! } });
    if (!limit) return;
    w.blockedTo = new Date(Math.max(w.blockedTo.getTime(), r.endsAt.getTime() + limit.restAfterMinutes * 60_000));
    const week = 7 * 86_400_000;
    const others = await tx.professionalCalendarEntry.findMany({
      where: { practitionerId: r.practitionerId, category: 'ON_CALL', state: { in: ACTIVE }, startsAt: { gt: new Date(r.startsAt.getTime() - week), lt: new Date(r.endsAt.getTime() + week) }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    });
    const shifts = [...others, r];
    for (const anchor of shifts) {
      const from = anchor.startsAt.getTime(), to = from + week;
      if (!(r.startsAt.getTime() < to && r.endsAt.getTime() > from)) continue;
      const minutes = shifts.reduce((n, s) => n + Math.max(0, Math.min(to, s.endsAt.getTime()) - Math.max(from, s.startsAt.getTime())), 0) / 60_000;
      if (minutes > limit.maxMinutesPer7d) throw conflict('ON_CALL_LIMIT', 'This would exceed the on-call limit');
    }
  }

  async facilityRules(facilityId: string) {
    const [hours, resources, onCall] = await Promise.all([
      this.prisma.professionalFacilityHours.findMany({ where: { facilityId }, orderBy: [{ weekday: 'asc' }, { startMinute: 'asc' }] }),
      this.prisma.professionalResourceLimit.findMany({ where: { facilityId }, orderBy: { resourceKey: 'asc' } }),
      this.prisma.professionalOnCallLimit.findUnique({ where: { facilityId } }),
    ]);
    return { hours, resources, onCall };
  }

  /** Replaces only the parts given. */
  async setFacilityRules(facilityId: string, input: { hours?: Array<{ weekday: number; startMinute: number; endMinute: number; timezone: string }>; resources?: Array<{ resourceKey: string; capacity: number }>; onCall?: { maxMinutesPer7d: number; restAfterMinutes?: number } }) {
    for (const h of input.hours ?? []) this.checkHours(h);
    await this.prisma.$transaction(async (tx) => {
      if (input.hours) {
        await tx.professionalFacilityHours.deleteMany({ where: { facilityId } });
        await tx.professionalFacilityHours.createMany({ data: input.hours.map((h) => ({ ...h, facilityId })) });
      }
      if (input.resources) {
        await tx.professionalResourceLimit.deleteMany({ where: { facilityId } });
        await tx.professionalResourceLimit.createMany({ data: input.resources.map((x) => ({ ...x, facilityId })) });
      }
      if (input.onCall) await tx.professionalOnCallLimit.upsert({ where: { facilityId }, create: { ...input.onCall, facilityId }, update: input.onCall });
    });
    return this.facilityRules(facilityId);
  }

  private checkHours(r: { startMinute: number; endMinute: number; timezone: string }) {
    if (r.endMinute <= r.startMinute) throw badRequest('INVALID_HOURS', 'Working hours must end after they start');
    try { new Intl.DateTimeFormat('en', { timeZone: r.timezone }); } catch { throw badRequest('INVALID_TIMEZONE', `Unknown time zone ${r.timezone}`); }
  }

  /**
   * Take (or move, for the same source reference) a hold. Idempotent: the same request returns the same row. A refusal changes nothing,
   * so a failed reschedule keeps the old time. High-consequence surgery is refused while availability is uncertain.
   */
  async hold(r: BookingRequest): Promise<{ entry: ProfessionalCalendarEntry; warnings: string[] }> {
    const w = this.windows(r);
    return this.locked(r.practitionerId, async (tx) => {
      const prior = await tx.professionalCalendarEntry.findFirst({ where: { source: { in: [r.source] }, sourceRef: r.sourceRef } });
      if (prior && prior.practitionerId !== r.practitionerId) throw conflict('REFERENCE_IN_USE', 'This reference already belongs to another commitment');
      const uncertain = await this.isUncertain(tx, r.practitionerId);
      const warnings = uncertain ? ['AVAILABILITY_UNCERTAIN'] : [];
      const same = prior && ACTIVE.includes(prior.state) && prior.startsAt.getTime() === r.startsAt.getTime() && prior.endsAt.getTime() === r.endsAt.getTime();
      if (same) return { entry: prior, warnings };
      if (uncertain && r.category === 'SURGERY') throw conflict('AVAILABILITY_UNKNOWN', 'A connected calendar has not reported recently; surgery cannot be reserved until it does');
      if (r.category === 'ON_CALL' && r.facilityId) await this.assertOnCall(tx, r, w, prior?.id);
      if (r.facilityId && r.resourceKey) await this.assertResource(tx, r.facilityId, r.resourceKey, w, prior?.id);
      if (r.respectHours && r.facilityId) {
        const open = await tx.professionalFacilityHours.findMany({ where: { facilityId: r.facilityId } });
        if (open.length && !withinHours(open, { from: r.startsAt, to: r.endsAt })) throw conflict('OUTSIDE_FACILITY_HOURS', 'The facility is not open at that time');
      }
      if (r.respectHours) {
        const hours = await this.hours(tx, r.practitionerId, r.facilityId);
        if (hours.length && !withinHours(hours, { from: r.startsAt, to: r.endsAt })) throw conflict('OUTSIDE_WORKING_HOURS', 'The practitioner does not work at that time');
      }
      if ((await this.clashes(tx, r.practitionerId, w.blockedFrom, w.blockedTo, r.facilityId ?? null, prior?.id)).length) {
        throw conflict('PRACTITIONER_NOT_AVAILABLE', 'The practitioner is not available at that time');
      }
      const confirmed = r.confirmed || (!!prior && prior.state === 'CONFIRMED');
      const data = {
        practitionerId: r.practitionerId, category: r.category, orgRef: r.orgRef ?? null, facilityId: r.facilityId ?? null, resourceKey: r.resourceKey ?? null,
        startsAt: r.startsAt, endsAt: r.endsAt, ...w, enforced: true, privateTitle: r.title ?? null,
        state: confirmed ? 'CONFIRMED' : 'HELD',
        holdExpiresAt: confirmed ? null : (r.holdExpiresAt ?? new Date(Date.now() + (r.holdTtlSeconds ?? HOLD_TTL_S) * 1000)),
      };
      const entry = prior
        ? await tx.professionalCalendarEntry.update({ where: { id: prior.id }, data })
        : await tx.professionalCalendarEntry.create({ data: { ...data, source: r.source, sourceRef: r.sourceRef, createdBy: r.actor } });
      return { entry, warnings };
    });
  }

  private async byRef(source: string, sourceRef: string) {
    return this.prisma.professionalCalendarEntry.findFirst({ where: { source: { in: [source] }, sourceRef } });
  }

  /** Confirm a hold. An expired hold is re-taken only if the time is still free. Repeating a confirm is harmless. */
  async confirm(source: string, sourceRef: string): Promise<ProfessionalCalendarEntry> {
    const found = await this.byRef(source, sourceRef);
    if (!found) throw notFound('COMMITMENT_NOT_FOUND', 'No commitment with this reference');
    return this.locked(found.practitionerId, async (tx) => {
      const e = await tx.professionalCalendarEntry.findUniqueOrThrow({ where: { id: found.id } });
      if (e.state === 'CONFIRMED') return e;
      if (e.state === 'CANCELLED') throw conflict('COMMITMENT_CANCELLED', 'The commitment was cancelled');
      if (e.state === 'EXPIRED' && (await this.clashes(tx, e.practitionerId, e.blockedFrom, e.blockedTo, e.facilityId, e.id)).length) {
        throw conflict('HOLD_EXPIRED', 'The hold expired and the time is no longer free');
      }
      return tx.professionalCalendarEntry.update({ where: { id: e.id }, data: { state: 'CONFIRMED', holdExpiresAt: null } });
    });
  }

  /** Idempotent; an unknown reference is not an error, so a retry after a lost answer is safe. */
  async cancel(source: string, sourceRef: string): Promise<{ cancelled: boolean }> {
    const found = await this.byRef(source, sourceRef);
    if (!found) return { cancelled: false };
    await this.locked(found.practitionerId, (tx) => tx.professionalCalendarEntry.update({ where: { id: found.id }, data: { state: 'CANCELLED', holdExpiresAt: null } }));
    return { cancelled: true };
  }

  /**
   * Record something that has already happened elsewhere (a booking made while the calendar was unreachable, an external busy block).
   * It is never refused: if it collides it is kept unenforced and shows up as a conflict.
   * The same reference with another practitioner moves the commitment to them, which frees the first one.
   */
  async record(r: BookingRequest): Promise<{ entry: ProfessionalCalendarEntry; conflict: boolean }> {
    const w = this.windows(r);
    return this.locked(r.practitionerId, async (tx) => {
      const prior = await tx.professionalCalendarEntry.findFirst({ where: { source: { in: [r.source] }, sourceRef: r.sourceRef } });
      const clash = (await this.clashes(tx, r.practitionerId, w.blockedFrom, w.blockedTo, r.facilityId ?? null, prior?.id)).length > 0;
      const data = { practitionerId: r.practitionerId, category: r.category, orgRef: r.orgRef ?? null, facilityId: r.facilityId ?? null, startsAt: r.startsAt, endsAt: r.endsAt, ...w, enforced: !clash, state: 'CONFIRMED', holdExpiresAt: null, privateTitle: r.title ?? null };
      const entry = prior
        ? await tx.professionalCalendarEntry.update({ where: { id: prior.id }, data })
        : await tx.professionalCalendarEntry.create({ data: { ...data, source: r.source, sourceRef: r.sourceRef, createdBy: r.actor } });
      return { entry, conflict: clash };
    });
  }

  private activeWhere(from: Date, to: Date) {
    return { blockedFrom: { lt: to }, blockedTo: { gt: from }, OR: [{ state: 'CONFIRMED' }, { state: 'HELD', holdExpiresAt: { gt: new Date() } }] };
  }

  entries(practitionerId: string, from: Date, to: Date) {
    return this.prisma.professionalCalendarEntry.findMany({ where: { practitionerId, ...this.activeWhere(from, to) }, orderBy: { startsAt: 'asc' } });
  }

  facilityEntries(facilityId: string, from: Date, to: Date) {
    return this.prisma.professionalCalendarEntry.findMany({ where: { facilityId, ...this.activeWhere(from, to) }, orderBy: { startsAt: 'asc' } });
  }

  /** Free/busy only: windows and a status. Safe to show to another organisation. */
  async availability(practitionerId: string, from: Date, to: Date, facilityId?: string): Promise<Segment[]> {
    if (!(to > from) || to.getTime() - from.getTime() > 62 * 86_400_000) throw badRequest('INVALID_WINDOW', 'Ask for at most 62 days');
    const [entries, hours, uncertain] = await Promise.all([this.entries(practitionerId, from, to), this.hours(this.prisma, practitionerId, facilityId), this.isUncertain(this.prisma, practitionerId)]);
    return freeBusy({ from, to }, entries.map((e) => ({ from: e.blockedFrom, to: e.blockedTo, held: e.state === 'HELD' })), hours, uncertain);
  }

  /** Overlapping pairs among active entries, from now on: the work list for a person. */
  async conflicts(practitionerId: string) {
    const rows = await this.entries(practitionerId, new Date(), new Date(Date.now() + 366 * 86_400_000));
    const out: Array<{ a: ProfessionalCalendarEntry; b: ProfessionalCalendarEntry }> = [];
    for (const a of rows.filter((x) => !x.enforced)) {
      for (const b of rows) if (b.id !== a.id && a.blockedFrom < b.blockedTo && a.blockedTo > b.blockedFrom && (b.enforced || a.id < b.id)) out.push({ a, b });
    }
    return out;
  }

  async setWorkingHours(practitionerId: string, rows: Array<{ facilityId?: string; weekday: number; startMinute: number; endMinute: number; timezone: string }>) {
    for (const r of rows) this.checkHours(r);
    await this.prisma.$transaction([
      this.prisma.professionalWorkingHours.deleteMany({ where: { practitionerId } }),
      this.prisma.professionalWorkingHours.createMany({ data: rows.map((r) => ({ ...r, practitionerId })) }),
    ]);
    return this.prisma.professionalWorkingHours.findMany({ where: { practitionerId }, orderBy: [{ weekday: 'asc' }, { startMinute: 'asc' }] });
  }

  workingHours(practitionerId: string) {
    return this.prisma.professionalWorkingHours.findMany({ where: { practitionerId }, orderBy: [{ weekday: 'asc' }, { startMinute: 'asc' }] });
  }
}
