import { Body, CanActivate, Controller, Get, HttpCode, Injectable, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '@kiorly/platform/common/auth';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '@kiorly/platform/common/errors';
import { providerSitesOn, PROVIDER_SITES_VAR } from '../provider-sites.config';
import { SitesError } from '../provider-sites.service';
import { PRODUCTS, type ProductKey } from '../site-model';
import { MyWebsiteService } from './my-website.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
type B = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const int = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) ? v : Number.NaN);

/** Same switch as the engine: PROVIDER_SITES_ENABLED, code default OFF. It never bypasses a launch-locked gate. */
@Injectable()
export class MyWebsiteGuard implements CanActivate {
  canActivate(): boolean {
    if (!providerSitesOn()) throw forbidden('FEATURE_DISABLED', 'Provider websites are not enabled in this environment', { key: PROVIDER_SITES_VAR });
    return true;
  }
}

/** Engine errors to HTTP. A missing site and a site of another organisation answer the same 404. */
export function mapSitesError(e: unknown): never {
  if (!(e instanceof SitesError)) throw e;
  const x = { code: e.code, ...(e.detail ?? {}) };
  switch (e.code) {
    case 'SITE_NOT_FOUND': case 'REVISION_NOT_FOUND': case 'PREVIEW_INVALID': throw notFound(e.code, e.message);
    case 'FORBIDDEN': case 'PERMISSION_REVOKED': case 'SELF_APPROVAL': case 'SITE_SUSPENDED': throw forbidden(e.code, e.message, x);
    case 'VERSION_CONFLICT': case 'OPEN_DRAFT_EXISTS': case 'REVISION_NOT_OPEN': case 'BAD_STATE': case 'NO_OPEN_DRAFT': case 'PUBLISH_KEY_REUSED': case 'NEEDS_REVIEW': case 'NOT_ROLLBACKABLE': case 'NOTHING_LIVE': case 'HASH_MISMATCH': throw conflict(e.code, e.message, x);
    case 'PUBLISH_BLOCKED': case 'UNSUPPORTED': case 'REGISTRY_PENDING': throw unprocessable(e.code, e.message, x);
    default: throw badRequest(e.code, e.message, x);
  }
}
const wrap = async <T>(p: Promise<T>): Promise<T> => { try { return await p; } catch (e) { return mapSitesError(e); } };

/**
 * V6-C: the provider's "My Website" workspace API (Business app -> My Website). Every call builds the actor from membership read NOW (owner right or a role grant), the engine
 * reads it again before any protected write and once more right before a publish commits, so a revoked role stops a publish in flight. Platform ops have no route here.
 */
@ApiTags('provider-sites')
@UseGuards(MyWebsiteGuard)
@Controller('provider/my-website')
export class MyWebsiteController {
  constructor(private readonly svc: MyWebsiteService) {}
  private async ctx(u: AuthUser, siteId: string) { return wrap(this.svc.actorFor(u.sub, siteId)); }

  @Get('sites') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Sites of one organisation that you may open, with your roles' })
  async sites(@CurrentUser() u: AuthUser, @Query('organizationId') organizationId: string) { return { sites: await wrap(this.svc.sitesFor(u.sub, str(organizationId))) }; }
  @Get('preview') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Render data of an authorised preview link (viewer-bound, short-lived)' })
  async preview(@CurrentUser() u: AuthUser, @Query('t') t: string) { return wrap(this.svc.previewProjection(u.sub, str(t))); }

  @Get('sites/:siteId') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Overview: publication state, URL, blockers, draft changes, health' })
  async overview(@CurrentUser() u: AuthUser, @Param('siteId') id: string) { const { actor } = await this.ctx(u, id); return wrap(this.svc.overview(actor, id)); }
  @Get('sites/:siteId/appearance') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Approved templates, palettes, fonts and the current theme' })
  async appearance(@CurrentUser() u: AuthUser, @Param('siteId') id: string) { const { actor } = await this.ctx(u, id); return wrap(this.svc.appearance(actor, id)); }

  @Get('sites/:siteId/offerings') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Offerings of one service that are eligible for public display' })
  async offerings(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Query('product') product: string) {
    const p = str(product).toUpperCase(); if (!(PRODUCTS as readonly string[]).includes(p)) throw badRequest('UNKNOWN_PRODUCT', 'product');
    const { actor } = await this.ctx(u, id); return wrap(this.svc.offerings(actor, id, p as ProductKey));
  }
  @Get('sites/:siteId/draft') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'The open draft with its model, or null' })
  async draft(@CurrentUser() u: AuthUser, @Param('siteId') id: string) { const { actor } = await this.ctx(u, id); return { draft: await wrap(this.svc.draft(actor, id)) }; }
  @Post('sites/:siteId/draft') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Open (or return) the draft; a product starts it from a preset with verified profile data' })
  async open(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Body() b: B) {
    const product = str(b.product).toUpperCase();
    if (product && !(PRODUCTS as readonly string[]).includes(product)) throw badRequest('UNKNOWN_PRODUCT', 'product');
    const { actor } = await this.ctx(u, id); return wrap(this.svc.openDraft(actor, id, (product || undefined) as ProductKey | undefined));
  }
  @Post('sites/:siteId/draft/edit') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Apply typed edit operations under an optimistic version (no raw markup, no scripts)' })
  async edit(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Body() b: B) { const { actor } = await this.ctx(u, id); return wrap(this.svc.edit(actor, id, { revisionId: str(b.revisionId), expectedVersion: int(b.expectedVersion), ops: b.ops })); }
  @Post('sites/:siteId/draft/discard') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Discard the open draft' })
  async discard(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Body() b: B) { const { actor } = await this.ctx(u, id); return wrap(this.svc.discard(actor, id, { revisionId: str(b.revisionId), expectedVersion: int(b.expectedVersion) })); }
  @Post('sites/:siteId/draft/submit') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Hand the draft to a reviewer' })
  async submit(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Body() b: B) { const { actor } = await this.ctx(u, id); return wrap(this.svc.submit(actor, id, { revisionId: str(b.revisionId), expectedVersion: int(b.expectedVersion), note: str(b.note) || undefined })); }
  @Post('sites/:siteId/draft/review') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Approve or reject a submitted draft' })
  async review(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Body() b: B) {
    const decision = str(b.decision).toUpperCase(); if (decision !== 'APPROVE' && decision !== 'REJECT') throw badRequest('DECISION_INVALID', 'decision');
    const { actor } = await this.ctx(u, id); return wrap(this.svc.review(actor, id, { revisionId: str(b.revisionId), expectedVersion: int(b.expectedVersion), decision, note: str(b.note) || undefined }));
  }
  @Get('sites/:siteId/compare') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Change comparison against the live revision or a numbered revision' })
  async compare(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Query('revisionId') revisionId: string, @Query('against') against?: string) {
    const { actor } = await this.ctx(u, id); const n = against ? Number(against) : undefined;
    return { changes: await wrap(this.svc.compare(actor, id, str(revisionId), n !== undefined && Number.isInteger(n) ? n : undefined)) };
  }
  @Get('sites/:siteId/readiness') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Exact blockers with fix links, without changing anything' })
  async readiness(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Query('revisionId') revisionId: string) { const { actor } = await this.ctx(u, id); return wrap(this.svc.readiness(actor, id, str(revisionId))); }
  @Post('sites/:siteId/preview-links') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Preview link restricted to one authorised viewer and a short expiry' })
  async previewLink(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Body() b: B) { const { actor } = await this.ctx(u, id); return wrap(this.svc.issuePreview(actor, id, { revisionId: str(b.revisionId), viewerSub: str(b.viewerSub) || undefined, ttlSeconds: Number(b.ttlSeconds) || undefined })); }
  @Post('sites/:siteId/publish') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Publish a revision (idempotent per publishKey)' })
  async publish(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Body() b: B) { const { actor } = await this.ctx(u, id); return wrap(this.svc.publish(actor, id, { revisionId: str(b.revisionId), publishKey: str(b.publishKey) })); }
  @Post('sites/:siteId/schedule') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Scheduled publish: declared unsupported in this version' })
  async schedule(@CurrentUser() u: AuthUser, @Param('siteId') id: string) { const { actor } = await this.ctx(u, id); return wrap(this.svc.schedule(actor, id)); }
  @Get('sites/:siteId/history') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Release history and audit events' })
  async history(@CurrentUser() u: AuthUser, @Param('siteId') id: string) { const { actor } = await this.ctx(u, id); return wrap(this.svc.history(actor, id)); }
  @Post('sites/:siteId/rollback') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Restore the presentation of a published revision (entitlements, licences and media consent are re-checked)' })
  async rollback(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Body() b: B) { const { actor } = await this.ctx(u, id); return wrap(this.svc.rollback(actor, id, { toNumber: int(b.toNumber), publishKey: str(b.publishKey) })); }
  @Post('sites/:siteId/unpublish') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Take the site offline: public content, caches, sitemap and assets are invalidated' })
  async unpublish(@CurrentUser() u: AuthUser, @Param('siteId') id: string) { const { actor } = await this.ctx(u, id); return wrap(this.svc.unpublish(actor, id)); }

  @Get('sites/:siteId/access') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Role grants and the review policy (owners see all grants)' })
  async access(@CurrentUser() u: AuthUser, @Param('siteId') id: string) { const { actor } = await this.ctx(u, id); return wrap(this.svc.listAccess(actor, id)); }
  @Post('sites/:siteId/access/grant') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Grant author, reviewer, publisher, branch manager or billing roles to an organisation member' })
  async grant(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Body() b: B) { const { actor } = await this.ctx(u, id); return wrap(this.svc.grant(actor, id, { sub: str(b.sub), roles: Array.isArray(b.roles) ? (b.roles as string[]) : undefined, preset: str(b.preset) || undefined, branchIds: Array.isArray(b.branchIds) ? (b.branchIds as string[]) : undefined })); }
  @Post('sites/:siteId/access/revoke') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Revoke every website role of a member' })
  async revoke(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Body() b: B) { const { actor } = await this.ctx(u, id); return wrap(this.svc.revoke(actor, id, str(b.sub))); }
  @Post('sites/:siteId/policy') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Turn separation of duties on or off (off is the small-practice default)' })
  async policy(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Body() b: B) { const { actor } = await this.ctx(u, id); return wrap(this.svc.setPolicy(actor, id, { separationOfDuties: b.separationOfDuties === true })); }

  @Post('sites/:siteId/launch') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Start the five-step quick launch (timing capture starts)' })
  async launchStart(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Body() b: B) {
    const product = str(b.product).toUpperCase(); if (!(PRODUCTS as readonly string[]).includes(product)) throw badRequest('UNKNOWN_PRODUCT', 'product');
    const { actor } = await this.ctx(u, id); return wrap(this.svc.launchStart(actor, id, { product: product as ProductKey, cohort: str(b.cohort) || undefined }));
  }
  @Get('sites/:siteId/launch') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Quick-launch timing reports and summary' })
  async launchRuns(@CurrentUser() u: AuthUser, @Param('siteId') id: string) { const { actor } = await this.ctx(u, id); return wrap(this.svc.launchRuns(actor, id)); }
  @Get('sites/:siteId/launch/:runId') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'One quick-launch run' })
  async launchGet(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Param('runId') runId: string) { const { actor } = await this.ctx(u, id); return wrap(this.svc.launchGet(actor, id, runId)); }
  @Post('sites/:siteId/launch/:runId/step') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Complete the current step: PRESET, BRAND, OFFERINGS, URL, PREVIEW_PUBLISH' })
  async launchStep(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Param('runId') runId: string, @Body() b: B) { const { actor } = await this.ctx(u, id); return wrap(this.svc.launchStep(actor, id, runId, { step: str(b.step), input: typeof b.input === 'object' && b.input !== null && !Array.isArray(b.input) ? (b.input as B) : {} })); }
  @Post('sites/:siteId/launch/:runId/assist') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Record that help was needed on the current step' })
  async launchAssist(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Param('runId') runId: string, @Body() b: B) { const { actor } = await this.ctx(u, id); return wrap(this.svc.launchAssist(actor, id, runId, str(b.note) || undefined)); }
  @Post('sites/:siteId/launch/:runId/abandon') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Close a quick-launch run without publishing' })
  async launchAbandon(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Param('runId') runId: string) { const { actor } = await this.ctx(u, id); return wrap(this.svc.launchAbandon(actor, id, runId)); }
}
