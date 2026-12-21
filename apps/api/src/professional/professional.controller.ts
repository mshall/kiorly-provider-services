import { SVC, type ServiceHandles } from '@kiorly/platform/common/ports/service-handles';
import { Body, Controller, Delete, Get, Param, Post, Put, Query, Req, UseGuards, Inject } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, OpsOnly, Public, StepUp, type AuthUser } from '@kiorly/platform/common/auth';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { newId } from '@kiorly/platform/common/ids';
import { ProductKeyGuard, RequiresFlag } from '@kiorly/platform/control-plane/control-plane-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ProfessionalAccessService } from './access.service';
import { ProfessionalCalendarService } from './calendar.service';
import { ProfessionalFinanceService } from './finance.service';
import * as D from './professional.dto';
import { ExternalCalendarService } from './external-calendar.service';
import { ProfessionalInboxService } from './inbox.service';
import { ProfessionalOrganizationService } from './organization.service';
import { ProfessionalProfileService } from './profile.service';
import { ProfessionalWorkspaceService } from './workspace.service';

export const PROFESSIONAL_WORKSPACE_FLAG = 'kiorly.professional_workspace';
export const PROFESSIONAL_PROFILES_FLAG = 'kiorly.professional_profiles';
const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
const date = (v: string | undefined, fallback: number) => {
  const d = v ? new Date(v) : new Date(fallback);
  if (Number.isNaN(d.getTime())) throw badRequest('INVALID_DATE', 'Dates must be ISO 8601');
  return d;
};
const range = (from?: string, to?: string) => {
  const a = date(from, Date.now());
  return { from: a, to: date(to, a.getTime() + 14 * 86_400_000) };
};

/** The signed-in practitioner's own space. The subject comes from the token; no route takes a practitioner id. */
@ApiTags('professional')
@Controller('professional/me')
@RequiresFlag(PROFESSIONAL_WORKSPACE_FLAG)
export class ProfessionalSelfController {
  constructor(private readonly access: ProfessionalAccessService, private readonly workspace: ProfessionalWorkspaceService, private readonly calendar: ProfessionalCalendarService,
    private readonly finance: ProfessionalFinanceService, private readonly profiles: ProfessionalProfileService, private readonly inbox: ProfessionalInboxService, private readonly external: ExternalCalendarService) {}

  @Get('roles') @ApiOperation({ summary: 'Modes this account can switch between; choosing one grants nothing' }) @ApiOkResponse(OBJ)
  async roles(@CurrentUser() u: AuthUser) { return { roles: await this.inbox.roles(u.sub) }; }

  @Get('memberships') @ApiOperation({ summary: 'Own memberships, employments and contracts' }) @ApiOkResponse(OBJ)
  async memberships(@CurrentUser() u: AuthUser) { return { memberships: await this.inbox.memberships(u.sub) }; }

  @Get('notifications') @ApiOperation({ summary: 'Tasks and product notices with read state' }) @ApiOkResponse(OBJ)
  async notifications(@CurrentUser() u: AuthUser) { return this.inbox.notifications(await this.access.practitionerOf(u.sub)); }

  @Post('notifications/read') @ApiOperation({ summary: 'Mark notifications as seen' }) @ApiOkResponse(OBJ)
  async markRead(@CurrentUser() u: AuthUser, @Body() body: D.NoticeReadDto) { return this.inbox.markRead(u.sub, body.ids); }

  @Get('external-calendars') @ApiOperation({ summary: 'External calendar connections (mock provider only)' }) @ApiOkResponse(OBJ)
  async externalCalendars(@CurrentUser() u: AuthUser) { return { calendars: await this.external.list((await this.access.practitionerOf(u.sub)).id) }; }

  @Post('external-calendars') @ApiOperation({ summary: 'Connect a mock external calendar and import its busy time' }) @ApiOkResponse(OBJ)
  async connect(@CurrentUser() u: AuthUser, @Body() body: D.ExternalCalendarDto) { return this.external.connect((await this.access.practitionerOf(u.sub)).id, body, u.sub); }

  @Post('external-calendars/:id/sync') @ApiOperation({ summary: 'Import again' }) @ApiOkResponse(OBJ)
  async syncExternal(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.external.sync((await this.access.practitionerOf(u.sub)).id, id); }

  @Delete('external-calendars/:id') @ApiOperation({ summary: 'Disconnect and remove the imported busy time' }) @ApiOkResponse(OBJ)
  async disconnect(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.external.disconnect((await this.access.practitionerOf(u.sub)).id, id); }

  @Get('home') @ApiOperation({ summary: 'Professional home: relationships, upcoming commitments, tasks, money totals' }) @ApiOkResponse(OBJ)
  async home(@CurrentUser() u: AuthUser) { return this.workspace.home(await this.access.practitionerOf(u.sub)); }

  @Get('tasks') @ApiOperation({ summary: 'Task inbox, derived from the source records' }) @ApiOkResponse(OBJ)
  async tasks(@CurrentUser() u: AuthUser) { return { tasks: await this.workspace.tasks(await this.access.practitionerOf(u.sub)) }; }

  @Get('surgeon') @ApiOperation({ summary: 'Surgeon workspace: sites, privileges, assigned cases, surgical reservations' }) @ApiOkResponse(OBJ)
  async surgeon(@CurrentUser() u: AuthUser) { return this.workspace.surgeon(await this.access.practitionerOf(u.sub)); }

  @Get('calendar') @ApiOperation({ summary: 'Own calendar: commitments, working hours, free/busy and conflicts' }) @ApiOkResponse(OBJ)
  async myCalendar(@CurrentUser() u: AuthUser, @Query('from') from?: string, @Query('to') to?: string) {
    const p = await this.access.practitionerOf(u.sub);
    const w = range(from, to);
    const [availability, entries, hours, conflicts] = await Promise.all([this.calendar.availability(p.id, w.from, w.to), this.calendar.entries(p.id, w.from, w.to), this.calendar.workingHours(p.id), this.calendar.conflicts(p.id)]);
    return { availability, entries, hours, conflicts };
  }

  @Put('calendar/hours') @ApiOperation({ summary: 'Replace working hours' }) @ApiOkResponse(OBJ)
  async hours(@CurrentUser() u: AuthUser, @Body() body: D.WorkingHoursDto) { return { hours: await this.calendar.setWorkingHours((await this.access.practitionerOf(u.sub)).id, body.hours) }; }

  @Post('calendar/blocks') @ApiOperation({ summary: 'Block personal time (shown to others as busy only)' }) @ApiOkResponse(OBJ)
  async block(@CurrentUser() u: AuthUser, @Body() body: D.BlockDto) {
    const p = await this.access.practitionerOf(u.sub);
    const r = await this.calendar.hold({ practitionerId: p.id, source: 'PERSONAL', sourceRef: newId('blk'), category: 'PERSONAL_BLOCK', startsAt: new Date(body.startsAt), endsAt: new Date(body.endsAt), title: body.title, confirmed: true, actor: u.sub });
    return r.entry;
  }

  @Delete('calendar/blocks/:id') @ApiOperation({ summary: 'Remove an own personal block' }) @ApiOkResponse(OBJ)
  async unblock(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const p = await this.access.practitionerOf(u.sub);
    const entry = (await this.calendar.entries(p.id, new Date(0), new Date('2100-01-01'))).find((e) => e.id === id && e.source === 'PERSONAL');
    if (!entry) throw notFound('COMMITMENT_NOT_FOUND', 'No personal block with this id');
    return this.calendar.cancel(entry.source, entry.sourceRef);
  }

  @Get('finance') @ApiOperation({ summary: 'Own professional money across organisations (never organisation revenue)' }) @ApiOkResponse(OBJ)
  async money(@CurrentUser() u: AuthUser) { return this.finance.personal((await this.access.practitionerOf(u.sub)).id); }

  @Get('profile') @ApiOperation({ summary: 'Own public profile settings' }) @ApiOkResponse(OBJ)
  async myProfile(@CurrentUser() u: AuthUser) {
    const p = await this.access.practitionerOf(u.sub);
    return { practitionerId: p.id, verified: p.status === 'VERIFIED', profile: await this.profiles.own(p.id) };
  }

  @Put('profile') @ApiOperation({ summary: 'Choose what the public profile shows and publish it' }) @ApiOkResponse(OBJ)
  async saveProfile(@CurrentUser() u: AuthUser, @Body() body: D.ProfileDto) {
    const p = await this.access.practitionerOf(u.sub);
    if (body.published && p.status !== 'VERIFIED') throw forbidden('PRACTITIONER_NOT_VERIFIED', 'Only a verified professional can publish a profile');
    return this.profiles.save(p.id, body);
  }
}

/** An organisation's own workspace. Access is per facility; holding a role elsewhere gives nothing here. */
@ApiTags('professional')
@Controller('professional/organizations')
@RequiresFlag(PROFESSIONAL_WORKSPACE_FLAG)
export class ProfessionalOrganizationController {
  constructor(private readonly access: ProfessionalAccessService, private readonly workspace: ProfessionalWorkspaceService, private readonly calendar: ProfessionalCalendarService, private readonly finance: ProfessionalFinanceService, private readonly organizations: ProfessionalOrganizationService, @Inject(SVC.feedback) private readonly feedback: ServiceHandles['feedback']) {}

  @Get() @ApiOperation({ summary: 'Facilities this account may open' }) @ApiOkResponse(OBJ)
  async mine(@CurrentUser() u: AuthUser) { return { orgRefs: await this.access.facilitiesOf(u.sub), organizations: await this.organizations.mine(u.sub) }; }

  @Get('legal/:organizationId') @ApiOperation({ summary: 'Home of a legal organisation: facilities, products, members, partners, contracts, credentials, integrations, exceptions' }) @ApiOkResponse(OBJ)
  legal(@CurrentUser() u: AuthUser, @Param('organizationId') id: string) { return this.organizations.home(u.sub, id); }

  @Get('reviews/:type/:ref') @ApiOperation({ summary: 'Reviews received by a hospital or travel agency, for its own members' }) @ApiOkResponse(OBJ)
  async reviews(@CurrentUser() u: AuthUser, @Param('type') type: string, @Param('ref') ref: string) { await this.organizations.mayAnswer(u.sub, type, ref); return this.feedback.receivedFor(type, ref); }

  @Put('reviews/:type/:ref/:id/reply') @ApiOperation({ summary: 'Public reply to a review (editable; 422 REPLY_NEEDS_REPHRASE)' }) @ApiOkResponse(OBJ)
  async reply(@CurrentUser() u: AuthUser, @Param('type') type: string, @Param('ref') ref: string, @Param('id') id: string, @Body() body: D.ReviewReplyDto) { await this.organizations.mayAnswer(u.sub, type, ref); return this.feedback.replyFor(type, ref, id, body.text, u.sub); }

  @Get(':facilityRef/scheduling') @ApiOperation({ summary: 'Opening hours, resource capacities and on-call limits' }) @ApiOkResponse(OBJ)
  async rules(@CurrentUser() u: AuthUser, @Param('facilityRef') f: string) { await this.organizations.facility(u.sub, f); return this.calendar.facilityRules(f); }

  @Put(':facilityRef/scheduling') @ApiOperation({ summary: 'Set opening hours, resource capacities and on-call limits (only the parts sent are replaced)' }) @ApiOkResponse(OBJ)
  async setRules(@CurrentUser() u: AuthUser, @Param('facilityRef') f: string, @Body() body: D.FacilityRulesDto) { await this.organizations.facility(u.sub, f); return this.calendar.setFacilityRules(f, body); }

  @Get(':facilityRef') @ApiOperation({ summary: 'Organization home' }) @ApiOkResponse(OBJ)
  async organization(@CurrentUser() u: AuthUser, @Param('facilityRef') f: string) { await this.access.assertFacility(u.sub, f); return this.workspace.organization(f); }

  @Get(':facilityRef/finance') @ApiOperation({ summary: "This organisation's professional payments (separate financial grant)" }) @ApiOkResponse(OBJ)
  async orgFinance(@CurrentUser() u: AuthUser, @Param('facilityRef') f: string) { await this.access.assertFacility(u.sub, f); await this.finance.assertFinanceGrant(u.sub, f); return this.finance.organization(f); }

  @Get(':facilityRef/practitioners/:practitionerId/availability') @ApiOperation({ summary: 'Free/busy of an affiliated practitioner: windows and status only' }) @ApiOkResponse(OBJ)
  async availability(@CurrentUser() u: AuthUser, @Param('facilityRef') f: string, @Param('practitionerId') p: string, @Query('from') from?: string, @Query('to') to?: string) {
    await this.access.assertFacility(u.sub, f);
    await this.access.assertAffiliated(f, p);
    const w = range(from, to);
    return { segments: await this.calendar.availability(p, w.from, w.to, f) };
  }

  @Post(':facilityRef/holds') @ApiOperation({ summary: 'Atomic hold on an affiliated practitioner (idempotent per reference; same reference reschedules)' }) @ApiOkResponse(OBJ)
  async hold(@CurrentUser() u: AuthUser, @Param('facilityRef') f: string, @Body() b: D.PractitionerHoldDto) {
    await this.access.assertFacility(u.sub, f);
    await this.access.assertAffiliated(f, b.practitionerId);
    const { entry, warnings } = await this.calendar.hold({ practitionerId: b.practitionerId, source: 'HOSPITAL', sourceRef: `${f}:${b.reference}`, category: b.category, orgRef: f, facilityId: f, resourceKey: b.resourceKey, startsAt: new Date(b.startsAt), endsAt: new Date(b.endsAt), prepMin: b.prepMin, recoveryMin: b.recoveryMin, holdTtlSeconds: b.holdTtlSeconds, respectHours: true, actor: u.sub });
    return { reference: b.reference, state: entry.state, holdExpiresAt: entry.holdExpiresAt, warnings };
  }

  @Post(':facilityRef/holds/:reference/confirm') @ApiOperation({ summary: 'Confirm a hold' }) @ApiOkResponse(OBJ)
  async confirm(@CurrentUser() u: AuthUser, @Param('facilityRef') f: string, @Param('reference') reference: string) {
    await this.access.assertFacility(u.sub, f);
    const e = await this.calendar.confirm('HOSPITAL', `${f}:${reference}`);
    return { reference, state: e.state };
  }

  @Delete(':facilityRef/holds/:reference') @ApiOperation({ summary: 'Cancel a hold or commitment' }) @ApiOkResponse(OBJ)
  async cancel(@CurrentUser() u: AuthUser, @Param('facilityRef') f: string, @Param('reference') reference: string) {
    await this.access.assertFacility(u.sub, f);
    return this.calendar.cancel('HOSPITAL', `${f}:${reference}`);
  }
}

/** Products reserve practitioner time server to server (product-key HMAC). A product acts only for records operations linked to it. */
@ApiTags('professional')
@Controller('professional/product')
@RequiresFlag(PROFESSIONAL_WORKSPACE_FLAG)
export class ProfessionalProductController {
  constructor(private readonly access: ProfessionalAccessService, private readonly calendar: ProfessionalCalendarService, private readonly prisma: PrismaService, private readonly finance: ProfessionalFinanceService) {}

  /** The signing key decides which sources a caller may write as. */
  private source(product: string, source: string) {
    const allowed: Record<string, string[]> = { 'kiorly-clinic': ['CLINIC', 'NURSE', 'TELEMEDICINE', 'HOSPITAL'], 'kiorly-dental': ['DENTAL'], 'kiorly-nurse': ['NURSE'] };
    if (!allowed[product]?.includes(source)) throw forbidden('SOURCE_NOT_ALLOWED', 'This product cannot write that source');
    return source;
  }

  private async link(product: string, source: string, orgRef: string, practitionerRef: string) {
    const l = await this.access.linked(this.source(product, source), orgRef, practitionerRef);
    await this.prisma.professionalLink.update({ where: { id: l.id }, data: { lastSyncAt: new Date() } });
    return l;
  }

  private request(b: D.ProductBookingDto, practitionerId: string, product: string) {
    return { practitionerId, source: b.source, sourceRef: `${b.orgRef}:${b.reference}`, category: b.category, orgRef: b.orgRef, startsAt: new Date(b.startsAt), endsAt: new Date(b.endsAt), prepMin: b.prepMin, recoveryMin: b.recoveryMin, holdTtlSeconds: b.holdTtlSeconds, actor: `product:${product}` };
  }

  @Public() @UseGuards(ProductKeyGuard) @Post('holds') @ApiOperation({ summary: 'Atomic hold; the same reference with new times reschedules' }) @ApiOkResponse(OBJ)
  async hold(@Req() req: { product: string }, @Body() b: D.ProductBookingDto) {
    const l = await this.link(req.product, b.source, b.orgRef, b.practitionerRef);
    const { entry, warnings } = await this.calendar.hold(this.request(b, l.practitionerId, req.product));
    return { reference: b.reference, state: entry.state, holdExpiresAt: entry.holdExpiresAt, warnings };
  }

  @Public() @UseGuards(ProductKeyGuard) @Post('records') @ApiOperation({ summary: 'Report a booking already made (offline reconcile); a collision is flagged, never dropped' }) @ApiOkResponse(OBJ)
  async record(@Req() req: { product: string }, @Body() b: D.ProductBookingDto) {
    const l = await this.link(req.product, b.source, b.orgRef, b.practitionerRef);
    const r = await this.calendar.record(this.request(b, l.practitionerId, req.product));
    return { reference: b.reference, state: r.entry.state, conflict: r.conflict };
  }

  @Public() @UseGuards(ProductKeyGuard) @Post('holds/confirm') @ApiOperation({ summary: 'Confirm a hold' }) @ApiOkResponse(OBJ)
  async confirm(@Req() req: { product: string }, @Body() b: D.ProductRefDto) {
    const e = await this.calendar.confirm(this.source(req.product, b.source), `${b.orgRef}:${b.reference}`);
    return { reference: b.reference, state: e.state };
  }

  @Public() @UseGuards(ProductKeyGuard) @Post('holds/cancel') @ApiOperation({ summary: 'Cancel (safe to repeat)' }) @ApiOkResponse(OBJ)
  cancel(@Req() req: { product: string }, @Body() b: D.ProductRefDto) { return this.calendar.cancel(this.source(req.product, b.source), `${b.orgRef}:${b.reference}`); }

  private sourceOf(product: string) { return product === 'kiorly-dental' ? 'DENTAL' : product === 'kiorly-nurse' ? 'NURSE' : 'CLINIC'; }

  @Public() @UseGuards(ProductKeyGuard) @Post('notices') @ApiOperation({ summary: 'Push or resolve a notification for a linked practitioner (idempotent per reference). No patient data in the text.' }) @ApiOkResponse(OBJ)
  async notice(@Req() req: { product: string }, @Body() b: D.ProductNoticeDto) {
    const l = await this.access.linked(this.source(req.product, b.source), b.orgRef, b.practitionerRef);
    const sourceRef = `${b.orgRef}:${b.reference}`;
    const data = { practitionerId: l.practitionerId, orgRef: b.orgRef, kind: b.kind, titleEn: b.titleEn, titleAr: b.titleAr, dueAt: b.dueAt ? new Date(b.dueAt) : null, resolvedAt: b.resolved ? new Date() : null };
    await this.prisma.professionalNotice.upsert({ where: { source_sourceRef: { source: b.source, sourceRef } }, create: { ...data, source: b.source, sourceRef }, update: data });
    return { reference: b.reference };
  }

  @Public() @UseGuards(ProductKeyGuard) @Post('earnings') @ApiOperation({ summary: "Report a practitioner's compensation from a product (immutable per reference; corrections are new adjustment rows)" }) @ApiOkResponse(OBJ)
  async earning(@Req() req: { product: string }, @Body() b: D.ProductEarningDto) {
    const l = await this.access.linked(this.source(req.product, b.source), b.orgRef, b.practitionerRef);
    await this.finance.recordEarning({ practitionerId: l.practitionerId, orgRef: b.orgRef, source: b.source, sourceRef: `${b.orgRef}:${b.reference}`, kind: b.kind as never, amountMinor: b.amountMinor, currency: b.currency, status: b.status as 'EXPECTED' | 'SETTLED', occurredAt: new Date(b.occurredAt) });
    return { reference: b.reference };
  }

  @Public() @UseGuards(ProductKeyGuard) @Post('availability') @ApiOperation({ summary: 'Free/busy of a linked practitioner: windows and status only' }) @ApiOkResponse(OBJ)
  async availability(@Req() req: { product: string }, @Body() b: D.ProductAvailabilityDto) {
    const source = this.sourceOf(req.product);
    const l = await this.access.linked(this.source(req.product, source), b.orgRef, b.practitionerRef);
    return { segments: await this.calendar.availability(l.practitionerId, new Date(b.from), new Date(b.to)) };
  }
}

@ApiTags('professional')
@Controller('professional/public')
@RequiresFlag(PROFESSIONAL_PROFILES_FLAG)
export class ProfessionalPublicController {
  constructor(private readonly profiles: ProfessionalProfileService) {}

  @Public() @Get('practitioners') @ApiOperation({ summary: 'Public directory: one result per verified practitioner' }) @ApiOkResponse(OBJ)
  search(@Query('market') market = 'EG', @Query('specialty') specialty?: string, @Query('q') text?: string) { return this.profiles.search({ market, specialty, text }); }

  @Public() @Get('practitioners/:id') @ApiOperation({ summary: 'Public practitioner profile with source-attributed reviews' }) @ApiOkResponse(OBJ)
  profile(@Param('id') id: string) { return this.profiles.publicProfile(id); }
}

@ApiTags('professional')
@Controller('professional/ops')
@RequiresFlag(PROFESSIONAL_WORKSPACE_FLAG)
export class ProfessionalOpsController {
  constructor(private readonly prisma: PrismaService, private readonly finance: ProfessionalFinanceService) {}

  private audit(u: AuthUser, action: string, resourceId: string, metadata: object) {
    return this.prisma.auditLog.create({ data: { actor: u.sub, action, resource: 'Professional', resourceId, metadata: metadata as never } });
  }

  @OpsOnly() @StepUp() @Post('links') @ApiOperation({ summary: "Confirm that a product record is this practitioner" }) @ApiOkResponse(OBJ)
  async link(@CurrentUser() u: AuthUser, @Body() b: D.LinkDto) {
    const p = await this.prisma.registryPractitioner.findUnique({ where: { id: b.practitionerId } });
    if (!p) throw notFound('REGISTRY_RECORD_NOT_FOUND', 'Practitioner not found');
    if (p.accountSub === u.sub) throw forbidden('LINK_SELF_APPROVAL', 'You cannot link your own professional record');
    const product = b.product; // write the Kiorly spelling; a row stored under the legacy one counts as the same link
    const exists = await this.prisma.professionalLink.findFirst({ where: { product: { in: [product] }, orgRef: b.orgRef ?? '', externalRef: b.externalRef } });
    if (exists) throw conflict('LINK_EXISTS', 'This product record is already linked');
    const row = await this.prisma.professionalLink.create({ data: { ...b, product, orgRef: b.orgRef ?? '', createdBy: u.sub } });
    await this.audit(u, 'professional.link_created', row.id, { practitionerId: b.practitionerId, product });
    return row;
  }

  @OpsOnly() @StepUp() @Delete('links/:id') @ApiOperation({ summary: 'Remove a link' }) @ApiOkResponse(OBJ)
  async unlink(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const r = await this.prisma.professionalLink.deleteMany({ where: { id } });
    await this.audit(u, 'professional.link_removed', id, {});
    return { removed: r.count };
  }

  @OpsOnly() @StepUp() @Post('finance-grants') @ApiOperation({ summary: "Grant or revoke sight of one organisation's professional payments" }) @ApiOkResponse(OBJ)
  async grant(@CurrentUser() u: AuthUser, @Body() b: D.FinanceGrantDto) {
    if (b.sub === u.sub) throw forbidden('GRANT_SELF_APPROVAL', 'You cannot grant yourself');
    await this.finance.grant(u.sub, b.sub, b.orgRef, b.active);
    await this.audit(u, 'professional.finance_grant', b.orgRef, { sub: b.sub, active: b.active });
    return { sub: b.sub, orgRef: b.orgRef, active: b.active };
  }
}
