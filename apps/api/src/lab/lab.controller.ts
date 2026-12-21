import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsIn, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';
import { AuthUser, CurrentUser, OpsOnly } from '@kiorly/platform/common/auth';
import { badRequest } from '@kiorly/platform/common/errors';
import { RequiresFlag } from '@kiorly/platform/control-plane/control-plane-public';
import { LabBookingDto, LabSlotsResultDto, LabTestsResultDto } from './lab.dto';
import { LabService } from './lab.service';
import { continuityIdFrom } from '@kiorly/platform/common/ports/growth.port';
import { ApiContinuityHeader, ContinuityHeader } from '@kiorly/platform/common/continuity-header';

export class LabSlotBody { @IsDateString() startsAt!: string; @IsDateString() endsAt!: string }
export class LabAddressBody {
  @IsString() @MaxLength(200) line1!: string;
  @IsOptional() @IsString() @MaxLength(80) area?: string;
  @IsOptional() @IsString() @MaxLength(80) governorate?: string;
  @IsOptional() @IsString() @MaxLength(200) notes?: string;
  @IsOptional() @IsString() @MaxLength(32) phone?: string;
}
export class LabBookBody {
  @IsString() labId!: string;
  @IsOptional() @IsString() @MaxLength(80) partnerId?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @IsString({ each: true }) testCodes!: string[];
  @IsIn(['HOME', 'WALK_IN']) collectionType!: 'HOME' | 'WALK_IN';
  @ValidateNested() @Type(() => LabSlotBody) slot!: LabSlotBody;
  /** Electronic lab order (kiorly.lab_orders) this booking fulfils: the tests must be exactly the ordered ones. */
  @IsOptional() @IsString() @MaxLength(80) labOrderId?: string;
  @IsOptional() @ValidateNested() @Type(() => LabAddressBody) address?: LabAddressBody;
}

/** Lab marketplace (launch-locked `kiorly.lab_bookings`): new actions gated; own bookings stay readable/cancellable when OFF. */
@ApiTags('lab')
@Controller()
export class LabController {
  constructor(private readonly svc: LabService) {}

  @Get('lab/tests') @RequiresFlag('kiorly.lab_bookings') @ApiOperation({ summary: 'Lab test catalogue search' }) @ApiOkResponse({ type: LabTestsResultDto })
  tests(@Query('q') q?: string, @Query('labId') labId?: string, @Query('partnerId') partnerId?: string) { return this.svc.searchTests({ q, labId, partnerId }); }

  @Get('lab/slots') @RequiresFlag('kiorly.lab_bookings') @ApiOperation({ summary: 'Collection slots (home collection or walk-in) from the lab' }) @ApiOkResponse({ type: LabSlotsResultDto })
  slots(@Query('labId') labId: string, @Query('collectionType') collectionType = 'HOME', @Query('from') from?: string, @Query('to') to?: string, @Query('tests') tests?: string, @Query('partnerId') partnerId?: string) {
    if (!labId) throw badRequest('LAB_REQUIRED', 'labId required');
    const f = from ? new Date(from) : new Date();
    const t = to ? new Date(to) : new Date(f.getTime() + 7 * 86400_000);
    if (Number.isNaN(f.getTime()) || Number.isNaN(t.getTime())) throw badRequest('INVALID_RANGE', 'invalid from/to');
    return this.svc.slots(labId, collectionType, f, t, tests, partnerId);
  }

  @Post('lab/bookings') @HttpCode(201) @RequiresFlag('kiorly.lab_bookings')
  @ApiOperation({ summary: 'Book tests + collection slot; returns the booking with a Kiorly Pay checkout. After payment the order is sent to Kiorly Lab' })
  @ApiCreatedResponse({ type: LabBookingDto })
  @ApiContinuityHeader()
  book(@CurrentUser() u: AuthUser, @Body() b: LabBookBody, @ContinuityHeader() cont?: string) { return this.svc.book(u.sub, b, { continuityId: continuityIdFrom(cont) }); }

  @Get('lab/bookings') @ApiOkResponse({ type: LabBookingDto, isArray: true }) list(@CurrentUser() u: AuthUser) { return this.svc.list(u.sub); }
  @Get('lab/bookings/:id') @ApiOkResponse({ type: LabBookingDto }) get(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.get(u.sub, id); }
  @Post('lab/bookings/:id/cancel') @HttpCode(200) @ApiOkResponse({ type: LabBookingDto }) cancel(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.cancel(u.sub, id); }

  @ApiOkResponse({ schema: { type: 'array', items: { allOf: [{ $ref: '#/components/schemas/LabBookingDto' }, { type: 'object', properties: { sub: { type: 'string' }, platformFeeMinor: { type: 'number' }, takeRateBps: { type: 'number' } } }] } } })

  @OpsOnly() @Get('admin/lab/bookings') @ApiOperation({ summary: 'OP: lab bookings (status filter)' }) opsList(@Query('status') status?: string, @Query('partnerId') partnerId?: string) { return this.svc.opsList(status, partnerId); }
  @ApiOkResponse({ schema: { type: 'object', properties: { status: { type: 'string', description: 'SUBMITTED | REJECTED | ...' } } } })
  @OpsOnly() @Post('admin/lab/bookings/:id/resubmit') @HttpCode(200) @ApiOperation({ summary: 'OP: re-send a PAID booking to Kiorly Lab (idempotent)' }) resubmit(@Param('id') id: string) { return this.svc.resubmit(id); }
}
