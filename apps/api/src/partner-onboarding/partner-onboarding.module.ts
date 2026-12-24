import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { Global, Module } from '@nestjs/common';
import { PartnerConnectionPublicController, PartnerEnrolmentController, PartnerOnboardingController, VerificationUpdateController } from './partner-onboarding.controller';
import { VerificationUpdateService } from './verification-update.consumer';
import { PartnerEnrolmentService } from './partner-enrolment.service';
import { PartnerOnboardingService } from './partner-onboarding.service';
import { ProvidersModule } from '@kiorly/platform/providers/providers-public';
import { ProviderApplicationsModule } from '../provider-applications/provider-applications-public';
import { PartnerOnboardingWebhookRoutes } from './partner-onboarding-webhook.routes';
import { PartnerOnboardingZoneReads } from './partner-onboarding-zone-reads';
import { DocumentIntelModule } from '../document-intel/document-intel-public';

@Global()
@Module({ imports: [ProvidersModule, ProviderApplicationsModule, DocumentIntelModule], controllers: [PartnerConnectionPublicController, PartnerEnrolmentController, PartnerOnboardingController, VerificationUpdateController], providers: [PartnerOnboardingZoneReads, { provide: SVC.partnerEnrolment, useExisting: PartnerEnrolmentService }, { provide: SVC.partnerOnboarding, useExisting: PartnerOnboardingService }, PartnerOnboardingService, PartnerEnrolmentService, VerificationUpdateService, PartnerOnboardingWebhookRoutes], exports: [SVC.partnerEnrolment, SVC.partnerOnboarding, PartnerOnboardingService, PartnerEnrolmentService, VerificationUpdateService] })
export class PartnerOnboardingModule {}

declare module '@kiorly/platform/common/ports/service-handles' {
  interface ServiceHandles {
    partnerEnrolment: PartnerEnrolmentService;
    partnerOnboarding: PartnerOnboardingService;
  }
}
