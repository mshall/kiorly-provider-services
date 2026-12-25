import { Injectable, Inject } from '@nestjs/common';
import { MARKETPLACE_OWNED_READS, type MarketplaceOwnedReads } from '@kiorly/platform/common/ports/owner-reads.port';
import { badRequest } from '@kiorly/platform/common/errors';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { VerticalBookingStore } from '../verticals/vertical-booking-store';
import { funnelReport, liveGauges, prometheus, SEGMENTS, type AppInput, type ConnectionInput, type RecordLike, type Segment } from './onboarding-kpis-core';

export const KPI_FLAG = 'kiorly.onboarding_kpis';
const DAY = 86_400_000;
/** PROPOSED_DEFAULT (NEEDS_HUMAN): a silence of 14 days on the provider's side counts as abandonment; segments below 5 applications are suppressed. */
export const abandonDays = () => Number(process.env.ONBOARDING_ABANDON_DAYS ?? 14) || 14;
export const minCell = () => Math.max(1, Number(process.env.ONBOARDING_KPI_MIN_CELL ?? 5) || 5);
const ACTIVE_BOOKING = ['CONFIRMED', 'CHECKED_IN', 'COMPLETED'];

/**
 * OB-19 onboarding funnel KPIs. Reads provider applications (OB-09), the partner connection each is linked to and the organisation's first booking; aggregates
 * with the pure core. Organisations only, never people; small cells suppressed; no organisation reference leaves this service.
 */
@Injectable()
export class OnboardingKpisService {
  constructor(private readonly prisma: PrismaService, private readonly flags: FlagsService, @Inject(MARKETPLACE_OWNED_READS) private readonly marketOwned: MarketplaceOwnedReads, private readonly vertical: VerticalBookingStore) {}

  async inputs() {
    const rows = await this.prisma.providerApplication.findMany({ select: { record: true, partnerConnectionId: true, createdBy: true } });
    const apps: AppInput[] = rows.map((r) => ({ record: r.record as unknown as RecordLike, partnerConnectionId: r.partnerConnectionId, createdBy: r.createdBy }));
    const connIds = [...new Set(apps.map((a) => a.partnerConnectionId).filter((x): x is string => !!x))];
    const conns = connIds.length ? await this.prisma.partnerConnection.findMany({ where: { id: { in: connIds } }, select: { id: true, status: true, liveAt: true } }) : [];
    const orgs = [...new Set(apps.map((a) => a.record.orgRef))];
    const firstBookingAt = new Map<string, Date>();
    if (orgs.length) {
      const bi = await this.prisma.bookingIntent.groupBy({ by: ['tenantId'], where: { tenantId: { in: orgs }, status: { in: ACTIVE_BOOKING } }, _min: { createdAt: true } });
      for (const b of bi) if (b.tenantId && b._min.createdAt) firstBookingAt.set(b.tenantId, b._min.createdAt);
      // D09 wave 6 P4 (W528): the own table when the owned-store kill switch is ON (default), the Marketplace read view of the previous release when OFF
      const vbArgs = { by: ['orgRef' as const], where: { orgRef: { in: orgs }, status: 'CONFIRMED' }, _min: { createdAt: true as const } };
      const vb = (await this.vertical.owned()) ? await this.prisma.verticalBooking.groupBy(vbArgs) : await this.marketOwned.verticalBooking.groupBy(vbArgs);
      for (const b of vb) { const at = b._min.createdAt; const prev = firstBookingAt.get(b.orgRef); if (at && (!prev || at < prev)) firstBookingAt.set(b.orgRef, at); }
    }
    return { apps, connections: new Map<string, ConnectionInput>(conns.map((c) => [c.id, c])), firstBookingAt };
  }

  async report(q: { from?: string; to?: string } & Partial<Record<Segment, string>>) {
    await this.flags.assertEnabled(KPI_FLAG, { market: 'EG' });
    const now = new Date();
    const to = q.to ? new Date(q.to) : now; const from = q.from ? new Date(q.from) : new Date(now.getTime() - 90 * DAY);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) throw badRequest('INVALID_WINDOW', 'from must be before to (ISO dates)');
    if (to.getTime() - from.getTime() > 731 * DAY) throw badRequest('INVALID_WINDOW', 'The window is at most two years');
    const filter: Partial<Record<Segment, string>> = {};
    for (const s of SEGMENTS) { const v = q[s]; if (typeof v === 'string' && v.trim()) { if (v.length > 40) throw badRequest('INVALID_FILTER', `${s} is too long`); filter[s] = v.trim(); } }
    const i = await this.inputs();
    return funnelReport(i.apps, { now, from, to, abandonDays: abandonDays(), minCell: minCell(), connections: i.connections, firstBookingAt: i.firstBookingAt }, filter);
  }

  async live() {
    await this.flags.assertEnabled(KPI_FLAG, { market: 'EG' });
    return liveGauges((await this.inputs()).apps, new Date(), abandonDays());
  }

  /** Prometheus text for the token-scoped scrape (no flag check: the alarms must keep working when the dashboard is switched off). */
  async prometheus() { return prometheus(liveGauges((await this.inputs()).apps, new Date(), abandonDays())); }
}
