import { createHash } from 'node:crypto';
import { Controller, Get, Header, Headers, Logger, Query, Req } from '@nestjs/common';
import { ApiExcludeController, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { OpsOnly, Public } from '@kiorly/platform/common/auth';
import { ApiError, notFound } from '@kiorly/platform/common/errors';
import { PgRateLimiter, SlidingWindowLimiter, type RateLimiter } from '@kiorly/platform/common/rate-limit';
import { scrapeDecision, SCRAPE_LIMITS } from '@kiorly/platform/pay/pay-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { OnboardingKpisService } from './onboarding-kpis.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
const MIN_LEN = 32;
/** The scrape token is key ONBOARDING_METRICS_TOKEN of the environment's `platform` secret bag (strict env reference, at least 32 characters). */
export function onboardingMetricsToken(env: NodeJS.ProcessEnv = process.env): string | null { const v = env.ONBOARDING_METRICS_TOKEN; return v && v.length >= MIN_LEN ? v : null; }

/** OB-19 ops dashboard: the onboarding funnel (aggregates only, small cells suppressed) and the live operational gauges. */
@ApiTags('ops')
@OpsOnly()
@Controller('admin/onboarding-kpis')
export class OnboardingKpisController {
  constructor(private readonly svc: OnboardingKpisService) {}
  @Get() @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'OB-19 onboarding funnel: started, completed, abandoned, time to register/verify/activate, straight-through and manual rates, failures, provisioning, marketplace conversion, time to first value, renewals; segments by country, vertical, organisation type, mode, channel, workflow version and verification mode (kiorly.onboarding_kpis)' })
  report(@Query('from') from?: string, @Query('to') to?: string, @Query('country') country?: string, @Query('vertical') vertical?: string, @Query('organizationType') organizationType?: string, @Query('mode') mode?: string, @Query('channel') channel?: string, @Query('workflowVersion') workflowVersion?: string, @Query('verificationMode') verificationMode?: string) {
    return this.svc.report({ from, to, country, vertical, organizationType, mode, channel, workflowVersion, verificationMode });
  }
  @Get('live') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OB-19 live gauges: open applications by status, stalled, manual-review queue and oldest age, failures and activations in 24 hours, open FIXTURE applications' })
  live() { return this.svc.live(); }
}

/**
 * OB-19 machine scrape for CloudWatch alarms (same pattern as the Kiorly Pay scrape): GET /api/v1/onboarding/metrics.prom with `Authorization: Bearer <ONBOARDING_METRICS_TOKEN>`.
 * Unset token: 404. Wrong: 401, counted and rate-limited per client hash. Aggregates only, no organisation identifier.
 */
@ApiExcludeController()
@Public()
@Controller('onboarding')
export class OnboardingMetricsScrapeController {
  private readonly log = new Logger('onboarding-metrics-scrape');
  readonly limiter: RateLimiter;
  constructor(private readonly svc: OnboardingKpisService, prisma: PrismaService) { this.limiter = process.env.RATE_LIMIT_STORE === 'memory' ? new SlidingWindowLimiter() : new PgRateLimiter(prisma as never); }
  @Get('metrics.prom') @Header('content-type', 'text/plain; version=0.0.4') @Header('cache-control', 'no-store')
  async scrape(@Headers('authorization') auth: string | undefined, @Req() req: { ip?: string }) {
    const token = onboardingMetricsToken();
    if (!token) throw notFound('NOT_FOUND', 'Not found');
    const client = createHash('sha256').update(`oms:${req.ip ?? ''}`).digest('hex').slice(0, 32);
    const limited = (s: number): never => { throw new ApiError(429, 'RATE_LIMITED', 'Too many requests, try again later', { retryAfterSec: s }); };
    const f = await this.limiter.blocked(`oms:fail:${client}`, SCRAPE_LIMITS.failuresPer10Min, 600_000); if (!f.ok) limited(f.retryAfterSec);
    const a = await this.limiter.hit('oms:all', SCRAPE_LIMITS.perMinute, 60_000); if (!a.ok) limited(a.retryAfterSec);
    if (scrapeDecision(auth, token) !== 'OK') { await this.limiter.hit(`oms:fail:${client}`, SCRAPE_LIMITS.failuresPer10Min, 600_000); this.log.warn('onboarding metrics scrape refused'); throw new ApiError(401, 'UNAUTHORIZED', 'Unauthorized'); }
    return this.svc.prometheus();
  }
}
