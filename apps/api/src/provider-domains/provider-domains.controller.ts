import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, OPS_ROLES, Roles } from '@kiorly/platform/common/auth';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { ProviderDomainsGuard } from './provider-domains.config';
import { DomainError, ProviderDomainsService, approveTransfer, type Actor } from './provider-domains.service';
import type { RegistryRepo } from './registry.port';
import { ProviderDomainsRepoToken } from './provider-domains.tokens';
import { Inject } from '@nestjs/common';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
type B = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const opsActor = (u: AuthUser): Actor => ({ sub: u.sub, organizationIds: [], ops: true });
const wrap = async <T>(p: Promise<T>): Promise<T> => {
  try { return await p; } catch (e) {
    if (!(e instanceof DomainError)) throw e;
    const x = { code: e.code, ...(e.detail ?? {}) };
    if (e.code === 'FORBIDDEN') throw forbidden(e.code, e.message, x);
    if (e.code === 'SITE_NOT_FOUND' || e.code === 'BINDING_NOT_FOUND') throw notFound(e.code, e.message);
    if (['HOST_TAKEN', 'SLUG_TAKEN', 'SLUG_QUARANTINED', 'CONFLICT_RETRY', 'ILLEGAL_TRANSITION', 'ACTIVATION_REFUSED', 'CUSTOM_HOST_LIMIT'].includes(e.code)) throw conflict(e.code, e.message, x);
    throw badRequest(e.code, e.message, x);
  }
};

/**
 * Platform-staff surface of the registry (V5-A). The provider self-service surface (Website & Domains) is a later lane and calls the same service with a tenant actor.
 * Nothing here exposes certificate keys, challenge nonces or other tenants' data.
 */
@ApiTags('provider-domains')
@UseGuards(ProviderDomainsGuard)
@Roles(...OPS_ROLES)
@Controller('admin/provider-domains')
export class ProviderDomainsAdminController {
  constructor(private readonly svc: ProviderDomainsService, @Inject(ProviderDomainsRepoToken) private readonly repo: RegistryRepo) {}
  @Post('sites') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Provision an unpublished site with its included subdomain (idempotent per organisation and slug)' })
  provision(@CurrentUser() u: AuthUser, @Body() b: B) { return wrap(this.svc.provisionSite(opsActor(u), { organizationId: str(b.organizationId), market: str(b.market), branchId: str(b.branchId) || null, slug: str(b.slug) })); }
  @Get('sites/:siteId') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Site, its bindings and states' })
  site(@CurrentUser() u: AuthUser, @Param('siteId') id: string) { return wrap(this.svc.listForSite(opsActor(u), id)); }
  @Get('sites/:siteId/audit') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Append-only audit of the site and its domains' })
  audit(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Query('limit') limit?: string) { return wrap(this.svc.auditFor(opsActor(u), id, Number(limit) || 100)); }
  @Post('sites/:siteId/publication') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Publish, unpublish, suspend or withdraw; bumps the publication version and returns the cache tags purged' })
  publication(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Body() b: B) { const p = str(b.publication).toUpperCase(); if (!['UNPUBLISHED', 'PUBLISHED', 'SUSPENDED', 'WITHDRAWN'].includes(p)) throw badRequest('PUBLICATION_INVALID', 'publication'); return wrap(this.svc.setPublication(opsActor(u), id, p as never)); }
  @Post('sites/:siteId/entitlement') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Apply an entitlement decision from the commercial lane (grace and removal rules apply)' })
  entitlement(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Body() b: B) { return wrap(this.svc.applyEntitlement(opsActor(u), id, { ...(b.state ? { state: str(b.state).toUpperCase() as never } : {}), ...(b.customDomain ? { customDomain: str(b.customDomain).toUpperCase() as never } : {}), ...(typeof b.maxCustomHosts === 'number' ? { maxCustomHosts: b.maxCustomHosts } : {}) })); }
  @Post('bindings/:id/tls-issued') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V5-D contract: record certificate issuance (opaque reference and expiry, never key material)' })
  tls(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: B) { return wrap(this.svc.recordTlsIssued(opsActor(u), id, { certRef: str(b.certRef), notAfter: str(b.notAfter) })); }
  @Post('bindings/:id/probe') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'V5-D contract: record the HTTPS probe result' })
  probe(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: B) { return wrap(this.svc.recordProbe(opsActor(u), id, b.ok === true)); }
  @Post('bindings/:id/suspend') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Suspend one binding (scoped pause)' })
  suspend(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: B) { return wrap(this.svc.suspend(opsActor(u), id, str(b.reason) || 'OPS')); }
  @Post('bindings/:id/quarantine') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Quarantine one binding (keeps the hostname held so nobody else can claim it)' })
  quarantine(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: B) { return wrap(this.svc.quarantine(opsActor(u), id, str(b.reason) || 'OPS')); }
  @Post('bindings/:id/release') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Release a quarantined binding to DETACHED' })
  release(@CurrentUser() u: AuthUser, @Param('id') id: string) { return wrap(this.svc.releaseQuarantine(opsActor(u), id)); }
  @Post('bindings/:id/transfer') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Approve a hostname transfer to another site; the new site gets a fresh TRANSFER challenge' })
  transfer(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: B) { return wrap(approveTransfer(this.svc, this.repo, opsActor(u), id, str(b.toSiteId), str(b.note))); }
  @Post('sweep') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Run the grace and retry sweeper once (idempotent)' })
  sweep() { return this.svc.sweep(); }
}
