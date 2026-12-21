import { Module } from '@nestjs/common';
import { ProviderApplicationsController } from './provider-applications.controller';
import { ProviderApplicationsService } from './provider-applications.service';
import { ProviderKycKybService } from './provider-kyc-kyb.service';
import { ProvidersModule } from '@kiorly/platform/providers/providers-public';
import { PassportModule } from '@kiorly/platform/passport/passport-public';
import { ProviderApplicationsPartnerController } from './provider-applications-partner.controller';
import { ProviderApplicationsZoneReads } from './provider-applications-zone-reads';

@Module({ imports: [ProvidersModule, PassportModule], controllers: [ProviderApplicationsController, ProviderApplicationsPartnerController], providers: [ProviderApplicationsZoneReads, ProviderApplicationsService, ProviderKycKybService], exports: [ProviderApplicationsService] })
export class ProviderApplicationsModule {}
