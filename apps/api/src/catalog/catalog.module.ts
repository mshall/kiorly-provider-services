import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { OPS_CATALOG } from '@kiorly/platform/common/ports/ops-zone.port';
import { Global, Module } from '@nestjs/common';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';
import { CatalogWebhookRoutes } from './catalog-webhook.routes';
import { CatalogZoneReads } from './catalog-zone-reads';
import { AnalyticsDeliveryService } from './analytics-delivery.service';

@Global()
@Module({ controllers: [CatalogController], providers: [CatalogZoneReads, AnalyticsDeliveryService, { provide: SVC.catalog, useExisting: CatalogService }, { provide: OPS_CATALOG, useExisting: CatalogService }, CatalogService, CatalogWebhookRoutes], exports: [SVC.catalog, OPS_CATALOG, CatalogService] })
export class CatalogModule {}

declare module '@kiorly/platform/common/ports/service-handles' {
  interface ServiceHandles {
    catalog: CatalogService;
  }
}
