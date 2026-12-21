import { Global, Module } from '@nestjs/common';
import { ProviderSignalsAdminController } from './provider-signals.controller';
import { ProviderSignalsService } from './provider-signals.service';

@Global()
@Module({ controllers: [ProviderSignalsAdminController], providers: [ProviderSignalsService], exports: [ProviderSignalsService] })
export class ProviderSignalsModule {}
