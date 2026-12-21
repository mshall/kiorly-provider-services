import { Global, Module } from '@nestjs/common';
import { ImagingController } from './imaging.controller';
import { MockImagingAdapter } from './imaging-mock.adapter';
import { HttpImagingAdapter } from './imaging-http.adapter';
import { SwitchingImagingAdapter } from './imaging-switching.adapter';
import { PassportServiceTokens } from '@kiorly/platform/passport/passport-public';
import { IMAGING_PORT } from './imaging.port';
import { ImagingService } from './imaging.service';
import { ImagingWebhookRoutes } from './imaging-webhook.routes';
import { ImagingZoneReads } from './imaging-zone-reads';

/** The port is the MOCK adapter unless KX_IMAGING_HTTP_ENABLED (G-XP-01): then the HTTP adapter talks to the linked Kiorly Radiology centre. */
@Global()
@Module({ controllers: [ImagingController], providers: [ImagingZoneReads, ImagingService, MockImagingAdapter, HttpImagingAdapter, PassportServiceTokens, SwitchingImagingAdapter, { provide: IMAGING_PORT, useExisting: SwitchingImagingAdapter }, ImagingWebhookRoutes], exports: [ImagingService, PassportServiceTokens, IMAGING_PORT] })
export class ImagingModule {}
