import { Injectable } from '@nestjs/common';
import { Prisma } from '@kiorly/prisma-client';
import { badRequest } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { computeSignals, PERIOD_DAYS, type SignalSet } from './provider-signals.core';

/** Reads what the marketplace observed about booking operations and applies the publication rules. Batch-friendly: a results page asks once for all its cards. */
@Injectable()
export class ProviderSignalsService {
  constructor(private readonly prisma: PrismaService) {}

  private async disputedSet(ids: string[]): Promise<Set<string>> {
    const rows = await this.prisma.auditLog.findMany({ where: { resource: 'ProviderSignals', resourceId: { in: ids }, action: { in: ['signals.dispute.open', 'signals.dispute.resolve'] } }, orderBy: { createdAt: 'asc' }, select: { resourceId: true, action: true } });
    const open = new Set<string>();
    for (const r of rows) { if (r.action === 'signals.dispute.open') open.add(r.resourceId!); else open.delete(r.resourceId!); }
    return open;
  }

  async forProviders(ids: string[], now = new Date()): Promise<Map<string, SignalSet>> {
    const out = new Map<string, SignalSet>();
    const uniq = [...new Set(ids)].slice(0, 60);
    if (!uniq.length) return out;
    const since = new Date(now.getTime() - PERIOD_DAYS * 86_400_000);
    const [conf, agg, disputed] = await Promise.all([
      this.prisma.$queryRaw<{ pid: string; secs: number; cancelled: boolean }[]>(Prisma.sql`
        SELECT b."providerId" AS pid, EXTRACT(EPOCH FROM (min(e."createdAt") - b."createdAt"))::float8 AS secs, (b."status" = 'CANCELLED' AND b."cancelledBy" = 'CLINIC') AS cancelled
        FROM "BookingIntent" b JOIN "BookingEvent" e ON e."bookingId" = b."id" AND e."toStatus" = 'CONFIRMED'
        WHERE b."providerId" = ANY(${uniq}) AND b."createdAt" >= ${since} GROUP BY b."id", b."providerId", b."createdAt", b."status", b."cancelledBy"`),
      this.prisma.$queryRaw<{ pid: string; attempts: bigint; failures: bigint }[]>(Prisma.sql`
        SELECT "providerId" AS pid,
          count(*) FILTER (WHERE "status" NOT IN ('INTENT','HELD','EXPIRED') OR "failureCode" = 'SLOT_TAKEN') AS attempts,
          count(*) FILTER (WHERE "failureCode" = 'SLOT_TAKEN') AS failures
        FROM "BookingIntent" WHERE "providerId" = ANY(${uniq}) AND "createdAt" >= ${since} GROUP BY "providerId"`),
      this.disputedSet(uniq),
    ]);
    for (const id of uniq) {
      const mine = conf.filter((c) => c.pid === id);
      const a = agg.find((x) => x.pid === id);
      out.set(id, computeSignals({ confirmedSeconds: mine.map((m) => Math.max(0, m.secs)), facilityCancelled: mine.filter((m) => m.cancelled).length, attempts: Number(a?.attempts ?? 0), slotFailures: Number(a?.failures ?? 0) }, { now, disputed: disputed.has(id) }));
    }
    return out;
  }

  /** Operations records a dispute raised by the facility (it contacts support); figures are hidden until a person resolves it. Audited with the reason. */
  async dispute(actor: string, providerId: string, open: boolean, reason: string) {
    const why = (reason ?? '').trim();
    if (why.length < 5) throw badRequest('REASON_REQUIRED', 'A reason is required');
    await this.prisma.auditLog.create({ data: { actor, action: open ? 'signals.dispute.open' : 'signals.dispute.resolve', resource: 'ProviderSignals', resourceId: providerId, metadata: { reason: why.slice(0, 500) } } });
    return { providerId, disputeOpen: open };
  }
}
