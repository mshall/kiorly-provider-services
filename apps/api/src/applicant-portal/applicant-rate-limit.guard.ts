import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { applicantBucketFor } from './applicant-limits';
import { ApplicantPortalService } from './applicant-portal.service';

/** Per-person, per-bucket rate limit on every applicant route (runs after the global auth guard, so `req.user` is set; unauthenticated requests are refused earlier). */
@Injectable()
export class ApplicantRateLimitGuard implements CanActivate {
  constructor(private readonly portal: ApplicantPortalService) {}
  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<{ method: string; path?: string; url: string; user?: { sub?: string } }>();
    const sub = req.user?.sub;
    if (!sub) return true; // the auth guard decides; nothing to key a limit on
    await this.portal.limit(sub, applicantBucketFor(req.method, req.path ?? req.url.split('?')[0]!));
    return true;
  }
}
