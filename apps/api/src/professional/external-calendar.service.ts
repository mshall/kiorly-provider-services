import { Injectable } from '@nestjs/common';
import { badRequest, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import type { Prisma } from '@kiorly/prisma-client';
import { ProfessionalCalendarService } from './calendar.service';

export interface ExternalBusy { id: string; startsAt: string; endsAt: string }
export interface ExternalCalendarAdapter { busy(fixture: unknown): Promise<ExternalBusy[]> }

/** No network and no credentials: answers with what was configured. Real providers are not built. */
export class MockCalendarAdapter implements ExternalCalendarAdapter {
  async busy(fixture: unknown): Promise<ExternalBusy[]> {
    const f = fixture as { busy?: ExternalBusy[]; fail?: boolean };
    if (f.fail) throw new Error('external calendar unreachable');
    return f.busy ?? [];
  }
}
export const EXTERNAL_PROVIDERS: Record<string, ExternalCalendarAdapter> = { MOCK: new MockCalendarAdapter() };

const SOURCE = 'EXTERNAL';
const LINK = 'EXTERNAL_CALENDAR';

/** Imports busy time only (never titles). A connection that stops answering makes availability UNKNOWN, through the same link rule as products. */
@Injectable()
export class ExternalCalendarService {
  constructor(private readonly prisma: PrismaService, private readonly calendar: ProfessionalCalendarService) {}

  private present = (c: { id: string; provider: string; label: string; status: string; lastSyncAt: Date | null }) => ({ id: c.id, provider: c.provider, label: c.label, status: c.status, lastSyncAt: c.lastSyncAt });

  async list(practitionerId: string) {
    return (await this.prisma.professionalExternalCalendar.findMany({ where: { practitionerId }, orderBy: { createdAt: 'asc' } })).map(this.present);
  }

  async connect(practitionerId: string, input: { label: string; busy?: ExternalBusy[]; fail?: boolean }, actor: string) {
    const c = await this.prisma.professionalExternalCalendar.create({ data: { practitionerId, provider: 'MOCK', label: input.label, fixture: { busy: input.busy ?? [], fail: !!input.fail } as unknown as Prisma.InputJsonValue } });
    await this.prisma.professionalLink.create({ data: { practitionerId, product: LINK, externalRef: c.id, requiresSync: true, createdBy: actor } });
    return this.sync(practitionerId, c.id);
  }

  private async own(practitionerId: string, id: string) {
    const c = await this.prisma.professionalExternalCalendar.findFirst({ where: { id, practitionerId } });
    if (!c) throw notFound('EXTERNAL_CALENDAR_NOT_FOUND', 'No such calendar connection');
    return c;
  }

  private entriesOf(id: string) {
    return this.prisma.professionalCalendarEntry.findMany({ where: { source: SOURCE, sourceRef: { startsWith: `${id}:` }, state: 'CONFIRMED' } });
  }

  async sync(practitionerId: string, id: string) {
    const c = await this.own(practitionerId, id);
    const adapter = EXTERNAL_PROVIDERS[c.provider];
    if (!adapter) throw badRequest('PROVIDER_NOT_SUPPORTED', 'This calendar provider is not available');
    let busy: ExternalBusy[];
    try {
      busy = await adapter.busy(c.fixture);
    } catch {
      return this.present(await this.prisma.professionalExternalCalendar.update({ where: { id }, data: { status: 'ERROR' } }));
    }
    const seen = new Set<string>();
    for (const b of busy) {
      const sourceRef = `${id}:${b.id}`;
      seen.add(sourceRef);
      await this.calendar.record({ practitionerId, source: SOURCE, sourceRef, category: 'EXTERNAL', startsAt: new Date(b.startsAt), endsAt: new Date(b.endsAt), actor: 'external-calendar' });
    }
    for (const e of await this.entriesOf(id)) if (!seen.has(e.sourceRef)) await this.calendar.cancel(SOURCE, e.sourceRef);
    const now = new Date();
    await this.prisma.professionalLink.updateMany({ where: { product: LINK, externalRef: id }, data: { lastSyncAt: now } });
    return this.present(await this.prisma.professionalExternalCalendar.update({ where: { id }, data: { status: 'CONNECTED', lastSyncAt: now } }));
  }

  async disconnect(practitionerId: string, id: string) {
    await this.own(practitionerId, id);
    for (const e of await this.entriesOf(id)) await this.calendar.cancel(SOURCE, e.sourceRef);
    await this.prisma.professionalLink.deleteMany({ where: { product: LINK, externalRef: id } });
    await this.prisma.professionalExternalCalendar.delete({ where: { id } });
    return { disconnected: true };
  }
}
