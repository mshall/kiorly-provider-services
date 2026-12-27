import { Body, Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '@kiorly/platform/common/auth';
import { badRequest } from '@kiorly/platform/common/errors';
import { mapSitesError, MyWebsiteGuard } from '../my-website/my-website.controller';
import { MyWebsiteService } from '../my-website/my-website.service';
import { SiteGovernanceService } from './governance.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
type B = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const wrap = async <T>(p: Promise<T>): Promise<T> => { try { return await p; } catch (e) { return mapSitesError(e); } };

/** V6 B14 and B15. Same switch as My Website (PROVIDER_SITES_ENABLED, default OFF). */
@ApiTags('provider-sites')
@UseGuards(MyWebsiteGuard)
@Controller('provider/my-website/sites/:siteId')
export class SiteGovernanceController {
  constructor(private readonly svc: SiteGovernanceService, private readonly my: MyWebsiteService) {}
  private async actor(u: AuthUser, siteId: string) { return (await wrap(this.my.actorFor(u.sub, siteId))).actor; }

  @Get('practitioners') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Practitioners and whether their link to this organisation is approved for public display' })
  async practitioners(@CurrentUser() u: AuthUser, @Param('siteId') id: string) { return wrap(this.svc.listAffiliations(await this.actor(u, id), id)); }
  @Post('practitioners/request') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Ask for a practitioner to be shown (nothing is public until approved)' })
  async request(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Body() b: B) { return wrap(this.svc.requestAffiliation(await this.actor(u, id), id, str(b.ref))); }
  @Post('practitioners/decide') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Owner approves, rejects or revokes a practitioner affiliation' })
  async decide(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Body() b: B) {
    const decision = str(b.decision).toUpperCase();
    if (decision !== 'APPROVE' && decision !== 'REJECT' && decision !== 'REVOKE') throw badRequest('DECISION_INVALID', 'decision');
    return wrap(this.svc.decideAffiliation(await this.actor(u, id), id, { ref: str(b.ref), decision, expectedVersion: typeof b.expectedVersion === 'number' ? b.expectedVersion : Number.NaN }));
  }
  @Get('publishing-rights') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Which products each member may publish (organisation defaults and branch overrides)' })
  async rights(@CurrentUser() u: AuthUser, @Param('siteId') id: string) { return wrap(this.svc.listRights(await this.actor(u, id), id)); }
  @Post('publishing-rights') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Owner sets or removes a publishing-right rule' })
  async setRight(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Body() b: B) {
    const scope = str(b.scope).toUpperCase();
    if (scope !== 'ORGANIZATION' && scope !== 'BRANCH') throw badRequest('SCOPE_INVALID', 'scope');
    if (b.products !== null && !(Array.isArray(b.products) && b.products.every((x) => typeof x === 'string'))) throw badRequest('PRODUCTS_INVALID', 'products');
    return wrap(this.svc.setRight(await this.actor(u, id), id, { scope, sub: str(b.sub) || null, products: b.products as string[] | null }));
  }
}
