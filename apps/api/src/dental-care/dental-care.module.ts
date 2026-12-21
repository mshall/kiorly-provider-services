import { Global, Module } from '@nestjs/common';
import { DentalCareController } from './dental-care.controller';
import { HttpDentalCareAdapter } from './dental-care-http.adapter';
import { MockDentalCareAdapter } from './dental-care-mock.adapter';
import { DENTAL_CARE_PORT } from './dental-care.port';
import { DentalCareService } from './dental-care.service';

/** DENTAL_CARE_MODE=mock (default) or real. Real needs DENTAL_API_BASE_URL and DENTAL_SERVICE_TOKEN and has not been verified against a live clinic. */
@Global()
@Module({ controllers: [DentalCareController], providers: [DentalCareService, MockDentalCareAdapter, { provide: HttpDentalCareAdapter, useFactory: () => new HttpDentalCareAdapter() }, { provide: DENTAL_CARE_PORT, useFactory: (m: MockDentalCareAdapter, h: HttpDentalCareAdapter) => (process.env.DENTAL_CARE_MODE === 'real' ? h : m), inject: [MockDentalCareAdapter, HttpDentalCareAdapter] }], exports: [DentalCareService] })
export class DentalCareModule {}
