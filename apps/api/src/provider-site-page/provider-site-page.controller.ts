import { CanActivate, Controller, Get, Header, Injectable, Query, Req, Res, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Public } from '@kiorly/platform/common/auth';
import { forbidden } from '@kiorly/platform/common/errors';
import { PROVIDER_SITES_VAR, providerSitesOn } from '../provider-sites/provider-sites-public';
import { ProviderSitePageService } from './provider-site-page.service';

/** The provider-sites switch (code default OFF) guards the public read: off means no content, whatever the registry says. */
@Injectable()
export class ProviderSitePageGuard implements CanActivate {
  canActivate(): boolean {
    if (!providerSitesOn()) throw forbidden('FEATURE_DISABLED', 'Provider sites are not enabled in this environment', { key: PROVIDER_SITES_VAR });
    return true;
  }
}

/**
 * Renderer-facing public read of a provider direct site. Not user authentication: the ONLY trust anchor is the signed edge headers of the ingress contract
 * (`x-kiorly-edge-*`), which the renderer forwards unchanged. `Host` is never read, so a direct caller gets a NOT_SERVED answer and no content.
 */
@ApiTags('provider-site-page')
@Public()
@UseGuards(ProviderSitePageGuard)
@Controller('public/provider-sites')
export class ProviderSitePageController {
  constructor(private readonly svc: ProviderSitePageService) {}

  @Get('page') @Header('x-content-type-options', 'nosniff') @ApiOkResponse({ schema: { type: 'object', additionalProperties: true } })
  @ApiOperation({ summary: 'Render decision and allowlisted published content for one path of a provider host (signed edge headers required)' })
  async page(@Req() req: Request, @Query('path') path: string, @Query() q: Record<string, string | string[] | undefined>, @Res() res: Response) {
    const { path: _p, ...query } = q; void _p;
    const d = await this.svc.page(req.headers, typeof path === 'string' && path ? path : '/', query);
    for (const [k, v] of Object.entries(d.headers)) res.setHeader(k, v);
    const { headers: _h, ...body } = d; void _h;
    // a redirect is data for the renderer, not an HTTP redirect of this API call
    res.status(d.kind === 'REDIRECT' ? 200 : d.status).json(body);
  }
}
