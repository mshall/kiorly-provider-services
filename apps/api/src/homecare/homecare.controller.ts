import { SVC, type ServiceHandles } from '@kiorly/platform/common/ports/service-handles';
import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Inject } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { AuthUser, CurrentUser, OpsOnly, Public } from '@kiorly/platform/common/auth';
import { OkDto } from '@kiorly/platform/common/dto';
import { conflict } from '@kiorly/platform/common/errors';
import { BookingService } from '../booking/booking-public';
import { continuityIdFrom } from '@kiorly/platform/common/ports/growth.port';
import { ApiContinuityHeader, ContinuityHeader } from '@kiorly/platform/common/continuity-header';
import { CarePlanService } from './care-plan.service';
import { FamilyShareService } from './family-share.service';
import { SafetyService } from './safety.service';
import { CarePlanAvailabilityDto, CarePlanDto, EscalationLogDto, FamilyShareCreatedDto, FamilyShareDto, ProblemReportDto, PublicVisitStatusDto, SafetyAlertDto, SafetyAlertListDto, SafetyCardDto, SafetySummaryDto, SweepSafetyDto, UnsafeAbortDto } from './homecare.dto';
import { cfg } from '@kiorly/platform/common/config';
import { IsApiLocale } from '@kiorly/platform/common/locales';

class FamilyShareBody {
  @IsString() @MaxLength(80) contactName!: string;
  @IsString() @MaxLength(20) phone!: string;
  @IsOptional() @IsApiLocale() locale?: string;
  @IsBoolean() consentAttested!: boolean;
  @IsOptional() @IsBoolean() visitStatusSharingConsent?: boolean;
}
class ProblemBody {
  @IsIn(['SAFETY', 'CONDUCT', 'PROVIDER_NO_SHOW', 'BILLING', 'OTHER']) category!: string;
  @IsOptional() @IsString() @MaxLength(1000) body?: string;
}
class VisitPlanBody {
  @ApiProperty({ enum: ['ONE_TIME', 'WEEKS', 'MONTHLY', 'SESSIONS'] }) @IsIn(['ONE_TIME', 'WEEKS', 'MONTHLY', 'SESSIONS']) kind!: string;
  @ApiProperty({ example: '2027-01-02' }) @Matches(/^\d{4}-\d{2}-\d{2}$/) startDate!: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(3) weeks?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(7) visitsPerWeek?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(60) sessions?: number;
  @ApiPropertyOptional({ type: [Number] }) @IsOptional() @IsArray() @ArrayMaxSize(7) @IsInt({ each: true }) @Min(1, { each: true }) @Max(7, { each: true }) weekdays?: number[];
  @ApiPropertyOptional({ example: '10:00' }) @IsOptional() @Matches(/^([01]\d|2[0-3]):[0-5]\d$/) timeOfDay?: string;
}
class CarePlanBody {
  @IsString() providerId!: string;
  @ApiPropertyOptional({ description: 'Required for a home visit plan' }) @IsOptional() @IsString() addressId?: string;
  @IsOptional() @IsString() typeId?: string;
  @IsOptional() @IsString() preferredStartDate?: string;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string;
  @ApiPropertyOptional({ enum: ['HOME', 'IN_CLINIC'], description: 'Visit plans: IN_CLINIC for physiotherapy at the clinic (default HOME)' }) @IsOptional() @IsIn(['HOME', 'IN_CLINIC']) location?: 'HOME' | 'IN_CLINIC';
  @ApiPropertyOptional({ type: VisitPlanBody }) @IsOptional() @ValidateNested() @Type(() => VisitPlanBody) plan?: VisitPlanBody;
  @ApiPropertyOptional({ type: [String], description: 'Times picked from POST /care-plans/availability' }) @IsOptional() @IsArray() @ArrayMaxSize(60) @IsString({ each: true }) selectedStarts?: string[];
}
class CarePlanAvailabilityBody {
  @IsString() providerId!: string;
  @ApiPropertyOptional({ enum: ['HOME', 'IN_CLINIC'] }) @IsOptional() @IsIn(['HOME', 'IN_CLINIC']) location?: 'HOME' | 'IN_CLINIC';
  @ApiProperty({ type: VisitPlanBody }) @ValidateNested() @Type(() => VisitPlanBody) plan!: VisitPlanBody;
}
class NoteBody { @IsOptional() @IsString() @MaxLength(500) note?: string }

/** Patient-facing home-visit extras: family share (KXMHV07), safety card + report a problem (KXMHV09), care plans (KXMHV08, P3 draft). */
@ApiTags('home-visits')
@Controller()
export class HomeCareController {
  constructor(private readonly shares: FamilyShareService, private readonly booking: BookingService, @Inject(SVC.trust) private readonly trust: ServiceHandles['trust'], private readonly plans: CarePlanService) {}

  @ApiCreatedResponse({ type: FamilyShareCreatedDto })
  @Post('bookings/:id/family-shares') @ApiOperation({ summary: 'KXMHV07 share the visit status with a family contact by WhatsApp link (max 3; needs consentAttested + VISIT_STATUS_SHARING consent)' })
  addShare(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: FamilyShareBody) { return this.shares.create(u.sub, id, b); }
  @ApiOkResponse({ type: FamilyShareDto, isArray: true })
  @Get('bookings/:id/family-shares') listShares(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.shares.list(u.sub, id); }
  @ApiOkResponse({ type: OkDto })
  @Delete('bookings/:id/family-shares/:shareId') revokeShare(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('shareId') shareId: string) { return this.shares.revoke(u.sub, id, shareId); }

  @ApiOkResponse({ type: PublicVisitStatusDto })
  @Public() @Get('public/visit-status/:token') @ApiOperation({ summary: 'Family link (no login): visit status only. Never address, fee, phone or reasons' })
  publicStatus(@Param('token') token: string) { return this.shares.publicStatus(token); }
  @ApiOkResponse({ type: OkDto })
  @Public() @Post('public/visit-status/:token/stop') @HttpCode(200) @ApiOperation({ summary: 'Family contact stops the updates (STOP)' })
  stop(@Param('token') token: string) { return this.shares.stop(token); }

  @ApiOkResponse({ type: SafetyCardDto })
  @Get('bookings/:id/safety-card') @ApiOperation({ summary: 'KXMHV09 safety card: provider photo, name and badge before arrival, emergency number, report-a-problem' })
  async safetyCard(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const b = await this.booking.ownedBooking(u.sub, id);
    if (b.serviceLocation !== 'HOME') throw conflict('NOT_A_HOME_BOOKING', 'Safety card is for home visits');
    const p = await this.booking.providerOf(b);
    const prog = await this.booking.homeProgress(b, p);
    const raw: any = p?.raw ?? {};
    const a = prog.assignee;
    return {
      bookingId: b.id,
      provider: { displayName: a?.displayName ?? p?.nameEn ?? null, displayNameAr: a ? null : p?.nameAr ?? null, photoUrl: a?.photoUrl ?? raw.provider?.photoUrl ?? null, badge: a?.badge ?? null, profession: a?.profession ?? p?.profession ?? null, verified: p?.status === 'LIVE', register: p?.verificationRegister ?? null, agency: !!p?.assignsClinician },
      assignmentPending: prog.assignmentPending, emergencyNumber: '123',
      reportProblem: { slaMinutes: Math.round(cfg().homeComplaintSlaMinutes), endpoint: `/api/v1/bookings/${b.id}/report-problem` },
      familyShare: { max: cfg().familyShareMax, active: await this.shares.activeCount(b.id) },
    };
  }

  @ApiCreatedResponse({ type: ProblemReportDto })
  @Post('bookings/:id/report-problem') @ApiOperation({ summary: 'KXMHV09 report a problem during/after a home visit: routes to ops with a 1 h SLA (KXMOP05)' })
  async report(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: ProblemBody) {
    const bk = await this.booking.ownedBooking(u.sub, id);
    if (bk.serviceLocation !== 'HOME') throw conflict('NOT_A_HOME_BOOKING', 'Use /complaints for clinic visits');
    const c = await this.trust.complain(u.sub, { category: `HOME_${b.category}`, body: b.body ?? '', bookingId: id });
    return { id: c.id, category: c.category, slaDueAt: c.slaDueAt, homeVisit: c.homeVisit, status: c.status };
  }

  @ApiCreatedResponse({ type: CarePlanDto })
  @Post('care-plans') @ApiOperation({ summary: 'KXMHV08 (P3 draft) request a care plan; 403 FEATURE_DISABLED until nurse.care_plans (GKN1) and kiorly.home_visits are effective' })
  @ApiContinuityHeader()
  requestPlan(@CurrentUser() u: AuthUser, @Body() b: CarePlanBody, @ContinuityHeader() cont?: string) { return this.plans.request(u.sub, { ...b, plan: b.plan ? { ...b.plan } : undefined }, { continuityId: continuityIdFrom(cont) }); }
  @ApiOkResponse({ type: CarePlanAvailabilityDto })
  @Post('care-plans/availability') @HttpCode(200) @ApiOperation({ summary: 'Visit plans: the provider\'s free times for a plan (one visit, 1-3 weeks, monthly subscription, sessions) and a suggested selection' })
  planAvailability(@CurrentUser() u: AuthUser, @Body() b: CarePlanAvailabilityBody) { return this.plans.availability(u.sub, { providerId: b.providerId, location: b.location, plan: { ...b.plan } }); }
  @ApiOkResponse({ type: CarePlanDto, isArray: true })
  @Get('care-plans') listPlans(@CurrentUser() u: AuthUser) { return this.plans.list(u.sub); }
  @ApiOkResponse({ type: CarePlanDto })
  @Get('care-plans/:id') getPlan(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.plans.get(u.sub, id); }
}

/** KXMOP12 home-visit safety console API. */
@ApiTags('ops')
@OpsOnly()
@Controller('admin/safety')
export class SafetyConsoleController {
  constructor(private readonly svc: SafetyService) {}

  @ApiOkResponse({ type: SafetyAlertListDto })
  @Get('alerts') @ApiOperation({ summary: 'KXMOP12 SAFETY_ALERT_RAISED feed with the 60 s delivery SLO fields' })
  alerts(@Query('status') status?: string, @Query('kind') kind?: string, @Query('limit') limit?: string) { return this.svc.list({ status, kind, limit: limit ? Number(limit) : undefined }); }
  @ApiOkResponse({ type: SafetySummaryDto })
  @Get('summary') summary() { return this.svc.summary(); }
  @ApiOkResponse({ type: EscalationLogDto, isArray: true })
  @Get('escalations') escalations() { return this.svc.escalationLog(); }
  @ApiOkResponse({ type: UnsafeAbortDto, isArray: true })
  @Get('unsafe-aborts') unsafeAborts() { return this.svc.unsafeAborts(); }
  @ApiOkResponse({ type: SafetyAlertDto })
  @Get('alerts/:id') get(@Param('id') id: string) { return this.svc.get(id); }
  @ApiOkResponse({ type: SafetyAlertDto })
  @Post('alerts/:id/acknowledge') @HttpCode(200) ack(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: NoteBody) { return this.svc.acknowledge(u.sub, id, b.note); }
  @ApiOkResponse({ type: SafetyAlertDto })
  @Post('alerts/:id/escalate') @HttpCode(200) escalate(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: NoteBody) { return this.svc.escalate(u.sub, id, b.note); }
  @ApiOkResponse({ type: SafetyAlertDto })
  @Post('alerts/:id/resolve') @HttpCode(200) resolve(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: NoteBody) { return this.svc.resolve(u.sub, id, b.note); }
  @ApiOkResponse({ type: SweepSafetyDto })
  @Post('sweep') @HttpCode(200) @ApiOperation({ summary: 'Retry undelivered alerts and auto-escalate alerts unacknowledged for 10 minutes' })
  sweep() { return this.svc.sweep(); }
}
