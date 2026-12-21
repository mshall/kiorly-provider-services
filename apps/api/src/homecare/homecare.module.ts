import { OPS_SAFETY_CONSOLE } from '@kiorly/platform/common/ports/ops-zone.port';
import { Global, Module } from '@nestjs/common';
import { CarePlanService } from './care-plan.service';
import { FamilyShareService } from './family-share.service';
import { HomeCareController, SafetyConsoleController } from './homecare.controller';
import { SafetyService } from './safety.service';
import { HomeCareWebhookRoutes } from './homecare-webhook.routes';

@Global()
@Module({ controllers: [HomeCareController, SafetyConsoleController], providers: [{ provide: OPS_SAFETY_CONSOLE, useExisting: SafetyService }, FamilyShareService, SafetyService, CarePlanService, HomeCareWebhookRoutes], exports: [OPS_SAFETY_CONSOLE, FamilyShareService, SafetyService, CarePlanService] })
export class HomeCareModule {}
