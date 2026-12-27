import { Body, CanActivate, Controller, ExecutionContext, Get, HttpCode, Injectable, Param, Post, Req, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Public } from '@kiorly/platform/common/auth';
import { forbidden } from '@kiorly/platform/common/errors';
import { PROVIDER_SITES_VAR, providerSitesOn } from '../provider-sites/provider-sites-public';
import { ProviderSiteJourneyService, type Caller } from './journey.service';

/** Switch first (default OFF), and nothing on this surface is ever cached or indexed, errors included. */
@Injectable()
export class ProviderSiteJourneyGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const res = ctx.switchToHttp().getResponse<Response>();
    res.setHeader('cache-control', 'no-store'); res.setHeader('x-robots-tag', 'noindex, nofollow'); res.setHeader('x-content-type-options', 'nosniff');
    if (!providerSitesOn()) throw forbidden('FEATURE_DISABLED', 'Provider sites are not enabled in this environment', { key: PROVIDER_SITES_VAR });
    return true;
  }
}
const caller = (req: Request): Caller => ({ headers: req.headers, ip: req.ip });
const anyObject = { schema: { type: 'object', additionalProperties: true } } as const;

/**
 * Anonymous patient journey of a provider direct site. Not user authentication: the tenant comes only from the signed edge headers (`x-kiorly-edge-*`, `Host` is never read),
 * the patient is a server-issued guest session. Contract: docs/PROVIDER_SITE_JOURNEY_API.md.
 */
@ApiTags('provider-site-journey')
@Public()
@UseGuards(ProviderSiteJourneyGuard)
@Controller('public/provider-sites/journey')
export class ProviderSiteJourneyController {
  constructor(private readonly svc: ProviderSiteJourneyService) {}

  @Get() @ApiOkResponse(anyObject) @ApiOperation({ summary: 'Products of this site that can start a journey online' })
  capabilities(@Req() req: Request) { return this.svc.capabilities(caller(req)); }

  @Post('session') @HttpCode(200) @ApiOkResponse(anyObject) @ApiOperation({ summary: 'Start a guest session for this site' })
  session(@Req() req: Request) { return this.svc.session(caller(req)); }

  @Post(':product/catalog') @HttpCode(200) @ApiOkResponse(anyObject) @ApiOperation({ summary: 'Public catalog of a published product' })
  catalog(@Req() req: Request, @Param('product') product: string, @Body() body: unknown) { return this.svc.catalog(caller(req), product, body); }

  @Post(':product/service') @HttpCode(200) @ApiOkResponse(anyObject) @ApiOperation({ summary: 'One public service' })
  detail(@Req() req: Request, @Param('product') product: string, @Body() body: unknown) { return this.svc.detail(caller(req), product, body); }

  @Post(':product/availability') @HttpCode(200) @ApiOkResponse(anyObject) @ApiOperation({ summary: 'Available times or options' })
  availability(@Req() req: Request, @Param('product') product: string, @Body() body: unknown) { return this.svc.availability(caller(req), product, body); }

  @Post(':product/quote') @HttpCode(200) @ApiOkResponse(anyObject) @ApiOperation({ summary: 'Server-priced quote for this guest session' })
  quote(@Req() req: Request, @Param('product') product: string, @Body() body: unknown) { return this.svc.quote(caller(req), product, body); }

  @Post(':product/requests') @HttpCode(200) @ApiOkResponse(anyObject) @ApiOperation({ summary: 'Send a request (Idempotency-Key required; no payment is taken)' })
  request(@Req() req: Request, @Param('product') product: string, @Body() body: unknown) { return this.svc.request(caller(req), product, body, req.headers['idempotency-key']); }

  @Get(':product/requests/:requestId') @ApiOkResponse(anyObject) @ApiOperation({ summary: 'Status of a request made by this guest session' })
  status(@Req() req: Request, @Param('product') product: string, @Param('requestId') id: string) { return this.svc.status(caller(req), product, id); }

  @Post(':product/requests/:requestId/portal-link') @HttpCode(200) @ApiOkResponse(anyObject) @ApiOperation({ summary: 'Single-use link that attaches this request to a Kiorly account (second switch, default off)' })
  portalLink(@Req() req: Request, @Param('product') product: string, @Param('requestId') id: string) { return this.svc.portalLink(caller(req), product, id); }

  @Post(':product/requests/:requestId/cancel') @HttpCode(200) @ApiOkResponse(anyObject) @ApiOperation({ summary: 'Cancel a request made by this guest session (Idempotency-Key required)' })
  cancel(@Req() req: Request, @Param('product') product: string, @Param('requestId') id: string, @Body() body: unknown) { return this.svc.cancel(caller(req), product, id, body, req.headers['idempotency-key']); }
}
