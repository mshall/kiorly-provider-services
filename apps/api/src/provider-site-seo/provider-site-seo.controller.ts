import { Controller, Get, Header, Query, Req, Res, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Public } from '@kiorly/platform/common/auth';
import { ProviderSiteSeoGuard } from './provider-site-seo.config';
import { ProviderSiteSeoService, type PageDecision } from './provider-site-seo.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
const apply = (res: Response, h: Record<string, string>) => { for (const [k, v] of Object.entries(h)) res.setHeader(k, v); };
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * Edge-facing SEO surface of provider direct sites (V5-B). Not user authentication: the ONLY trust anchor is the signed edge headers of the ingress contract (`x-kiorly-edge-*`);
 * `Host` and `X-Forwarded-Host` are never read, so a browser or crawler calling these paths directly gets 421. The edge rewrites a provider host's `/robots.txt` and
 * `/sitemap.xml` to the two text routes and asks `page` for every document. Behind PROVIDER_SITE_SEO_ENABLED (code default OFF).
 */
@ApiTags('provider-site-seo')
@Public()
@UseGuards(ProviderSiteSeoGuard)
@Controller('public/provider-sites')
export class ProviderSiteSeoController {
  constructor(private readonly svc: ProviderSiteSeoService) {}

  @Get('robots.txt') @ApiOkResponse({ schema: { type: 'string' } }) @ApiOperation({ summary: 'robots.txt for the requesting provider host (signed edge headers required)' })
  async robots(@Req() req: Request, @Res() res: Response) { const o = await this.svc.robots(req.headers); apply(res, o.headers); res.status(o.status).send(o.body); }

  @Get('sitemap.xml') @ApiOkResponse({ schema: { type: 'string' } }) @ApiOperation({ summary: 'sitemap.xml of the canonical host of a provider site (404 on aliases)' })
  async sitemap(@Req() req: Request, @Res() res: Response) { const o = await this.svc.sitemap(req.headers); apply(res, o.headers); res.status(o.status).send(o.body); }

  @Get('seo') @Header('x-content-type-options', 'nosniff') @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'SEO decision for one path of a provider host: redirect, not found, private pass-through or render model (canonical, hreflang, robots, structured data, cache key)' })
  async seo(@Req() req: Request, @Query('path') path: string, @Query() q: Record<string, string | string[] | undefined>, @Res() res: Response) {
    const { path: _p, ...query } = q; void _p;
    const d: PageDecision = await this.svc.page(req.headers, str(path) || '/', query);
    apply(res, d.headers);
    const { headers: _h, ...body } = d as PageDecision & { headers: unknown }; void _h;
    res.status(d.kind === 'REDIRECT' ? 200 : d.status).json(body);
  }

  @Get('legacy') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Where a legacy /p, /b or /s portal link goes (temporary redirect target, or NONE)' })
  async legacy(@Query('path') path: string, @Query() q: Record<string, string | string[] | undefined>) {
    const { path: _p, ...query } = q; void _p;
    return this.svc.legacy(str(path), query);
  }
}
