import { Module } from '@nestjs/common';
import { ProvidersModule } from '@kiorly/platform/providers/providers-public';
import { ProviderApplicationsModule, isProductionLikeEnv } from '../provider-applications/provider-applications-public';
import { STORAGE } from '@kiorly/platform/common/storage';
import { platform } from '@kiorly/platform';
import { ApplicantMeController } from './applicant-me.controller';
import { ApplicantMeService } from './applicant-me.service';
import { ApplicantRetentionService } from './applicant-retention';
import { ApplicantRateLimitGuard } from './applicant-rate-limit.guard';
import { ApplicantPortalController } from './applicant-portal.controller';
import { ApplicantPortalService } from './applicant-portal.service';
import { FixtureConsultantModel } from './consultant';
import { CONSULTANT_MODEL, ConsultantService } from './consultant.service';

/** No vendor model is bound (OB-35 gate). Outside prod and pilot the deterministic fixture model lets kx-test and tests run the tool loop; in prod and pilot nothing is bound, so even an ON flag answers the checklist. */
const consultantModel = () => (isProductionLikeEnv() ? null : new FixtureConsultantModel());

/** OB-14 self-service applicant portal on the OB-09 provider applications (kiorly.provider_applicant_portal). */
@Module({ imports: [ProvidersModule, ProviderApplicationsModule], controllers: [ApplicantPortalController, ApplicantMeController], providers: [ApplicantRetentionService, ApplicantRateLimitGuard, ApplicantMeService, ApplicantPortalService, ConsultantService, { provide: CONSULTANT_MODEL, useFactory: consultantModel }, { provide: STORAGE, useFactory: () => platform.storageAdapter() }], exports: [ApplicantPortalService] })
export class ApplicantPortalModule {}
