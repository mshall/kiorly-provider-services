import { Module } from '@nestjs/common';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { PrismaBookingSiteStore } from './prisma-store';
import { ProviderSiteBookingService } from './provider-site-booking.service';

/**
 * PROVIDER DOMAINS V5-F: booking attribution, privacy handoff and cross-channel slot claim for provider sites. New tables only.
 * Service-only in this lane (no HTTP route): the renderer and Website & Domains lanes call it. PROVIDER_SITE_PLATFORM_ORIGIN names the controlled origin used for handoff links.
 */
@Module({
  imports: [PrismaModule],
  providers: [{ provide: ProviderSiteBookingService, inject: [PrismaService], useFactory: (db: PrismaService) => new ProviderSiteBookingService(new PrismaBookingSiteStore(db), process.env.PROVIDER_SITE_PLATFORM_ORIGIN ?? null) }],
  exports: [ProviderSiteBookingService],
})
export class ProviderSiteBookingModule {}
