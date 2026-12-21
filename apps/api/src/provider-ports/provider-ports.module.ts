import { Module } from '@nestjs/common';
import { BookingModule } from '../booking/booking-public';
import { CatalogModule } from '../catalog/catalog-public';
import { ServicePortsModule } from '@kiorly/platform/service-ports/service-ports-public';
import { ProviderPortHandlers } from './provider-port-handlers';

/** Not in AppModule: added by the provider service entry point only. */
@Module({ imports: [ServicePortsModule, CatalogModule, BookingModule], providers: [ProviderPortHandlers] })
export class ProviderPortsModule {}
