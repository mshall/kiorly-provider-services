import { Module } from '@nestjs/common';
import { ProviderApplicationsModule } from '../provider-applications/provider-applications-public';
import { ProviderOpsController } from './provider-ops.controller';
import { ProviderOpsHooks } from './provider-ops.hooks';
import { ProviderOpsService } from './provider-ops.service';
import { ProviderOpsZoneReads } from './provider-ops-zone-reads';

@Module({ imports: [ProviderApplicationsModule], controllers: [ProviderOpsController], providers: [ProviderOpsZoneReads, ProviderOpsService, ProviderOpsHooks], exports: [ProviderOpsService, ProviderOpsHooks] })
export class ProviderOpsModule {}
