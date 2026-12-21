import { Module } from '@nestjs/common';
import { CommsModule } from '@kiorly/platform/comms/comms-public';
import { ProviderSuccessOpsController, ProviderSuccessVerticalController } from './provider-success.controller';
import { ProviderSuccessService } from './provider-success.service';
import { ProviderSuccessZoneReads } from './provider-success-zone-reads';

/** OB-36 provider success after activation (mandate section 28). */
@Module({ imports: [CommsModule], controllers: [ProviderSuccessOpsController, ProviderSuccessVerticalController], providers: [ProviderSuccessZoneReads, ProviderSuccessService], exports: [ProviderSuccessService] })
export class ProviderSuccessModule {}
