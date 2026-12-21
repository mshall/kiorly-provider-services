import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsISO8601, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { AuthUser, CurrentUser } from '@kiorly/platform/common/auth';
import { VERTICAL_PRODUCTS, type VerticalProduct } from './vertical-core';
import { VerticalsService } from './verticals.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
const REF = /^[A-Za-z0-9_.:~-]{1,80}$/;
export class CareWhoQuery { @IsOptional() @IsString() @MaxLength(40) dependantId?: string }
export class CareProvidersQuery { @IsIn(VERTICAL_PRODUCTS as unknown as string[]) product!: VerticalProduct }
export class CareSlotsQuery {
  @IsString() @Matches(REF) serviceRef!: string;
  @IsOptional() @IsISO8601() from?: string;
  @IsOptional() @IsISO8601() to?: string;
}
export class CareHoldBody {
  @IsString() @MaxLength(400) providerId!: string;
  @IsString() @Matches(REF) serviceRef!: string;
  @IsISO8601() startsAt!: string;
  @IsISO8601() endsAt!: string;
  @IsOptional() @IsString() @Matches(REF) clinicianRef?: string;
  @IsOptional() @IsString() @MaxLength(40) dependantId?: string;
}
export class CareFormBody {
  @IsInt() @Min(1) @Max(100000) version!: number;
  @IsObject() answers!: Record<string, unknown>;
  @IsOptional() @IsString() @MaxLength(120) signedName?: string;
  @IsOptional() @IsString() @MaxLength(40) dependantId?: string;
}
export class CarePlanAcceptBody {
  @IsInt() @Min(1) planVersion!: number;
  @IsString() @Matches(/^[a-f0-9]{64}$/) estimateSha256!: string;
  @IsOptional() @IsString() @MaxLength(40) dependantId?: string;
}
export class CareTickBody {
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) date!: string;
  @IsString() @Matches(REF) exerciseRef!: string;
  @IsInt() @Min(1) @Max(10) done!: number;
  @IsOptional() @IsString() @MaxLength(40) dependantId?: string;
}
export class CareFamilyInviteBody {
  @IsString() @MaxLength(20) phone!: string;
  @IsInt() @Min(1) @Max(365) days!: number;
  /** Depth Master 06.05: record categories the member may read (VISITS, RESULTS, ...). Omitted = the N04 default, which never includes results, imaging or prescriptions. */
  @IsOptional() @IsArray() @ArrayMaxSize(8) @IsIn(['VISITS', 'CARE_PLANS', 'RESULTS', 'IMAGING', 'PRESCRIPTIONS', 'DISPENSING', 'RECEIPTS', 'FOLLOW_UPS'], { each: true }) scopes?: string[];
}
/** An app retry sends the same key, so a repeated tap holds or ticks once; a missing key gets a fresh one (no dedupe across taps). */
const key = (h?: string) => (h && /^[A-Za-z0-9_.:~-]{8,120}$/.test(h) ? h : `kx-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);

/**
 * Patient app plane for the Kiorly vertical products (wave 2, wc-patient): book online with a held slot (S01), forms and outcome questionnaires (S03, T02), plans (S16),
 * home exercises (T03) and the family view (N04). The providers enforce their own flags and answer 403 FEATURE_DISABLED with the key; Kiorly adds its launch gates
 * (`kiorly.radiology_bookings`, `dental.marketplace`, `kiorly.home_visits`, `kiorly.marketplace`) and `kiorly.patient_plan_acceptance`.
 */
@ApiTags('care')
@Controller()
export class VerticalsController {
  constructor(private readonly svc: VerticalsService) {}

  @Get('me/care/providers') @ApiOperation({ summary: 'Organisations of a vertical product that take online bookings (S01)' }) @ApiOkResponse(OBJ)
  providers(@Query() q: CareProvidersQuery) { return this.svc.listProviders(q.product).then((items) => ({ items })); }
  @Get('me/care/providers/:providerId/services') @ApiOperation({ summary: 'Services this organisation lets patients book online' }) @ApiOkResponse(OBJ)
  services(@Param('providerId') id: string) { return this.svc.services(id).then((items) => ({ items })); }
  @Get('me/care/providers/:providerId/slots') @ApiOperation({ summary: 'Free times for a service, grouped by the organisation\'s local day' }) @ApiOkResponse(OBJ)
  slots(@Param('providerId') id: string, @Query() q: CareSlotsQuery) { return this.svc.slots(id, q.serviceRef, q.from, q.to); }
  @Post('me/care/holds') @HttpCode(201) @ApiOperation({ summary: 'Hold a time at the organisation (it expires unless confirmed); Idempotency-Key makes a retry hold once' }) @ApiOkResponse(OBJ)
  hold(@CurrentUser() u: AuthUser, @Body() b: CareHoldBody, @Headers('idempotency-key') k?: string) { return this.svc.hold({ sub: u.sub, dependantId: b.dependantId }, b, key(k)); }
  @Post('me/care/bookings/:id/confirm') @HttpCode(200) @ApiOperation({ summary: 'Confirm a held time into a booking (a deposit, when the organisation asks for one, is recorded, never charged here)' }) @ApiOkResponse(OBJ)
  confirm(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.confirm(u.sub, id); }
  @Delete('me/care/bookings/:id') @HttpCode(200) @ApiOperation({ summary: 'Release a held time or cancel the booking' }) @ApiOkResponse(OBJ)
  release(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.release(u.sub, id); }
  @Get('me/care/bookings') @ApiOperation({ summary: 'My held and confirmed vertical bookings' }) @ApiOkResponse(OBJ)
  bookings(@CurrentUser() u: AuthUser) { return this.svc.bookings(u.sub); }

  @Get('me/care/forms') @ApiOperation({ summary: 'Forms and questionnaires my providers ask me to fill (with my past scores for outcome questionnaires)' }) @ApiOkResponse(OBJ)
  forms(@CurrentUser() u: AuthUser, @Query() q: CareWhoQuery) { return this.svc.formsDue({ sub: u.sub, dependantId: q.dependantId }); }
  @Get('me/care/providers/:providerId/forms/:templateRef') @ApiOperation({ summary: 'The published form' }) @ApiOkResponse(OBJ)
  form(@Param('providerId') id: string, @Param('templateRef') ref: string) { return this.svc.formTemplate(id, ref); }
  @Post('me/care/providers/:providerId/forms/:templateRef/submissions') @HttpCode(201) @ApiOperation({ summary: 'Submit a completed form (answers go to the organisation; Kiorly keeps their digest only)' }) @ApiOkResponse(OBJ)
  submit(@CurrentUser() u: AuthUser, @Param('providerId') id: string, @Param('templateRef') ref: string, @Body() b: CareFormBody) { return this.svc.submitForm({ sub: u.sub, dependantId: b.dependantId }, id, ref, b); }

  @Get('me/care/plans') @ApiOperation({ summary: 'My treatment and care plans with estimates and sessions left (S16)' }) @ApiOkResponse(OBJ)
  plans(@CurrentUser() u: AuthUser, @Query() q: CareWhoQuery) { return this.svc.plans({ sub: u.sub, dependantId: q.dependantId }); }
  @Post('me/care/providers/:providerId/plans/:planRef/acceptance') @HttpCode(200) @ApiOperation({ summary: 'Accept a plan and its estimate as shown (version and estimate digest must still match)' }) @ApiOkResponse(OBJ)
  accept(@CurrentUser() u: AuthUser, @Param('providerId') id: string, @Param('planRef') ref: string, @Body() b: CarePlanAcceptBody) { return this.svc.acceptPlan({ sub: u.sub, dependantId: b.dependantId }, id, ref, b); }

  @Get('me/care/programmes') @ApiOperation({ summary: 'My home exercise programmes: today\'s exercises and adherence (T03)' }) @ApiOkResponse(OBJ)
  programmes(@CurrentUser() u: AuthUser, @Query() q: CareWhoQuery) { return this.svc.programmes({ sub: u.sub, dependantId: q.dependantId }); }
  @Post('me/care/providers/:providerId/programmes/:programmeRef/ticks') @HttpCode(200) @ApiOperation({ summary: 'Tick off exercise rounds for today or yesterday; Idempotency-Key makes a retry count once' }) @ApiOkResponse(OBJ)
  tick(@CurrentUser() u: AuthUser, @Param('providerId') id: string, @Param('programmeRef') ref: string, @Body() b: CareTickBody, @Headers('idempotency-key') k?: string) { return this.svc.tick({ sub: u.sub, dependantId: b.dependantId }, id, ref, b, key(k)); }

  @Get('me/care/family') @ApiOperation({ summary: 'Family access I gave and was given (N04)' }) @ApiOkResponse(OBJ)
  grants(@CurrentUser() u: AuthUser) { return this.svc.grants(u.sub); }
  @Post('me/care/family') @HttpCode(201) @ApiOperation({ summary: 'Let a family member with a Kiorly account follow my care (view only, up to 365 days)' }) @ApiOkResponse(OBJ)
  invite(@CurrentUser() u: AuthUser, @Body() b: CareFamilyInviteBody) { return this.svc.invite(u.sub, b); }
  @Post('me/care/family/:id/accept') @HttpCode(200) @ApiOperation({ summary: 'Accept an invitation to follow a family member\'s care' }) @ApiOkResponse(OBJ)
  acceptGrant(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.acceptGrant(u.sub, id); }
  @Delete('me/care/family/:id') @HttpCode(200) @ApiOperation({ summary: 'End family access (the owner revokes or the member leaves)' }) @ApiOkResponse(OBJ)
  endGrant(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.endGrant(u.sub, id); }
  @Get('me/care/family/:id/view') @ApiOperation({ summary: 'Follow a family member\'s home care: schedule, care plan, visit summaries, invoices' }) @ApiOkResponse(OBJ)
  familyView(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.familyView(u.sub, id); }
}
