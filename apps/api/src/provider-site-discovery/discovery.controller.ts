import { CanActivate, Controller, Get, Injectable, Param, Query, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '@kiorly/platform/common/auth';
import { forbidden } from '@kiorly/platform/common/errors';
import { mapSitesError, providerSitesOn, PROVIDER_SITES_VAR } from '../provider-sites/provider-sites-public';
import { DiscoveryService } from './discovery.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const wrap = async <T>(p: Promise<T>): Promise<T> => { try { return await p; } catch (e) { return mapSitesError(e); } };

@Injectable()
export class DiscoveryGuard implements CanActivate {
  canActivate(): boolean {
    if (!providerSitesOn()) throw forbidden('FEATURE_DISABLED', 'Provider websites are not enabled in this environment', { key: PROVIDER_SITES_VAR });
    return true;
  }
}

/** V6-J: measured results and share links in the My Website workspace. */
@ApiTags('provider-sites')
@UseGuards(DiscoveryGuard)
@Controller('provider/my-website')
export class DiscoveryController {
  constructor(private readonly svc: DiscoveryService) {}

  @Get('measurement') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Totals of the sites of one organisation that you may open, with each site beside the total' })
  organization(@CurrentUser() u: AuthUser, @Query('organizationId') org: string, @Query('from') from: string, @Query('to') to: string) { return wrap(this.svc.organization(u.sub, str(org), str(from), str(to))); }

  @Get('sites/:siteId/measurement') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Measured results of one site with window, denominators, deduplication and attribution' })
  report(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Query('from') from: string, @Query('to') to: string) { return wrap(this.svc.report(u.sub, id, str(from), str(to))); }

  @Get('sites/:siteId/links') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Durable page, QR, social and website-button links of a published site' })
  links(@CurrentUser() u: AuthUser, @Param('siteId') id: string) { return wrap(this.svc.links(u.sub, id)); }
}
