import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '@kiorly/platform/common/auth';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { IdentitySupport } from '@kiorly/platform/relationships/relationships-public';
import { ProviderDomainsGuard } from './provider-domains.config';
import { DomainError, ProviderDomainsService, type Actor } from './provider-domains.service';
import type { RegistryRepo } from './registry.port';
import { ProviderDomainsRepoToken } from './provider-domains.tokens';
import type { BindingRecord, SiteRecord } from './registry-core';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
type B = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** What a provider may see of a binding: routing and status, never the challenge nonce, certificate reference or internal versions. */
export function bindingView(b: BindingRecord) {
  return {
    bindingId: b.bindingId, host: b.host, origin: b.origin, hostKind: b.hostKind, isPrimary: b.isPrimary, state: b.state, dnsTarget: b.dnsTarget,
    proofVerifiedAt: b.proofVerifiedAt, challengeExpiresAt: b.challenge?.expiresAt ?? null, lastCheckAt: b.lastCheckAt, nextRetryAt: b.nextRetryAt, retryCount: b.retryCount, lastError: b.lastError,
    tls: { state: b.tls.state, notAfter: b.tls.notAfter, lastRenewedAt: b.tls.lastRenewedAt, lastProbeAt: b.tls.lastProbeAt, lastProbeOk: b.tls.lastProbeOk },
    activatedAt: b.activatedAt, detachedAt: b.detachedAt, graceUntil: b.graceUntil,
  };
}
export function siteView(s: SiteRecord) {
  return { siteId: s.siteId, organizationId: s.organizationId, market: s.market, branchId: s.branchId, slug: s.slug, publication: s.publication, publicationVersion: s.publicationVersion, entitlement: s.entitlement, marketplace: s.marketplace };
}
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
 * Provider self-service surface of the registry (V5-C: Business -> Settings -> Website & Domains). Same switch as the admin surface (PROVIDER_DOMAINS_ENABLED, code default OFF).
 * Every call is authorised per organisation with the MANAGE_STAFF permission read now from the relationship registry. A site or binding of another organisation, a revoked
 * member and an unknown id all answer the same 404, so ids cannot be probed. Certificate issuance, probes, suspension, quarantine and transfer approval stay with platform staff.
 */
@ApiTags('provider-domains')
@UseGuards(ProviderDomainsGuard)
@Controller('provider/website')
export class ProviderDomainsSelfController {
  constructor(
    private readonly svc: ProviderDomainsService,
    @Inject(ProviderDomainsRepoToken) private readonly repo: RegistryRepo,
    private readonly prisma: PrismaService,
    private readonly identity: IdentitySupport,
  ) {}

  private async actorFor(u: AuthUser, organizationId: string): Promise<Actor> {
    if (!organizationId || !(await this.identity.authorize(this.prisma, u.sub, 'MANAGE_STAFF', { organizationId })).allowed) throw notFound('SITE_NOT_FOUND', 'Site not found');
    return { sub: u.sub, organizationIds: [organizationId], ops: false };
  }
  private async siteActor(u: AuthUser, siteId: string): Promise<Actor> {
    const s = await this.repo.getSite(siteId);
    if (!s) throw notFound('SITE_NOT_FOUND', 'Site not found');
    return this.actorFor(u, s.organizationId);
  }
  private async bindingActor(u: AuthUser, bindingId: string): Promise<Actor> {
    const b = await this.repo.getBinding(bindingId);
    if (!b) throw notFound('BINDING_NOT_FOUND', 'Binding not found');
    return this.siteActor(u, b.siteId);
  }
  private async whole(a: Actor, siteId: string) { const r = await this.svc.listForSite(a, siteId); return { site: siteView(r.site), bindings: r.bindings.map(bindingView) }; }

  @Get('sites') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Sites of one organisation with their domains' })
  async sites(@CurrentUser() u: AuthUser, @Query('organizationId') organizationId: string) {
    const a = await this.actorFor(u, str(organizationId));
    const sites = await this.repo.listSitesByOrganization(a.organizationIds[0]!);
    return { sites: await Promise.all(sites.map((s) => this.whole(a, s.siteId))) };
  }
  @Post('sites') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Provision the unpublished included site (idempotent per organisation and slug)' })
  async provision(@CurrentUser() u: AuthUser, @Body() b: B) {
    const a = await this.actorFor(u, str(b.organizationId));
    const r = await wrap(this.svc.provisionSite(a, { organizationId: str(b.organizationId), market: str(b.market) || 'EG', branchId: str(b.branchId) || null, slug: str(b.slug) }));
    return { site: siteView(r.site), binding: bindingView(r.binding) };
  }
  @Get('sites/:siteId') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'One site with its domains' })
  async site(@CurrentUser() u: AuthUser, @Param('siteId') id: string) { return wrap(this.whole(await this.siteActor(u, id), id)); }
  @Get('sites/:siteId/audit') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Audit of the site and its domains' })
  async audit(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Query('limit') limit?: string) { return wrap(this.svc.auditFor(await this.siteActor(u, id), id, Number(limit) || 50)); }
  @Get('sites/:siteId/alternates') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Deterministic alternates when a slug is taken' })
  async alternates(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Query('slug') slug: string) { const s = await this.repo.getSite(id); await this.siteActor(u, id); return { alternates: await this.svc.alternates(str(slug), s!.market) }; }
  @Post('sites/:siteId/slug') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Rename the included slug (old slug quarantined for the same site)' })
  async rename(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Body() b: B) { const a = await this.siteActor(u, id); await wrap(this.svc.renameSlug(a, id, str(b.slug))); return this.whole(a, id); }
  @Post('sites/:siteId/publication') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Publish or unpublish. Suspension is platform-only' })
  async publication(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Body() b: B) {
    const p = str(b.publication).toUpperCase();
    if (!['UNPUBLISHED', 'PUBLISHED', 'WITHDRAWN'].includes(p)) throw badRequest('PUBLICATION_INVALID', 'publication');
    const a = await this.siteActor(u, id); await wrap(this.svc.setPublication(a, id, p as never)); return this.whole(a, id);
  }
  @Post('sites/:siteId/domains') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Connect an existing domain: returns the exact TXT challenge and routing records' })
  async connect(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Body() b: B) { return wrap(this.svc.connectHost(await this.siteActor(u, id), id, str(b.host))); }
  @Post('sites/:siteId/primary') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Select the primary domain (must be active)' })
  async primary(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Body() b: B) { const a = await this.siteActor(u, id); await wrap(this.svc.setPrimary(a, id, str(b.bindingId))); return this.whole(a, id); }
  @Post('sites/:siteId/transfer-requests') @HttpCode(202) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Ask platform staff to review moving a hostname to this site (recorded in the audit; nothing moves until staff approve and fresh proof is given)' })
  async requestTransfer(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Body() b: B) {
    const a = await this.siteActor(u, id); const host = str(b.host).toLowerCase().slice(0, 253);
    if (!host) throw badRequest('HOST_INVALID', 'host');
    await this.repo.addAudit({ siteId: id, host, event: 'TRANSFER_REQUESTED', actor: a.sub, detail: { note: str(b.note).slice(0, 500) } });
    return { requested: true, host };
  }
  @Get('domains/:bindingId/instructions') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Current challenge and routing instructions' })
  async instructions(@CurrentUser() u: AuthUser, @Param('bindingId') id: string) { return wrap(this.svc.instructionsFor(await this.bindingActor(u, id), id)); }
  @Post('domains/:bindingId/check-proof') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Look for the TXT proof now' })
  async proof(@CurrentUser() u: AuthUser, @Param('bindingId') id: string) { const r = await wrap(this.svc.checkProof(await this.bindingActor(u, id), id)); return { proof: r.proof, binding: bindingView(r.binding) }; }
  @Post('domains/:bindingId/check-routing') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Compare expected and observed routing records now' })
  async routing(@CurrentUser() u: AuthUser, @Param('bindingId') id: string) { const r = await wrap(this.svc.checkRouting(await this.bindingActor(u, id), id)); return { verdict: r.verdict, binding: bindingView(r.binding) }; }
  @Post('domains/:bindingId/activate') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Explicitly activate a ready domain' })
  async activate(@CurrentUser() u: AuthUser, @Param('bindingId') id: string) { const r = await wrap(this.svc.activate(await this.bindingActor(u, id), id)); return { binding: bindingView(r.binding) }; }
  @Post('domains/:bindingId/detach') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Detach a domain (releases the hostname; the included subdomain keeps serving)' })
  async detach(@CurrentUser() u: AuthUser, @Param('bindingId') id: string) { const r = await wrap(this.svc.detach(await this.bindingActor(u, id), id)); return { binding: bindingView(r.binding) }; }
  @Post('domains/:bindingId/resume') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Resume a suspended domain: restarts at proof, never re-points without fresh verification' })
  async resume(@CurrentUser() u: AuthUser, @Param('bindingId') id: string) { return bindingView(await wrap(this.svc.resume(await this.bindingActor(u, id), id))); }
}
