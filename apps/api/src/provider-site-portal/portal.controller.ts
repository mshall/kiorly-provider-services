import { Body, CanActivate, Controller, ExecutionContext, Get, HttpCode, Inject, Injectable, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { TOKEN_VERIFIER, type TokenVerifier } from '@kiorly/platform/auth/auth-public';
import { CurrentUser, type AuthUser } from '@kiorly/platform/common/auth';
import { forbidden } from '@kiorly/platform/common/errors';
import { PROVIDER_SITES_VAR, providerSitesOn } from '../provider-sites/provider-sites-public';
import { PORTAL_LINK_VAR, portalLinkOn } from './portal-core';
import { ProviderSitePortalService, type Patient } from './portal.service';

/** Both switches (default OFF); nothing here is cached or indexed. Sign-in is the global JWT guard: this controller is not @Public. */
@Injectable()
export class ProviderSitePortalGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const res = ctx.switchToHttp().getResponse<Response>();
    res.setHeader('cache-control', 'no-store'); res.setHeader('x-robots-tag', 'noindex, nofollow');
    if (!providerSitesOn()) throw forbidden('FEATURE_DISABLED', 'Provider sites are not enabled in this environment', { key: PROVIDER_SITES_VAR });
    if (!portalLinkOn()) throw forbidden('FEATURE_DISABLED', 'Linking site requests is not enabled in this environment', { key: PORTAL_LINK_VAR });
    return true;
  }
}
const anyObject = { schema: { type: 'object', additionalProperties: true } } as const;

/** V6 B04: a patient's own provider-site requests. Contract: docs/PROVIDER_SITE_PATIENT_VIEW.md. */
@ApiTags('provider-site-portal')
@ApiBearerAuth()
@UseGuards(ProviderSitePortalGuard)
@Controller('public/provider-sites/portal')
export class ProviderSitePortalController {
  constructor(private readonly svc: ProviderSitePortalService, @Inject(TOKEN_VERIFIER) private readonly verifier: TokenVerifier) {}

  /** `AuthUser` does not carry `phone_number_verified`, so the claim is read from the same verified access token. Only an explicit true counts. */
  private async patient(req: Request, user: AuthUser): Promise<Patient> {
    const claims = (await this.verifier.verifyAccess(String(req.headers.authorization ?? '').slice(7).trim())) as Record<string, unknown>;
    const verified = claims.sub === user.sub && (claims.phone_number_verified === true || claims.phone_number_verified === 'true');
    return { sub: user.sub, phone: typeof claims.phone_number === 'string' ? claims.phone_number : null, phoneVerified: verified, ip: req.ip };
  }

  @Post('links') @HttpCode(200) @ApiOkResponse(anyObject) @ApiOperation({ summary: 'Link a provider-site request to the signed-in patient with a single-use ticket' })
  async link(@Req() req: Request, @CurrentUser() user: AuthUser, @Body() body: unknown) { return this.svc.link(await this.patient(req, user), body); }

  @Get('requests') @ApiOkResponse(anyObject) @ApiOperation({ summary: 'Status of the signed-in patient\'s provider-site requests' })
  async requests(@Req() req: Request, @CurrentUser() user: AuthUser) { return this.svc.requests(await this.patient(req, user)); }
}
