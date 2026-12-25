import { Module } from '@nestjs/common';
import { ProviderAvailabilityController } from './provider-availability.controller';
import { ProviderAvailabilityService } from './provider-availability.service';

@Module({ controllers: [ProviderAvailabilityController], providers: [ProviderAvailabilityService], exports: [ProviderAvailabilityService] })
export class ProviderAvailabilityModule {}
