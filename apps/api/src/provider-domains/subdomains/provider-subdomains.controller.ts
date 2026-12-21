import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Query, Redirect, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, OPS_ROLES, Public, Roles } from '@kiorly/platform/common/auth';
import { ApiError, badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ProviderDomainsGuard } from '../provider-domains.config';
import { type Actor } from '../provider-domains.service';
import { ProviderDomainsRepoToken } from '../provider-domains.tokens';
import type { RegistryRepo } from '../registry.port';
import { IdentitySupport } from '@kiorly/platform/relationships/relationships-public';
import { SubdomainError, SubdomainLifecycleService } from './subdomain-lifecycle.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
type B = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const wrap = async <T>(p: Promise<T>): Promise<T> => {
  try { return await p; } catch (e) {
    if (!(e instanceof SubdomainError)) throw e;
    const x = { code: e.code, ...(e.detail ?? {}) };
    if (e.code === 'FORBIDDEN') throw forbidden(e.code, e.message, x);
    if (e.code === 'SITE_NOT_FOUND' || e.code === 'RESERVATION_NOT_FOUND' || e.code === 'REDIRECT_NOT_FOUND') throw notFound(e.code, e.message);
    if (e.code === 'RATE_LIMITED') throw new ApiError(429, e.code, e.message, x);
    if (['NAME_TAKEN', 'RESERVATION_EXPIRED', 'EXTENSION_REFUSED', 'REVIEW_REQUIRED'].includes(e.code)) throw conflict(e.code, e.message, x);
    throw badRequest(e.code, e.message, x);
  }
};

/** Provider self-service for names. Same switch (PROVIDER_DOMAINS_ENABLED, code default OFF) and same per-organisation authorisation (MANAGE_STAFF) as Website & Domains. */
@ApiTags('provider-subdomains')
@UseGuards(ProviderDomainsGuard)
@Controller('provider/website/subdomains')
export class ProviderSubdomainsController {
  constructor(private readonly svc: SubdomainLifecycleService, @Inject(ProviderDomainsRepoToken) private readonly repo: RegistryRepo, private readonly prisma: PrismaService, private readonly identity: IdentitySupport) {}
  private async actorForOrg(u: AuthUser, organizationId: string): Promise<Actor> {
    if (!organizationId || !(await this.identity.authorize(this.prisma, u.sub, 'MANAGE_STAFF', { organizationId })).allowed) throw notFound('SITE_NOT_FOUND', 'Site not found');
    return { sub: u.sub, organizationIds: [organizationId], ops: false };
  }
  private async siteActor(u: AuthUser, siteId: string): Promise<Actor> {
    const s = await this.repo.getSite(siteId);
    if (!s) throw notFound('SITE_NOT_FOUND', 'Site not found');
    return this.actorForOrg(u, s.organizationId);
  }

  @Get('check') @Header('Cache-Control', 'no-store') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Is this name free? Read-only, never reserves. Echo `seq` so a debounced UI can drop late answers' })
  async check(@CurrentUser() u: AuthUser, @Query('siteId') siteId: string, @Query('slug') slug: string, @Query('seq') seq?: string) {
    const a = await this.siteActor(u, str(siteId));
    return wrap(this.svc.check(a, { slug, siteId: str(siteId), seq: seq !== undefined && seq !== '' ? Number(seq) : null }));
  }
  @Post('sites/:siteId/reservations') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Hold a name for 24 h (configurable). Idempotent per Idempotency key; one active per site and purpose' })
  async reserve(@CurrentUser() u: AuthUser, @Param('siteId') siteId: string, @Body() b: B) { return wrap(this.svc.reserve(await this.siteActor(u, siteId), siteId, { slug: str(b.slug), purpose: (str(b.purpose).toUpperCase() || undefined) as never, idempotencyKey: str(b.idempotencyKey) || null })); }
  @Get('sites/:siteId/reservations') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Live reservations of the site' })
  async list(@CurrentUser() u: AuthUser, @Param('siteId') siteId: string) { return wrap(this.svc.listReservations(await this.siteActor(u, siteId), siteId)); }
  @Post('sites/:siteId/reservations/:id/extend') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Extend a live reservation (at most 72 h in total)' })
  async extend(@CurrentUser() u: AuthUser, @Param('siteId') siteId: string, @Param('id') id: string) { return wrap(this.svc.extend(await this.siteActor(u, siteId), id)); }
  @Post('sites/:siteId/reservations/:id/release') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Give the name back (idempotent)' })
  async release(@CurrentUser() u: AuthUser, @Param('siteId') siteId: string, @Param('id') id: string) { return wrap(this.svc.release(await this.siteActor(u, siteId), id)); }
  @Post('sites/:siteId/rename') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Switch to the reserved name without downtime; the old name redirects for 30 days' })
  async rename(@CurrentUser() u: AuthUser, @Param('siteId') siteId: string, @Body() b: B) { return wrap(this.svc.commitRename(await this.siteActor(u, siteId), siteId, { reservationId: str(b.reservationId) })); }
  @Post('sites/:siteId/qr-redirects') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Create a stable QR redirect id that follows the site through renames' })
  async qr(@CurrentUser() u: AuthUser, @Param('siteId') siteId: string, @Body() b: B) { return wrap(this.svc.createQrRedirect(await this.siteActor(u, siteId), siteId, str(b.label))); }
  @Get('sites/:siteId/qr-redirects') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'QR redirect ids of the site' })
  async qrList(@CurrentUser() u: AuthUser, @Param('siteId') siteId: string) { return wrap(this.svc.listQrRedirects(await this.siteActor(u, siteId), siteId)); }
  @Post('sites/:siteId/qr-redirects/:id/revoke') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Revoke a QR redirect id' })
  async qrRevoke(@CurrentUser() u: AuthUser, @Param('siteId') siteId: string, @Param('id') id: string) { await wrap(this.svc.revokeQrRedirect(await this.siteActor(u, siteId), siteId, id)); return { ok: true }; }
}

/** Public, unauthenticated: what a printed QR code opens. Answers with a temporary redirect to the site's current primary host, or a plain 404. Nothing else is revealed. */
@ApiTags('provider-subdomains')
@UseGuards(ProviderDomainsGuard)
@Controller('site-redirects')
export class SiteRedirectController {
  constructor(private readonly svc: SubdomainLifecycleService) {}
  @Public() @Get(':id') @Redirect(undefined, 302) @Header('Cache-Control', 'no-store') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Resolve a stable QR redirect id (302 to the current primary host)' })
  async go(@Param('id') id: string) {
    const r = await this.svc.resolveRedirect(id);
    if (r.kind !== 'REDIRECT') throw notFound('REDIRECT_NOT_FOUND', 'Not found');
    return { url: r.location, statusCode: 302 };
  }
}

/** Platform staff: confusable-name reviews and the sweeper. */
@ApiTags('provider-subdomains')
@UseGuards(ProviderDomainsGuard)
@Roles(...OPS_ROLES)
@Controller('admin/provider-subdomains')
export class ProviderSubdomainsAdminController {
  constructor(private readonly svc: SubdomainLifecycleService) {}
  private ops(u: AuthUser): Actor { return { sub: u.sub, organizationIds: [], ops: true }; }
  @Get('reviews') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Names waiting for a platform decision (REVIEW_REQUIRED)' })
  reviews(@CurrentUser() u: AuthUser) { return wrap(this.svc.pendingReviews(this.ops(u))); }
  @Post('reviews/:slug/decision') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Approve or reject a reviewed name' })
  decide(@CurrentUser() u: AuthUser, @Param('slug') slug: string, @Body() b: B) { const d = str(b.decision).toUpperCase(); if (d !== 'APPROVED' && d !== 'REJECTED') throw badRequest('DECISION_INVALID', 'decision'); return wrap(this.svc.decideReview(this.ops(u), slug, d)); }
  @Post('sweep') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Expire due reservations and send reminders once (idempotent)' })
  sweep() { return this.svc.sweep(); }
  @Post('sites/:siteId/release') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Release a closed site\'s names into quarantine (no redirect, QR ids revoked)' })
  release(@CurrentUser() u: AuthUser, @Param('siteId') siteId: string, @Body() b: B) { return wrap(this.svc.releaseSite(this.ops(u), siteId, str(b.reason) || 'SITE_CLOSED')); }
}
