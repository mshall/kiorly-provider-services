import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { Global, Module } from '@nestjs/common';
import { RelationshipsModule } from '@kiorly/platform/relationships/relationships-public';
import { ProfessionalAccessService } from './access.service';
import { ExternalCalendarService } from './external-calendar.service';
import { ProfessionalInboxService } from './inbox.service';
import { ProfessionalOrganizationService } from './organization.service';
import { ReviewGuardService } from './review-guard.service';
import { SurgicalCalendarService } from './surgical-calendar.service';
import { BookingCalendarService } from './booking-calendar.service';
import { ProfessionalCalendarService } from './calendar.service';
import { ProfessionalFinanceService } from './finance.service';
import { ProfessionalOpsController, ProfessionalOrganizationController, ProfessionalProductController, ProfessionalPublicController, ProfessionalSelfController } from './professional.controller';
import { ProfessionalProfileService } from './profile.service';
import { ProfessionalWorkspaceService } from './workspace.service';

/** BookingModule, ControlPlaneModule and FeedbackModule are global. */
@Global()
@Module({
  imports: [RelationshipsModule],
  controllers: [ProfessionalSelfController, ProfessionalOrganizationController, ProfessionalProductController, ProfessionalPublicController, ProfessionalOpsController],
  providers: [{ provide: SVC.professionalCalendar, useExisting: ProfessionalCalendarService }, { provide: SVC.surgicalSchedule, useExisting: SurgicalCalendarService }, { provide: SVC.reviewGuard, useExisting: ReviewGuardService }, ProfessionalAccessService, ProfessionalCalendarService, ProfessionalFinanceService, ProfessionalProfileService, ProfessionalWorkspaceService, BookingCalendarService, SurgicalCalendarService, ReviewGuardService, ExternalCalendarService, ProfessionalOrganizationService, ProfessionalInboxService],
  exports: [SVC.professionalCalendar, ProfessionalCalendarService, ProfessionalFinanceService, ProfessionalWorkspaceService],
})
export class ProfessionalModule {}

declare module '@kiorly/platform/common/ports/service-handles' {
  interface ServiceHandles {
    professionalCalendar: ProfessionalCalendarService;
  }
}
