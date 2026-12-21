import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import { AuthUser, CurrentUser, OpsOnly, SuperAdminOnly } from '@kiorly/platform/common/auth';
import { ProviderOpsService } from './provider-ops.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } };
const ARR = { schema: { type: 'array', items: { type: 'object', additionalProperties: true } } };
class ProviderOpsSyncBody { @IsOptional() @IsString() @MaxLength(128) applicationId?: string }
class ProviderOpsRaiseBody {
  @IsString() @MaxLength(40) queue!: string; @IsOptional() @IsString() @MaxLength(128) applicationId?: string; @IsOptional() @IsString() @MaxLength(128) orgRef?: string;
  @IsOptional() @IsString() @MaxLength(2) market?: string; @IsOptional() @IsString() @MaxLength(120) subjectKey?: string; @IsArray() @IsString({ each: true }) reasonCodes!: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) evidenceRefs?: string[];
}
class ProviderOpsAssignBody { @IsOptional() @IsString() @MaxLength(128) assignee?: string | null }
class ProviderOpsNoteBody { @IsString() @MaxLength(1000) text!: string }
class ProviderOpsMessageBody { @IsString() @MaxLength(40) template!: string; @IsOptional() @IsIn(['en', 'ar']) locale?: 'en' | 'ar' }
class ProviderOpsResolveBody { @IsString() @MaxLength(40) action!: string; @IsOptional() @IsObject() params?: Record<string, unknown> }
class ProviderOpsReasonBody { @IsString() @MaxLength(500) reason!: string }
class ProviderOpsAgentBody { @IsArray() @IsString({ each: true }) skills!: string[]; @IsOptional() @IsInt() maxOpen?: number; @IsOptional() @IsBoolean() active?: boolean }

/**
 * OB-15 Provider Operations Center. Reads stay available while kiorly.provider_ops_center is OFF (existing data); every change answers 403
 * FEATURE_DISABLED until the flag is on. Approving a resolution needs a second ops person with the case's skill (or a super admin).
 */
@ApiTags('provider-ops')
@OpsOnly()
@Controller('admin/provider-ops')
export class ProviderOpsController {
  constructor(private readonly svc: ProviderOpsService) {}

  @Get('catalogue') @ApiOperation({ summary: 'OP: queues, skills, actions (with the ones that need a checker) and provider message templates' }) @ApiOkResponse(OBJ) catalogue() { return this.svc.catalogue(); }
  @Get('summary') @ApiOperation({ summary: 'OP: open, breached, escalated, unassigned and awaiting-approval counts per queue' }) @ApiOkResponse(OBJ) summary(@CurrentUser() u: AuthUser) { return this.svc.summary(u.sub); }
  @Get('cases') @ApiOperation({ summary: 'OP: cases (priority, then SLA due); ?queue ?status (OPEN_ALL default, ALL) ?assignee (sub or none) ?priority ?breached=true ?applicationId ?q' }) @ApiOkResponse(ARR)
  list(@Query() q: Record<string, string>) { return this.svc.list(q); }
  @Get('cases/:id') @ApiOperation({ summary: 'OP: one case with history, the application, its activation reasons and the allowed actions' }) @ApiOkResponse(OBJ) get(@Param('id') id: string) { return this.svc.get(id); }
  @Get('agents') @ApiOperation({ summary: 'OP: routing profiles with open-case load' }) @ApiOkResponse(ARR) agents() { return this.svc.agents(); }

  @Post('sync') @HttpCode(200) @ApiOperation({ summary: 'OP: run the exception detector for one application or all open ones' }) @ApiOkResponse(OBJ)
  async sync(@CurrentUser() u: AuthUser, @Body() b: ProviderOpsSyncBody) { await this.svc.assertOn(); return this.svc.sync(u.sub, b.applicationId); }
  @Post('sweep') @HttpCode(200) @ApiOperation({ summary: 'OP: run the SLA timers now (escalation, breach, provider no-answer)' }) @ApiOkResponse(OBJ)
  async sweep() { await this.svc.assertOn(); return this.svc.sweep(); }
  @Post('cases') @HttpCode(201) @ApiOperation({ summary: 'OP: raise a signal case (provider outage, migration failure, appeal)' }) @ApiOkResponse(OBJ)
  async raise(@CurrentUser() u: AuthUser, @Body() b: ProviderOpsRaiseBody) { await this.svc.assertOn(); return this.svc.raise(u.sub, b); }
  @Post('cases/:id/assign') @HttpCode(200) @ApiOperation({ summary: 'OP: assign to an agent with the skill, or leave assignee empty for auto-routing' }) @ApiOkResponse(OBJ)
  async assign(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: ProviderOpsAssignBody) { await this.svc.assertOn(); return this.svc.assign(u.sub, id, b.assignee); }
  @Post('cases/:id/claim') @HttpCode(200) @ApiOperation({ summary: 'OP: take the case' }) @ApiOkResponse(OBJ)
  async claim(@CurrentUser() u: AuthUser, @Param('id') id: string) { await this.svc.assertOn(); return this.svc.claim(u.sub, id); }
  @Post('cases/:id/notes') @HttpCode(200) @ApiOperation({ summary: 'OP: internal note (never sent to the provider)' }) @ApiOkResponse(OBJ)
  async note(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: ProviderOpsNoteBody) { await this.svc.assertOn(); return this.svc.note(u.sub, id, b.text); }
  @Post('cases/:id/messages') @HttpCode(200) @ApiOperation({ summary: 'OP: send a templated message to the provider contact through the MessagingHub' }) @ApiOkResponse(OBJ)
  async message(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: ProviderOpsMessageBody) { await this.svc.assertOn(); return this.svc.message(u.sub, id, b.template, b.locale ?? 'en'); }
  @Post('cases/:id/resolve') @HttpCode(200) @ApiOperation({ summary: 'OP: resolve with an action; a checker action is proposed and waits for a second person' }) @ApiOkResponse(OBJ)
  async resolve(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: ProviderOpsResolveBody) { await this.svc.assertOn(); return this.svc.resolve(u, id, b.action, b.params ?? {}); }
  @Post('cases/:id/approve') @HttpCode(200) @ApiOperation({ summary: 'OP: approve the proposed resolution (not its proposer)' }) @ApiOkResponse(OBJ)
  async approve(@CurrentUser() u: AuthUser, @Param('id') id: string) { await this.svc.assertOn(); return this.svc.approve(u, id); }
  @Post('cases/:id/reject-proposal') @HttpCode(200) @ApiOperation({ summary: 'OP: send the proposed resolution back with a reason' }) @ApiOkResponse(OBJ)
  async rejectProposal(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: ProviderOpsReasonBody) { await this.svc.assertOn(); return this.svc.rejectProposal(u.sub, id, b.reason); }
  @SuperAdminOnly() @Put('agents/:sub') @ApiOperation({ summary: 'SA: set an ops agent\'s skills, capacity and availability' }) @ApiOkResponse(OBJ)
  async agent(@CurrentUser() u: AuthUser, @Param('sub') sub: string, @Body() b: ProviderOpsAgentBody) { await this.svc.assertOn(); return this.svc.upsertAgent(u.sub, sub, b); }
}
