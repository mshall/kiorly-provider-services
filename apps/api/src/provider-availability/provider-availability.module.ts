import { Global, Module } from '@nestjs/common';
import { ProviderAvailabilityController } from './provider-availability.controller';
import { ProviderAvailabilityService } from './provider-availability.service';
import { ProviderMarketGate } from './provider-market.gate';

/**
 * D-AR AH-C3 slice 2: provider-owned market availability. Global so the converted call sites (booking, catalog,
 * waitlist, partner onboarding) inject the provider-side gate without importing the policy controller plumbing.
 */
@Global()
@Module({ controllers: [ProviderAvailabilityController], providers: [ProviderAvailabilityService, ProviderMarketGate], exports: [ProviderAvailabilityService, ProviderMarketGate] })
export class ProviderAvailabilityModule {}
