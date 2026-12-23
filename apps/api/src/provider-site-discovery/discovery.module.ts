import { Module } from '@nestjs/common';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { BookingService } from '../booking/booking-public';
import { ProviderDomainsModule, ProviderDomainsRepoToken, type RegistryRepo } from '../provider-domains/provider-domains-public';
import { MasterOrganizationProfilePort, MyWebsiteService, ProductBindingRegistry, ProviderSitesModule, ProviderSitesService } from '../provider-sites/provider-sites-public';
import { DiscoveryController, DiscoveryGuard } from './discovery.controller';
import { DiscoveryService } from './discovery.service';
import { LiveSiteReader } from './live-site';
import { PrismaFactSource } from './measurement-source';
import { PrismaViewCounter } from './view-counter';

/** V6-J: composed multi-product routes, discovery links and measurement. No tables of its own; the switch PROVIDER_SITES_ENABLED stays OFF by default. */
@Module({
  imports: [PrismaModule, ProviderDomainsModule, ProviderSitesModule],
  controllers: [DiscoveryController],
  providers: [
    DiscoveryGuard,
    { provide: PrismaViewCounter, inject: [PrismaService], useFactory: (db: PrismaService) => new PrismaViewCounter(db) },
    {
      provide: LiveSiteReader, inject: [ProviderSitesService, ProviderDomainsRepoToken, ProductBindingRegistry, PrismaService],
      useFactory: (sites: ProviderSitesService, registry: RegistryRepo, bindings: ProductBindingRegistry, db: PrismaService) => new LiveSiteReader({ sites, registry, bindings, profile: new MasterOrganizationProfilePort(db) }),
    },
    {
      provide: DiscoveryService, inject: [MyWebsiteService, ProviderDomainsRepoToken, LiveSiteReader, PrismaViewCounter, PrismaService, BookingService],
      useFactory: (workspace: MyWebsiteService, registry: RegistryRepo, live: LiveSiteReader, views: PrismaViewCounter, db: PrismaService, booking: BookingService) =>
        new DiscoveryService({ workspace, registry, live, views, facts: new PrismaFactSource(db, async (id) => (await booking.byId(id))?.status ?? null), production: process.env.SITE_ENVIRONMENT === 'production' }),
    },
  ],
  exports: [LiveSiteReader, PrismaViewCounter],
})
export class ProviderSiteDiscoveryModule {}
