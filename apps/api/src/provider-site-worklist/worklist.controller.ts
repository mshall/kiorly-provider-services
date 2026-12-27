import { Body, CanActivate, Controller, Get, Headers, HttpCode, HttpException, Injectable, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '@kiorly/platform/common/auth';
import { badRequest, conflict, forbidden, notFound, unavailable } from '@kiorly/platform/common/errors';
import { providerSitesOn, PROVIDER_SITES_VAR, StaffWorklistError } from '../provider-sites/provider-sites-public';
import { codeOf, SiteWorklistService } from './worklist.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;

/** Same switch as the websites themselves: PROVIDER_SITES_ENABLED, code default OFF. */
@Injectable()
export class SiteWorklistGuard implements CanActivate {
  canActivate(): boolean {
    if (!providerSitesOn()) throw forbidden('FEATURE_DISABLED', 'Provider websites are not enabled in this environment', { key: PROVIDER_SITES_VAR });
    return true;
  }
}

/** Only stable codes leave the server. An adapter's own message may carry internals or data and is dropped. */
export function mapWorklistError(e: unknown): never {
  if (e instanceof StaffWorklistError) {
    const m = 'The request could not be handled';
    switch (e.code) {
      case 'REQUEST_NOT_FOUND': throw notFound(e.code, 'Request not found');
      case 'FORBIDDEN': throw forbidden(e.code, 'You may not see the requests of this organisation');
      case 'INPUT_INVALID': throw badRequest(e.code, 'Invalid input');
      default: throw conflict(e.code, m);
    }
  }
  if (e instanceof HttpException) throw e; // booking system errors already carry their public code
  const code = codeOf(e);
  if (code === 'NOT_WIRED' || code === 'UNAVAILABLE' || code === 'FAILED') throw unavailable('OPERATION_UNAVAILABLE', 'This action is not available right now');
  throw conflict(code, 'The request could not be handled');
}
const wrap = async <T>(p: Promise<T>): Promise<T> => { try { return await p; } catch (e) { return mapWorklistError(e); } };

/** V6-B03: the staff worklist for requests sent from a provider website. Signed-in staff only (global auth guard); scope is checked on every call. */
@ApiTags('provider-sites')
@UseGuards(SiteWorklistGuard)
// Under provider/my-website so the existing ingress rule for the provider service already routes it.
@Controller('provider/my-website/requests')
export class SiteWorklistController {
  constructor(private readonly svc: SiteWorklistService) {}

  @Get() @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Website requests of one organisation that you may work on' })
  async list(@CurrentUser() u: AuthUser, @Query('organizationId') organizationId?: string, @Query('product') product?: string) {
    return wrap(this.svc.list(u.sub, { organizationId: typeof organizationId === 'string' ? organizationId : '', ...(typeof product === 'string' && product ? { product } : {}) }));
  }
  @Post(':product/:siteId/:requestId/actions') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Start review, confirm, decline or cancel one request (Idempotency-Key required)' })
  async act(@CurrentUser() u: AuthUser, @Param('product') product: string, @Param('siteId') siteId: string, @Param('requestId') requestId: string, @Body() body: Record<string, unknown>, @Headers('idempotency-key') idempotencyKey?: string) {
    return wrap(this.svc.act(u.sub, { product, siteId, requestId, action: body?.action, idempotencyKey }));
  }
}
