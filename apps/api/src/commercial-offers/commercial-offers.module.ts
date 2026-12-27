import { Module } from '@nestjs/common';
import { CommercialOffersAdminController, CommercialOffersProviderController } from './commercial-offers.controller';
import { CommercialOffersService } from './commercial-offers.service';

@Module({ controllers: [CommercialOffersAdminController, CommercialOffersProviderController], providers: [CommercialOffersService], exports: [CommercialOffersService] })
export class CommercialOffersModule {}
