import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { Global, Module } from '@nestjs/common';
import { PharmacyClient } from './pharmacy.client';
import { PharmacyController } from './pharmacy.controller';
import { PharmacyService } from './pharmacy.service';
import { PharmacyWebhookRoutes } from './pharmacy-webhook.routes';
import { PharmacyZoneReads } from './pharmacy-zone-reads';

@Global()
@Module({ controllers: [PharmacyController], providers: [PharmacyZoneReads, { provide: SVC.pharmacy, useExisting: PharmacyService }, PharmacyClient, PharmacyService, PharmacyWebhookRoutes], exports: [SVC.pharmacy, PharmacyService] })
export class PharmacyModule {}

declare module '@kiorly/platform/common/ports/service-handles' {
  interface ServiceHandles {
    pharmacy: PharmacyService;
  }
}
