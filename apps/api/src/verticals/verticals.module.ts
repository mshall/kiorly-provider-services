import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { VISIT_OUTCOME_REGISTRAR } from '@kiorly/platform/common/ports/visit-outcome.port';
import { Global, Module } from '@nestjs/common';
import { HttpVerticalAdapter } from './verticals-http.adapter';
import { MockVerticalAdapter } from './verticals-mock.adapter';
import { VERTICAL_PORT } from './verticals.port';
import { VerticalsController } from './verticals.controller';
import { VerticalsService } from './verticals.service';
import { VerticalEventsService } from './vertical-events.service';
import { VerticalGrantsController } from './vertical-grants.controller';
import { SurveyController } from './survey.controller';
import { SurveyService } from './survey.service';
import { VerticalsWebhookRoutes } from './verticals-webhook.routes';
import { VerticalsZoneReads } from './verticals-zone-reads';
import { VerticalBookingStore } from './vertical-booking-store';

/** VERTICALS_MODE=mock (default) or real. Real needs registered Dental and Radiology partners and the Kiorly Clinic client key, and has not been verified against a live product. */
@Global()
@Module({
  controllers: [VerticalsController, VerticalGrantsController, SurveyController],
  providers: [VerticalBookingStore, VerticalsZoneReads, { provide: SVC.surveys, useExisting: SurveyService }, VerticalsService, VerticalEventsService, { provide: VISIT_OUTCOME_REGISTRAR, useExisting: VerticalEventsService }, SurveyService, MockVerticalAdapter, HttpVerticalAdapter, { provide: VERTICAL_PORT, useFactory: (m: MockVerticalAdapter, h: HttpVerticalAdapter) => (process.env.VERTICALS_MODE === 'real' ? h : m), inject: [MockVerticalAdapter, HttpVerticalAdapter] }, VerticalsWebhookRoutes],
  exports: [VerticalBookingStore, SVC.surveys, VerticalsService, VerticalEventsService, VISIT_OUTCOME_REGISTRAR, SurveyService],
})
export class VerticalsModule {}

declare module '@kiorly/platform/common/ports/service-handles' {
  interface ServiceHandles {
    surveys: SurveyService;
  }
}
