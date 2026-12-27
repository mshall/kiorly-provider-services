import { createHmac } from 'node:crypto';
import { Injectable, Module, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { cfg } from '@kiorly/platform/common/config';
import { ipHashOf } from '@kiorly/platform/common/privacy-hash';
import { PgRateLimiter, SlidingWindowLimiter, type RateLimiter } from '@kiorly/platform/common/rate-limit';
import { PrismaModule } from '@kiorly/platform/prisma/prisma.module';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ProviderDomainsModule, ProviderDomainsService } from '../provider-domains/provider-domains-public';
import { ProviderSiteBookingModule, ProviderSiteBookingService } from '../provider-site-booking/provider-site-booking-public';
import { AdapterGateway, ProviderSitesModule, ProviderSitesService } from '../provider-sites/provider-sites-public';
import { ProviderSiteJourneyController, ProviderSiteJourneyGuard } from './journey.controller';
import { journeyLimits } from './journey-limits';
import { ProviderSiteJourneyService } from './journey.service';

/** The shared Postgres limiter every API instance uses; in-memory only when RATE_LIMIT_STORE=memory. */
@Injectable()
export class JourneyLimiter implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  readonly limiter: RateLimiter;
  constructor(prisma: PrismaService) { this.limiter = process.env.RATE_LIMIT_STORE === 'memory' ? new SlidingWindowLimiter() : new PgRateLimiter(prisma as never); }
  onModuleInit() {
    if (!cfg().jobsEnabled || !(this.limiter instanceof PgRateLimiter)) return;
    const pg = this.limiter; this.timer = setInterval(() => void pg.sweep().catch(() => undefined), 10 * 60_000); this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
}

/** V6 B01: the public journey routes over the adapter gateway. No tables; the product adapters are registered by their own modules. */
@Module({
  imports: [PrismaModule, ProviderDomainsModule, ProviderSitesModule, ProviderSiteBookingModule],
  controllers: [ProviderSiteJourneyController],
  providers: [
    ProviderSiteJourneyGuard,
    JourneyLimiter,
    {
      provide: ProviderSiteJourneyService, inject: [ProviderDomainsService, ProviderSitesService, AdapterGateway, JourneyLimiter, ProviderSiteBookingService],
      useFactory: (domains: ProviderDomainsService, sites: ProviderSitesService, gateway: AdapterGateway, l: JourneyLimiter, handoffs: ProviderSiteBookingService) => new ProviderSiteJourneyService({
        resolve: (h) => domains.resolve(h), projection: (id) => sites.publicProjection(id), gateway, limiter: l.limiter, limits: () => journeyLimits(), clientHash: (ip) => ipHashOf(ip), now: () => new Date(),
        // the signed host resolved to RENDER, so the site serves; the link itself always points at the controlled Kiorly origin
        issueTicket: (siteId, returnPath) => handoffs.issueHandoff({ siteId, intent: 'SIGN_IN', returnPath, facts: { siteServes: true, canonicalHost: 'resolved', callerSub: null } }),
        sessionSecret: () => createHmac('sha256', Buffer.from(cfg().fieldKey, 'base64')).update('provider-sites:journey-guest:v1').digest(),
      }),
    },
  ],
})
export class ProviderSiteJourneyModule {}
