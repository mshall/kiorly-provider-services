import { CallHandler, ExecutionContext, Inject, Injectable, NestInterceptor, Optional } from '@nestjs/common';
import type { Observable } from 'rxjs';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { SVC } from '@kiorly/platform/common/ports/service-handles';

/** Console roles that enter the lead round-robin (the marketplace filters authoritatively with its own list; this only keeps patient traffic off the wire). */
const CONSOLE_ROLES = ['ops_admin', 'super_admin', 'kiorly_ops', 'kiorly_admin'];
const THROTTLE_MS = 5 * 60_000;

/**
 * A console user enters the lead round-robin on their FIRST authenticated request, wherever it is served (founder decision 28 Nov 2026). The staff registry is marketplace state, so a request served by this
 * service reports the user through the marketplace `opsStaff` handle. Never blocks or fails the request (the handle is soft: an unreachable marketplace answers undefined, and a handle that is not bound at all, i.e. a
 * single-process run, is skipped). The user is marked as reported only after the marketplace confirmed it, so an unreachable marketplace is retried on the user's next request, not after five minutes.
 */
@Injectable()
export class OpsStaffRegistrationInterceptor implements NestInterceptor {
  private readonly seen = new Map<string, number>();
  constructor(@Optional() @Inject(SVC.opsStaff) private readonly staff?: { register(u: unknown): Promise<unknown> }) {}
  async intercept(ctx: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    if (this.staff && ctx.getType() === 'http') {
      const u = ctx.switchToHttp().getRequest<{ user?: AuthUser }>().user;
      if (u?.sub && u.roles?.some((r) => CONSOLE_ROLES.includes(r)) && Date.now() - (this.seen.get(u.sub) ?? 0) >= THROTTLE_MS) {
        try {
          const ok = await this.staff.register({ sub: u.sub, name: u.name ?? null, phone: u.phone ?? null, email: u.email ?? null, roles: u.roles.filter((r) => CONSOLE_ROLES.includes(r)), locale: u.locale ?? null });
          if (ok === true) this.seen.set(u.sub, Date.now());
        } catch { /* never fails the request; the next request retries */ }
      }
    }
    return next.handle();
  }
}
