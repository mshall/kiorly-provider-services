import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, OpsOnly } from '@kiorly/platform/common/auth';
import { LabFacilityOpsService } from './lab-facility-ops.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;

/** Operations side of the lab facility verification (ADR-087): propose, confirm by a different person, the Lab decides. The read-only queue is `GET /admin/lab/facility-review`. */
@ApiTags('diagnostics')
@Controller('admin/lab/facility-review')
export class LabFacilityOpsController {
  constructor(private readonly ops: LabFacilityOpsService) {}
  @OpsOnly() @Get('proposals') @ApiOperation({ summary: 'OP: decision proposals for lab facilities (?status=PENDING|SENT|REFUSED|CANCELLED)' }) @ApiOkResponse(OBJ)
  list(@Query('status') status?: string) { return this.ops.list(status); }
  @OpsOnly() @Post(':labId/proposals') @HttpCode(201) @ApiOperation({ summary: 'OP (maker): propose APPROVE | REJECT | SUSPEND | REINSTATE | REVOKE for a lab facility; nothing happens until a different ops user confirms' }) @ApiOkResponse(OBJ)
  propose(@CurrentUser() u: AuthUser, @Param('labId') labId: string, @Body() b: { action?: string; note?: string }) { return this.ops.propose(u.sub, labId, b ?? {}); }
  @OpsOnly() @Post('proposals/:id/confirm') @HttpCode(200) @ApiOperation({ summary: 'OP (checker, a different person): send the decision to the Lab, which applies its own maker-checker rules' }) @ApiOkResponse(OBJ)
  confirm(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.ops.confirm(u.sub, id); }
  @OpsOnly() @Post('proposals/:id/cancel') @HttpCode(200) @ApiOperation({ summary: 'OP: withdraw a pending proposal' }) @ApiOkResponse(OBJ)
  cancel(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.ops.cancel(u.sub, id); }
}
