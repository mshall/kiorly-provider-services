import { Body, Controller, Get, HttpCode, Param, Post, Put, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';
import { AuthUser, CurrentUser, OpsOnly, Public, Roles } from '@kiorly/platform/common/auth';
import { PassportPartnerAuthService, type PassportPartnerReq } from '@kiorly/platform/passport/passport-public';
import { ProviderSuccessService } from './provider-success.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
export class ProviderSuccessPreferenceBody { @IsOptional() @IsBoolean() consent?: boolean; @IsOptional() @IsString() @MaxLength(200) source?: string; @IsOptional() @IsBoolean() optOut?: boolean }

/** OB-36 ops console: organisations by activation health score with their open signals, the nudge log summary, whether nudges help, and recorded preferences. */
@ApiTags('ops')
@OpsOnly()
@Controller('admin/provider-success')
export class ProviderSuccessOpsController {
  constructor(private readonly svc: ProviderSuccessService) {}
  @Get() @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OB-36 provider success: organisations by activation health score, open signals, nudges in 30 days (kiorly.provider_success)' })
  overview() { return this.svc.overview(); }
  @Get('effectiveness') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OB-36 do nudges help? resolution rate of nudged signals vs the holdout, per signal, small cells suppressed' })
  effectiveness() { return this.svc.effectiveness(); }
  @Post('evaluate') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OB-36 run the evaluation now (it also runs daily)' })
  evaluate() { return this.svc.evaluate(); }
  @Roles('super_admin') @Post('templates/propose') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OB-36 propose the reminder templates (AR/EN, purpose MARKETING) to the hub; a different super admin approves them on the comms page (two-person rule)' })
  proposeTemplates(@CurrentUser() u: AuthUser) { return this.svc.proposeTemplates(u.sub); }
  @Put('preferences/:orgRef') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OB-36 record an organisation\'s consent to setup reminders (with its source) or its opt-out (audited)' })
  preference(@CurrentUser() u: AuthUser, @Param('orgRef') orgRef: string, @Body() b: ProviderSuccessPreferenceBody) { return this.svc.setPreference(u.sub, orgRef, b); }
}

/** OB-36 self-service for a signed product (Clinic, Pharmacy, Lab, Radiology, Dental): the organisation opts in or out of Kiorly setup reminders itself. */
@ApiTags('partner')
@Controller('vertical/provider-success')
export class ProviderSuccessVerticalController {
  constructor(private readonly auth: PassportPartnerAuthService, private readonly svc: ProviderSuccessService) {}
  @Public() @Post('preferences') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'OB-36 the calling organisation\'s choice about setup reminders (signed; the organisation is the authenticated one)' })
  async preference(@Req() req: PassportPartnerReq, @Body() b: ProviderSuccessPreferenceBody) {
    const a = await this.auth.authenticate(req);
    return this.svc.setPreference(`${a.product}:${a.orgRef}`, a.orgRef, { ...b, source: b.consent ? `self-service by ${a.product} (${b.source ?? 'in-product setting'})` : b.source });
  }
}
