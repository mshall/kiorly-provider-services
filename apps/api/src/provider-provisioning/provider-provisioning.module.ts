import { Module } from '@nestjs/common';
import { OnboardingImportModule } from '../onboarding-import/onboarding-import-public';
import { ProviderApplicationsModule } from '../provider-applications/provider-applications-public';
import { ProviderOpsModule } from '../provider-ops/provider-ops-public';
import { EnterpriseOnboardingService } from './enterprise.service';
import { MockProvisioningPort, PROVISIONING_PORT } from './ports';
import { EnterpriseOnboardingController, ProviderProvisioningController } from './provider-provisioning.controller';
import { ProvisioningService } from './provisioning.service';

/** PROVISIONING_PORT is the mock in every environment until the products expose signed provisioning endpoints (providers stay mock). */
@Module({
  imports: [ProviderApplicationsModule, ProviderOpsModule, OnboardingImportModule],
  controllers: [ProviderProvisioningController, EnterpriseOnboardingController],
  providers: [ProvisioningService, EnterpriseOnboardingService, { provide: PROVISIONING_PORT, useValue: new MockProvisioningPort() }],
  exports: [ProvisioningService, EnterpriseOnboardingService, PROVISIONING_PORT],
})
export class ProviderProvisioningModule {}
