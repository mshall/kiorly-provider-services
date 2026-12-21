import { BadRequestException, Body, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsIn, IsInt, IsObject, IsOptional, IsString, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { AuthUser, CurrentUser, OpsOnly, SuperAdminOnly } from '@kiorly/platform/common/auth';
import { EnterpriseOnboardingService } from './enterprise.service';
import { ProvisioningService } from './provisioning.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } };
const ARR = { schema: { type: 'array', items: { type: 'object', additionalProperties: true } } };
class ProvisioningSimulateBody { @IsString() @MaxLength(40) step!: string; @IsIn(['RETRYABLE', 'FATAL', 'COMPENSATION']) mode!: 'RETRYABLE' | 'FATAL' | 'COMPENSATION'; @IsInt() @Min(1) @Max(5) times!: number; @IsOptional() @IsString() @MaxLength(20) vertical?: string }
class ProvisioningStartBody { @IsOptional() @IsObject() @ValidateNested() @Type(() => ProvisioningSimulateBody) simulate?: ProvisioningSimulateBody }
class EnterpriseCreateBody { @IsString() @MaxLength(128) parentApplicationId!: string; @IsOptional() @IsString() @MaxLength(160) label?: string }
class EnterpriseRosterBody { @IsString() @MaxLength(200) name!: string; @IsString() contentBase64!: string }
class EnterpriseApproveBody { @IsString() @MaxLength(80) reportHash!: string }
class EnterpriseReasonBody { @IsString() @MaxLength(300) reason!: string }

/** OB-21 provisioning orchestration (kiorly.provider_provisioning) and Mode D enterprise onboarding (kiorly.enterprise_onboarding). Reads stay open while the flags are OFF. */
@ApiTags('provider-provisioning')
@OpsOnly()
@Controller('admin/provisioning')
export class ProviderProvisioningController {
  constructor(private readonly svc: ProvisioningService) {}
  @Get('templates') @ApiOperation({ summary: 'OP: versioned provisioning templates per vertical (with hash)' }) @ApiOkResponse(ARR) templates() { return this.svc.templates(); }
  @Get('metrics') @ApiOperation({ summary: 'OP: runs by status and the most failing steps' }) @ApiOkResponse(OBJ) metrics() { return this.svc.metrics(); }
  @Get('runs') @ApiOperation({ summary: 'OP: provisioning runs with their steps; ?applicationId ?status ?enterpriseId' }) @ApiOkResponse(ARR) runs(@Query() q: Record<string, string>) { return this.svc.runs(q); }
  @Get('runs/:id') @ApiOperation({ summary: 'OP: one run with its steps' }) @ApiOkResponse(OBJ) run(@Param('id') id: string) { return this.svc.run(id); }
  @Post('applications/:id/start') @HttpCode(200) @ApiOperation({ summary: 'OP: provision an application in PROVISIONING (idempotent); `simulate` arms a mock fault outside production' }) @ApiOkResponse(OBJ)
  async start(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: ProvisioningStartBody) { await this.svc.assertOn(); return this.svc.start(u.sub, id, { simulate: b.simulate }); }
  @Post('applications/:id/retry') @HttpCode(200) @ApiOperation({ summary: 'OP: finish pending compensations, resume a stopped run, or start a new attempt' }) @ApiOkResponse(OBJ)
  async retry(@CurrentUser() u: AuthUser, @Param('id') id: string) { await this.svc.assertOn(); return this.svc.retry(u.sub, id); }
}

@ApiTags('provider-provisioning')
@OpsOnly()
@Controller('admin/enterprise-onboarding')
export class EnterpriseOnboardingController {
  constructor(private readonly svc: EnterpriseOnboardingService) {}
  @Get() @ApiOperation({ summary: 'OP: enterprise onboardings (newest first)' }) @ApiOkResponse(ARR) list() { return this.svc.list(); }
  @Get(':id') @ApiOperation({ summary: 'OP: one enterprise onboarding with its units' }) @ApiOkResponse(OBJ) get(@Param('id') id: string) { return this.svc.get(id); }
  @Get(':id/report') @ApiOperation({ summary: 'OP: dry-run plan (units, reused evidence and why not) and the hash to approve' }) @ApiOkResponse(OBJ) report(@Param('id') id: string) { return this.svc.report(id); }
  @Post() @HttpCode(201) @ApiOperation({ summary: 'OP: start an enterprise onboarding under a parent application' }) @ApiOkResponse(OBJ)
  async create(@CurrentUser() u: AuthUser, @Body() b: EnterpriseCreateBody) { await this.svc.assertOn(); return this.svc.create(u.sub, b); }
  @Post(':id/roster') @HttpCode(200) @ApiOperation({ summary: 'OP: upload the roster (CSV or XLSX) through the import quarantine; JSON {name, contentBase64} or octet-stream with ?name=' }) @ApiOkResponse(OBJ)
  async roster(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() req: { body: unknown }, @Query('name') qname?: string) {
    await this.svc.assertOn();
    if (Buffer.isBuffer(req.body)) { if (!qname) throw new BadRequestException({ code: 'NAME_REQUIRED', message: 'NAME_REQUIRED' }); return this.svc.uploadRoster(u.sub, id, qname, req.body.toString('base64')); }
    const b = req.body as EnterpriseRosterBody; if (!b || typeof b.name !== 'string' || typeof b.contentBase64 !== 'string') throw new BadRequestException({ code: 'BAD_UPLOAD', message: 'BAD_UPLOAD' });
    return this.svc.uploadRoster(u.sub, id, b.name, b.contentBase64);
  }
  @Post(':id/request') @HttpCode(200) @ApiOperation({ summary: 'OP: ask for approval of the plan (two-person rule step 1)' }) @ApiOkResponse(OBJ)
  async request(@CurrentUser() u: AuthUser, @Param('id') id: string) { await this.svc.assertOn(); return this.svc.request(u.sub, id); }
  @SuperAdminOnly() @Post(':id/approve') @HttpCode(200) @ApiOperation({ summary: 'SA: approve the exact report hash (not the creator or requester)' }) @ApiOkResponse(OBJ)
  async approve(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: EnterpriseApproveBody) { await this.svc.assertOn(); return this.svc.approve(u.sub, id, b.reportHash); }
  @SuperAdminOnly() @Post(':id/reject') @HttpCode(200) @ApiOperation({ summary: 'SA: send the plan back with a reason' }) @ApiOkResponse(OBJ)
  async reject(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: EnterpriseReasonBody) { await this.svc.assertOn(); return this.svc.reject(u.sub, id, b.reason); }
  @SuperAdminOnly() @Post(':id/execute') @HttpCode(200) @ApiOperation({ summary: 'SA: create and submit the unit applications (again: only failed or pending units)' }) @ApiOkResponse(OBJ)
  async execute(@CurrentUser() u: AuthUser, @Param('id') id: string) { await this.svc.assertOn(); return this.svc.execute(u.sub, id); }
  @SuperAdminOnly() @Post(':id/provision') @HttpCode(200) @ApiOperation({ summary: 'SA: provision every unit whose application reached PROVISIONING' }) @ApiOkResponse(OBJ)
  async provision(@CurrentUser() u: AuthUser, @Param('id') id: string) { await this.svc.assertOn(); return this.svc.provisionReady(u.sub, id); }
}
