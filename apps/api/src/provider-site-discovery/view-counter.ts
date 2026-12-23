import type { PrismaService } from '@kiorly/platform/prisma/prisma.service';

/**
 * Aggregate counter of pages rendered at origin: one row per site, day and channel, so growth is bounded. It stores no visitor, path, referrer or identifier.
 * Edge cache hits never reach the service, so the number is a LOWER BOUND. Kept in ProviderSiteEvent (provider-owned); the publishing history excludes `measure.` rows.
 */
export const MEASURE_PREFIX = 'measure.';
export const VIEW_EVENT = `${MEASURE_PREFIX}view`;
export type ViewChannel = 'DIRECT_SUBDOMAIN' | 'DIRECT_CUSTOM_DOMAIN';
export interface ViewRow { day: string; channel: string; count: number }
export interface ViewCounter {
  add(siteId: string, day: string, channel: ViewChannel): Promise<void>;
  read(siteId: string, fromDay: string, toDay: string): Promise<ViewRow[]>;
}

export class PrismaViewCounter implements ViewCounter {
  constructor(private readonly db: PrismaService) {}
  async add(siteId: string, day: string, channel: ViewChannel): Promise<void> {
    const id = `mv|${siteId}|${day}|${channel}`;
    const detail = JSON.stringify({ day, channel, count: 1 });
    // one atomic statement: concurrent renders cannot lose a count or create a second row
    await this.db.$executeRaw`INSERT INTO "ProviderSiteEvent" ("id", "siteId", "event", "actor", "detail", "createdAt")
      VALUES (${id}, ${siteId}, ${VIEW_EVENT}, 'system', ${detail}::jsonb, ${new Date(`${day}T00:00:00.000Z`)})
      ON CONFLICT ("id") DO UPDATE SET "detail" = jsonb_set("ProviderSiteEvent"."detail", '{count}', to_jsonb(("ProviderSiteEvent"."detail"->>'count')::int + 1))`;
  }
  async read(siteId: string, fromDay: string, toDay: string): Promise<ViewRow[]> {
    const rows = await this.db.providerSiteEvent.findMany({ where: { siteId, event: VIEW_EVENT, createdAt: { gte: new Date(`${fromDay}T00:00:00.000Z`), lt: new Date(`${toDay}T00:00:00.000Z`) } } });
    return rows.map((r) => r.detail as unknown as ViewRow);
  }
}

export class MemoryViewCounter implements ViewCounter {
  private readonly rows = new Map<string, ViewRow & { siteId: string }>();
  async add(siteId: string, day: string, channel: ViewChannel) {
    const k = `${siteId}|${day}|${channel}`;
    const r = this.rows.get(k) ?? { siteId, day, channel, count: 0 };
    this.rows.set(k, { ...r, count: r.count + 1 });
  }
  async read(siteId: string, fromDay: string, toDay: string) { return [...this.rows.values()].filter((r) => r.siteId === siteId && r.day >= fromDay && r.day < toDay).map(({ day, channel, count }) => ({ day, channel, count })); }
}
