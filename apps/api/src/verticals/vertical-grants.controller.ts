import { Body, Controller, HttpCode, Post, Req, applyDecorators } from '@nestjs/common';
import { ApiHeader, ApiOkResponse, ApiOperation, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { IsString, MaxLength } from 'class-validator';
import { Public } from '@kiorly/platform/common/auth';
import { PassportPartnerAuthService, type PassportPartnerReq } from '@kiorly/platform/passport/passport-public';
import { VerticalEventsService } from './vertical-events.service';

const SIGNED = () => applyDecorators(
  ApiHeader({ name: 'X-Kiorly-Client-Key', required: true, description: 'Product client key (Kiorly Clinic key, or the registered Dental or Radiology key)' }),
  ApiHeader({ name: 'X-Kiorly-Timestamp', required: true, description: 'Unix milliseconds' }),
  ApiHeader({ name: 'X-Kiorly-Nonce', required: true, description: 'One-time value; a replay is 401' }),
  ApiHeader({ name: 'X-Kiorly-Signature', required: true, description: 'Kiorly request HMAC over method, path and body hash' }),
  ApiHeader({ name: 'X-Kiorly-Org-Ref', required: false, description: 'Clinic: the organisation (required). Dental and Radiology: optional, must equal the registration' }),
  ApiUnauthorizedResponse({ description: 'Unsigned, unknown key, wrong secret, stale or replayed signature' }),
);
export class GrantVerifyBody {
  @IsString() @MaxLength(80) grantRef!: string;
  @IsString() @MaxLength(80) orgRef!: string;
  @IsString() @MaxLength(128) patientRef!: string;
}

/** Contracts 1.58.0 (N04): a vertical product checks a Kiorly family grant before it answers GET /patients/{patientRef}/family-view. Status and scopes only, no PHI. */
@ApiTags('partner')
@Controller('vertical/grants')
export class VerticalGrantsController {
  constructor(private readonly auth: PassportPartnerAuthService, private readonly events: VerticalEventsService) {}
  @Public() @SIGNED() @Post('verify') @HttpCode(200)
  @ApiOperation({ summary: 'Is this family grant active for this patient at the calling organisation? ACTIVE | PENDING | EXPIRED | REVOKED | UNKNOWN with the allowed scopes (kiorly.vertical_grant_verify)' }) @ApiOkResponse({ schema: { type: 'object', additionalProperties: true } })
  async verify(@Req() req: PassportPartnerReq, @Body() b: GrantVerifyBody) {
    const a = await this.auth.authenticate(req);
    return this.events.verifyGrant({ product: a.product, orgRef: a.orgRef }, b);
  }
}
