import { SVC, type ServiceHandles } from '@kiorly/platform/common/ports/service-handles';
import { Injectable, OnModuleInit, Inject } from '@nestjs/common';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { type SurgicalHoldFact, type SurgicalSchedulePort } from '@kiorly/platform/common/ports/surgical-schedule.port';
import { PROFESSIONAL_CALENDAR_FLAG } from './booking-calendar.service';
import { ProfessionalCalendarService } from './calendar.service';

const SOURCE = 'SURGICAL';

/** Puts surgical reservations on the surgeon's calendar. A clash, or a silent connected calendar, refuses the reservation. */
@Injectable()
export class SurgicalCalendarService implements OnModuleInit, SurgicalSchedulePort {
  constructor(@Inject(SVC.surgicalCare) private readonly surgical: ServiceHandles['surgicalCare'], private readonly calendar: ProfessionalCalendarService, private readonly flags: FlagsService, private readonly prisma: PrismaService) {}

  onModuleInit() { this.surgical.registerSchedule(this); }

  private entriesOf(caseId: string) {
    return this.prisma.professionalCalendarEntry.findMany({ where: { source: SOURCE, sourceRef: { startsWith: `${caseId}:` }, state: { in: ['HELD', 'CONFIRMED'] } } });
  }

  async reserve(h: SurgicalHoldFact): Promise<void> {
    if (!h.clinicianRef || !(await this.flags.isEnabled(PROFESSIONAL_CALENDAR_FLAG, { market: h.market }))) return;
    const p = await this.prisma.registryPractitioner.findFirst({ where: { OR: [{ accountSub: h.clinicianRef }, { id: h.clinicianRef }] }, select: { id: true } });
    if (!p) return;
    const sourceRef = `${h.caseId}:${h.holdId}:${p.id}`;
    // A previous surgeon or an older hold of this case lets go first, so it cannot block its own replacement.
    for (const e of await this.entriesOf(h.caseId)) if (e.sourceRef !== sourceRef) await this.calendar.cancel(SOURCE, e.sourceRef);
    await this.calendar.hold({ practitionerId: p.id, source: SOURCE, sourceRef, category: 'SURGERY', orgRef: h.facilityRef, facilityId: h.facilityRef, resourceKey: h.resourceKey, startsAt: h.startsAt, endsAt: h.endsAt, holdExpiresAt: h.expiresAt, actor: 'surgical-care' });
    if (h.confirmed) await this.calendar.confirm(SOURCE, sourceRef);
  }

  async extend(caseId: string, holdId: string, until: Date): Promise<void> {
    await this.prisma.professionalCalendarEntry.updateMany({ where: { source: SOURCE, sourceRef: { startsWith: `${caseId}:${holdId}:` }, state: 'HELD' }, data: { holdExpiresAt: until } });
  }

  async release(caseId: string): Promise<void> {
    for (const e of await this.entriesOf(caseId)) await this.calendar.cancel(SOURCE, e.sourceRef);
  }
}
