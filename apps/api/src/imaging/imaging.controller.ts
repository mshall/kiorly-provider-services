import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsDateString, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { AuthUser, CurrentUser, OpsOnly, Roles } from '@kiorly/platform/common/auth';
import { RequiresFlag } from '@kiorly/platform/control-plane/control-plane-public';
import { ImagingService } from './imaging.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
const LIST = { schema: { type: 'array', items: { type: 'object', additionalProperties: true } } } as const;
export class ImagingBookBody {
  @IsString() @MaxLength(80) facilityId!: string;
  @IsString() @MaxLength(80) serviceId!: string;
  @IsDateString() slotStartsAt!: string;
  /** Required in practice: self-booking is blocked for every modality (FD-R03); omitting it answers 403 REFERRAL_REQUIRED. */
  @IsOptional() @IsString() @MaxLength(100) referralId?: string;
}
export class ImagingShareBody { @IsOptional() @IsString() @MaxLength(20) audience?: string; @IsOptional() @IsInt() @Min(1) @Max(168) expiresInHours?: number }
export class ImagingDecisionBody { @IsOptional() @IsString() action?: string; @IsOptional() @IsString() @MaxLength(500) note?: string }

/** Imaging marketplace (launch-locked `kiorly.radiology_bookings`): search, listing and new bookings are gated; own referrals and bookings stay readable and cancellable when OFF. */
@ApiTags('imaging')
@Controller()
export class ImagingController {
  constructor(private readonly svc: ImagingService) {}

  @Get('imaging/facilities') @RequiresFlag('kiorly.radiology_bookings') @ApiOperation({ summary: 'Verified imaging centres (?modality&governorate)' }) @ApiOkResponse(OBJ)
  facilities(@Query('modality') modality?: string, @Query('governorate') governorate?: string) { return this.svc.searchFacilities({ modality, governorate }); }
  @Get('imaging/facilities/:facilityId/services') @RequiresFlag('kiorly.radiology_bookings') @ApiOperation({ summary: 'Services of a verified centre that currently accept marketplace bookings at every switch level' }) @ApiOkResponse(OBJ)
  services(@Param('facilityId') facilityId: string, @Query('modality') modality?: string) { return this.svc.services(facilityId, modality); }
  @Get('imaging/facilities/:facilityId/services/:serviceId/slots') @RequiresFlag('kiorly.radiology_bookings') @ApiOperation({ summary: 'Slots from the centre' }) @ApiOkResponse(OBJ)
  slots(@Param('facilityId') facilityId: string, @Param('serviceId') serviceId: string, @Query('from') from?: string, @Query('to') to?: string) { return this.svc.slots(facilityId, serviceId, from, to); }

  @Get('me/imaging/referrals') @ApiOperation({ summary: 'My radiology referrals (from the issuing clinic)' }) @ApiOkResponse(OBJ)
  referrals(@CurrentUser() u: AuthUser) { return this.svc.myReferrals(u.sub); }
  /** Results: a read-through proxy of the centre's released reports for the signed-in patient (own data, so no marketplace flag; reachable only through a centre the patient booked at). */
  @Get('me/imaging/reports') @ApiOperation({ summary: 'My released imaging reports across my centres (nothing stored here)' }) @ApiOkResponse(OBJ)
  reports(@CurrentUser() u: AuthUser) { return this.svc.myReports(u.sub); }
  @Get('me/imaging/reports/:facilityId/:reportId') @ApiOperation({ summary: 'One released report (sealed document as data)' }) @ApiOkResponse(OBJ)
  report(@CurrentUser() u: AuthUser, @Param('facilityId') f: string, @Param('reportId') r: string) { return this.svc.myReport(u.sub, f, r); }
  @Post('me/imaging/reports/:facilityId/:reportId/images') @HttpCode(200) @ApiOperation({ summary: 'Short-lived viewer link (only when the centre offers images in the app; for review, not primary diagnosis)' }) @ApiOkResponse(OBJ)
  reportImages(@CurrentUser() u: AuthUser, @Param('facilityId') f: string, @Param('reportId') r: string) { return this.svc.myReportImages(u.sub, f, r); }
  @Post('me/imaging/reports/:facilityId/:reportId/share') @HttpCode(201) @ApiOperation({ summary: 'Share my released report with a referrer or another party (consent recorded by the centre; expires in 1-168 h)' }) @ApiOkResponse(OBJ)
  shareReport(@CurrentUser() u: AuthUser, @Param('facilityId') f: string, @Param('reportId') r: string, @Body() b: ImagingShareBody) { return this.svc.shareMyReport(u.sub, f, r, b ?? {}); }
  @Post('imaging/bookings') @HttpCode(201) @RequiresFlag('kiorly.radiology_bookings') @ApiOperation({ summary: 'Book an imaging service against a referral (self-booking is blocked for every modality)' }) @ApiOkResponse(OBJ)
  book(@CurrentUser() u: AuthUser, @Body() b: ImagingBookBody) { return this.svc.book(u.sub, b); }
  @Get('imaging/bookings') @ApiOkResponse(OBJ) list(@CurrentUser() u: AuthUser) { return this.svc.list(u.sub); }
  @Get('imaging/bookings/:id') @ApiOkResponse(OBJ) get(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.get(u.sub, id); }
  @Post('imaging/bookings/:id/cancel') @HttpCode(200) @ApiOkResponse(OBJ) cancel(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.cancel(u.sub, id); }

  @OpsOnly() @Get('admin/imaging/bookings') @ApiOperation({ summary: 'OP: imaging bookings (status filter)' }) @ApiOkResponse(OBJ) opsBookings(@Query('status') status?: string) { return this.svc.opsBookings(status); }
  @OpsOnly() @Get('admin/imaging/facilities') @ApiOperation({ summary: 'OP: imaging centres with verification state (?verification)' }) @ApiOkResponse(OBJ) opsFacilities(@Query('verification') v?: string) { return this.svc.opsFacilities(v); }
  @OpsOnly() @Post('admin/imaging/facilities/sync') @HttpCode(200) @ApiOperation({ summary: 'OP: pull the centres the radiology product reports (never verifies)' }) @ApiOkResponse(OBJ) sync(@CurrentUser() u: AuthUser) { return this.svc.sync(u.sub); }
  // G-XP-01 2c-A: link each imaging facility, once, to the Kiorly Radiology registration that runs it (audited)
  @OpsOnly() @Get('admin/imaging/radiology-registrations') @ApiOperation({ summary: 'OP: Kiorly Radiology registrations (PartnerRegistration kind RADIOLOGY)' }) @ApiOkResponse(LIST) radiologyRegistrations() { return this.svc.radiologyRegistrations(); }
  @OpsOnly() @Get('admin/imaging/radiology-registrations/:id/facilities') @ApiOperation({ summary: 'OP: facilities the registration reports, with their organisation id (Passport service token; needs the service identity configured)' }) @ApiOkResponse(LIST) radiologyCandidates(@Param('id') id: string) { return this.svc.radiologyCandidates(id); }
  @OpsOnly() @Get('admin/imaging/radiology-links') @ApiOperation({ summary: 'OP: facility -> Radiology registration links' }) @ApiOkResponse(LIST) radiologyLinks() { return this.svc.radiologyLinks(); }
  @Roles('super_admin') @Put('admin/imaging/facilities/:facilityId/radiology-link') @ApiOperation({ summary: 'Link a facility to its Radiology registration and organisation (once; a change needs relink=true and a note; audited)' }) @ApiOkResponse(OBJ)
  linkFacility(@CurrentUser() u: AuthUser, @Param('facilityId') facilityId: string, @Body() b: Record<string, unknown>) { return this.svc.linkFacility(u.sub, facilityId, b ?? {}); }
  @Roles('super_admin') @Put('admin/imaging/facility-review/:facilityId/licence-evidence') @ApiOperation({ summary: 'Super admin: record licence evidence checked by Kiorly (number, issuer, expiry, document reference); audited; a second person must confirm the approval (the author cannot)' }) @ApiOkResponse(OBJ) licenceEvidence(@CurrentUser() u: AuthUser, @Param('facilityId') facilityId: string, @Body() b: Record<string, unknown>) { return this.svc.recordLicenceEvidence(u.sub, facilityId, b); }
  @OpsOnly() @Get('admin/imaging/facility-review/proposals') @ApiOperation({ summary: 'OP: decision proposals (?status)' }) @ApiOkResponse(OBJ) proposals(@Query('status') status?: string) { return this.svc.proposals(status); }
  @OpsOnly() @Post('admin/imaging/facility-review/:facilityId/proposals') @HttpCode(201) @ApiOperation({ summary: 'OP (maker): propose APPROVE | REJECT | SUSPEND | REINSTATE | REVOKE' }) @ApiOkResponse(OBJ)
  propose(@CurrentUser() u: AuthUser, @Param('facilityId') facilityId: string, @Body() b: ImagingDecisionBody) { return this.svc.propose(u.sub, facilityId, b ?? {}); }
  @OpsOnly() @Post('admin/imaging/facility-review/proposals/:id/confirm') @HttpCode(200) @ApiOperation({ summary: 'OP (checker, a different person): apply the decision' }) @ApiOkResponse(OBJ) confirm(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.confirm(u.sub, id); }
  @OpsOnly() @Post('admin/imaging/facility-review/proposals/:id/cancel') @HttpCode(200) @ApiOperation({ summary: 'OP: withdraw a pending proposal' }) @ApiOkResponse(OBJ) cancelProposal(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.cancelProposal(u.sub, id); }
}
