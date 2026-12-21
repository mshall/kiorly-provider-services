import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, OpsOnly, type AuthUser } from '@kiorly/platform/common/auth';
import { ProviderSignalsService } from './provider-signals.service';

class SignalsReasonBody { @IsString() @MinLength(5) @MaxLength(500) reason!: string }
const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;

@ApiTags('ops')
@Controller('admin/provider-signals')
export class ProviderSignalsAdminController {
  constructor(private readonly svc: ProviderSignalsService) {}
  @OpsOnly() @Post(':providerId/dispute') @HttpCode(200) @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'Record a facility dispute of its operational figures; they are hidden from cards and profile until resolved. Audited.' })
  open(@CurrentUser() u: AuthUser, @Param('providerId') id: string, @Body() b: SignalsReasonBody) { return this.svc.dispute(u.sub, id, true, b.reason); }
  @OpsOnly() @Post(':providerId/dispute/resolve') @HttpCode(200) @ApiOkResponse(OBJ)
  @ApiOperation({ summary: 'Resolve a dispute; the figures show again if the sample is sufficient' })
  resolve(@CurrentUser() u: AuthUser, @Param('providerId') id: string, @Body() b: SignalsReasonBody) { return this.svc.dispute(u.sub, id, false, b.reason); }
}
