import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsArray, IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import type { Response } from 'express';
import { AuthUser, CurrentUser, OpsOnly } from '@kiorly/platform/common/auth';
import { badRequest } from '@kiorly/platform/common/errors';
import { ProviderApplicationsService } from './provider-applications.service';
import { ProviderKycKybService } from './provider-kyc-kyb.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } };
const ARR = { schema: { type: 'array', items: { type: 'object', additionalProperties: true } } };
class ProviderApplicationCreateBody {
  @IsString() @MaxLength(128) orgRef!: string; @IsString() @MaxLength(2) market!: string; @IsArray() @IsString({ each: true }) verticals!: string[];
  @IsString() @MaxLength(40) organizationType!: string; @IsString() @MaxLength(40) operatingMode!: string; @IsOptional() @IsString() @MaxLength(128) partnerConnectionId?: string;
}
class ProviderApplicationEvidenceBody { @IsString() @MaxLength(200) evidenceRef!: string }
class ProviderApplicationDecisionBody { @IsIn(['VERIFIED', 'REJECTED', 'UNVERIFIED']) decision!: 'VERIFIED' | 'REJECTED' | 'UNVERIFIED'; @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) expiresOn?: string }
class ProviderApplicationAttachBody { @IsString() @MaxLength(128) partnerConnectionId!: string }
class ProviderApplicationKybOwner { @IsString() @MaxLength(128) personRef!: string; @IsOptional() sharePercent?: number }
class ProviderApplicationKybBody { @IsString() @MaxLength(40) legalForm!: string; @IsOptional() @IsString() @MaxLength(200) commercialRegistrationEvidenceRef?: string; @IsOptional() @IsString() @MaxLength(200) taxCardEvidenceRef?: string; @IsArray() beneficialOwners!: ProviderApplicationKybOwner[] }
class ProviderApplicationKycBody { @IsString() @MaxLength(128) personRef!: string; @IsString() @MaxLength(100) givenName!: string; @IsString() @MaxLength(100) familyName!: string }
class ProviderApplicationLapseBody { @IsIn(['EXPIRED', 'REVOKED']) to!: 'EXPIRED' | 'REVOKED' }
class ProviderApplicationTransitionBody {
  @IsString() @MaxLength(40) to!: string; @IsOptional() @IsString() @MaxLength(300) reason?: string;
  /** D-67: applicant-facing public-safe rejection reason; only valid with to=REJECTED (never free text or internal codes). */
  @IsOptional() @IsString() @MaxLength(80) applicantReasonCode?: string;
}

/**
 * OB-09 provider applications (contracts 1.72.0, the provider-onboarding OpenAPI document v1). Operator routes today; applicant self-service arrives with the portal (OB-14).
 * A task is VERIFIED only by a person here (FIXTURE, OCR or AI never verify), and activation is decided server side by the engine (OB-11).
 */
@ApiTags('provider-applications')
@OpsOnly()
@Controller('provider-applications')
export class ProviderApplicationsController {
  constructor(private readonly svc: ProviderApplicationsService, private readonly kyx: ProviderKycKybService) {}

  @Post() @ApiOperation({ summary: 'OP: create (or replay) a provider application; Idempotency-Key header required' }) @ApiOkResponse(OBJ)
  async create(@CurrentUser() u: AuthUser, @Headers('idempotency-key') key: string | undefined, @Body() b: ProviderApplicationCreateBody, @Res({ passthrough: true }) res: Response) {
    const r = await this.svc.create(u.sub, key, b); res.status(r.replay ? 200 : 201); return r.application;
  }
  @Get() @ApiOperation({ summary: 'OP: provider applications (newest first), optional ?status= and ?orgRef=' }) @ApiOkResponse(ARR)
  list(@Query('status') status?: string, @Query('orgRef') orgRef?: string) { return this.svc.list({ status, orgRef }); }
  @Get(':id') @ApiOperation({ summary: 'OP: one provider application' }) @ApiOkResponse(OBJ) get(@Param('id') id: string) { return this.svc.get(id); }
  @Post(':id/submit') @HttpCode(200) @ApiOperation({ summary: 'OP: submit the application (engine transition)' }) @ApiOkResponse(OBJ)
  submit(@CurrentUser() u: AuthUser, @Param('id') id: string, @Headers('idempotency-key') key?: string) { return this.svc.submit(u.sub, id, key); }
  @Post(':id/transitions') @HttpCode(200) @ApiOperation({ summary: 'OP: move the application to another status; the engine refuses an illegal transition (409); a rejection may carry applicantReasonCode from the public vocabulary' }) @ApiOkResponse(OBJ)
  transition(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: ProviderApplicationTransitionBody, @Headers('idempotency-key') key?: string) {
    if (b.applicantReasonCode !== undefined) {
      if (b.to !== 'REJECTED') throw badRequest('APPLICANT_REASON_NOT_ALLOWED', 'applicantReasonCode is only valid when rejecting an application');
      return this.svc.rejectApplication(u.sub, id, b.applicantReasonCode, key);
    }
    return this.svc.command(u.sub, id, { type: 'TRANSITION', to: b.to as never, reason: b.reason }, key);
  }
  @Post(':id/tasks/:taskKey/evidence') @HttpCode(200) @ApiOperation({ summary: 'OP: attach evidence to a task; it then waits for a person' }) @ApiOkResponse(OBJ)
  evidence(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('taskKey') taskKey: string, @Body() b: ProviderApplicationEvidenceBody, @Headers('idempotency-key') key?: string) { return this.svc.attachEvidence(u.sub, id, taskKey, b.evidenceRef, key); }
  @Post(':id/tasks/:taskKey/decision') @HttpCode(200) @ApiOperation({ summary: 'OP: a person verifies or rejects a task (the only way a task becomes VERIFIED)' }) @ApiOkResponse(OBJ)
  decide(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('taskKey') taskKey: string, @Body() b: ProviderApplicationDecisionBody, @Headers('idempotency-key') key?: string) { return this.svc.decideTask(u.sub, id, taskKey, b.decision, b.expiresOn, key); }
  @Post(':id/tasks/:taskKey/lapse') @HttpCode(200) @ApiOperation({ summary: 'OP: a verified credential expired or was revoked (OB-18): restricts only the capabilities it backs' }) @ApiOkResponse(OBJ)
  lapse(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('taskKey') taskKey: string, @Body() b: ProviderApplicationLapseBody, @Headers('idempotency-key') key?: string) { return this.svc.lapseCredential(u.sub, id, taskKey, b.to, key); }
  @Post(':id/attach-connection') @HttpCode(200) @ApiOperation({ summary: 'OP: attach an existing partner connection to this application (one way; go-live then follows the activation gates)' }) @ApiOkResponse(OBJ)
  attach(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: ProviderApplicationAttachBody) { return this.svc.attachConnection(u.sub, id, b.partnerConnectionId); }
  @Get(':id/verification') @ApiOperation({ summary: 'OP: KYC and KYB of the application (recommendations only; a person decides) (OB-10)' }) @ApiOkResponse(OBJ)
  verification(@Param('id') id: string) { return this.kyx.view(id); }
  @Post(':id/kyb') @HttpCode(200) @ApiOperation({ summary: 'OP: record KYB: legal form, commercial registration and tax card evidence (document only), beneficial owners (OB-10)' }) @ApiOkResponse(OBJ)
  kyb(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: ProviderApplicationKybBody) { return this.kyx.recordKyb(u.sub, id, b); }
  @Post(':id/kyc') @HttpCode(200) @ApiOperation({ summary: 'OP: start a KYC check of one person on the kyc_identity port (wiring KX_WIRE_KYC_IDENTITY; mock adapters only) (OB-10)' }) @ApiOkResponse(OBJ)
  kyc(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: ProviderApplicationKycBody) { return this.kyx.startKyc(u.sub, id, b); }
  @Post(':id/kyc/:checkId/refresh') @HttpCode(200) @ApiOperation({ summary: 'OP: read the KYC result; REVIEW or REJECT adds a risk signal, nothing is ever verified by it (OB-10)' }) @ApiOkResponse(OBJ)
  kycRefresh(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('checkId') checkId: string) { return this.kyx.refreshKyc(u.sub, id, checkId); }
  @Get(':id/activation-gates') @ApiOperation({ summary: 'OP: the five activation gates with reason codes (server-side decision, OB-11)' }) @ApiOkResponse(OBJ)
  gates(@Param('id') id: string) { return this.svc.activation(id); }
}
