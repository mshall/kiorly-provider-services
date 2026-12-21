import { Module } from '@nestjs/common';
import { OnboardingKpisController, OnboardingMetricsScrapeController } from './onboarding-kpis.controller';
import { OnboardingKpisService } from './onboarding-kpis.service';

/** OB-19 onboarding funnel KPIs (mandate section 34). */
@Module({ controllers: [OnboardingKpisController, OnboardingMetricsScrapeController], providers: [OnboardingKpisService], exports: [OnboardingKpisService] })
export class OnboardingKpisModule {}
