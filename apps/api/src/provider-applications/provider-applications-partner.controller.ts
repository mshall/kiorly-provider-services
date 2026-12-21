import { Body, Controller, Get, Headers, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsArray, IsOptional, IsString, MaxLength } from 'class-validator';
import type { Response } from 'express';
import { Public } from '@kiorly/platform/common/auth';
import { notFound } from '@kiorly/platform/common/errors';
import { PassportPartnerAuthService, type PassportPartnerReq } from '@kiorly/platform/passport/passport-public';
import { ProviderApplicationsService } from './provider-applications.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } };
class PartnerProviderApplicationCreateBody {
  @IsString() @MaxLength(2) market!: string; @IsArray() @IsString({ each: true }) verticals!: string[]; @IsString() @MaxLength(40) organizationType!: string; @IsString() @MaxLength(40) operatingMode!: string;
  @IsOptional() @IsString() @MaxLength(128) parentApplicationId?: string | null; @IsOptional() @IsString() @MaxLength(128) partnerConnectionId?: string | null;
}
class PartnerProviderApplicationEvidenceBody { @IsString() @MaxLength(200) evidenceRef!: string }

/**
 * Product-facing provider application API (contracts 1.78.0, the provider-onboarding OpenAPI document v1, base /api/v1/partners/v1). Signed with the Kiorly request
 * signature; the organisation is ALWAYS the authenticated one (X-Kiorly-Org-Ref for the Clinic and multi-centre products), never a body field, and another
 * organisation's application is 404. Products may create, read, submit and attach evidence; only Kiorly ops verify tasks (person-only) and decide activation.
 */
@ApiTags('provider-applications-partner')
@Public()
@Controller('partners/v1/provider-applications')
export class ProviderApplicationsPartnerController {
  constructor(private readonly svc: ProviderApplicationsService, private readonly auth: PassportPartnerAuthService) {}

  private async who(req: PassportPartnerReq) {
    const a = await this.auth.authenticate(req, { tenantOrgRef: true });
    const orgRef = a.tenantOrgRef ?? a.orgRef;
    return { orgRef, actor: `${a.product}:${orgRef}`.slice(0, 128) };
  }
  private async own(req: PassportPartnerReq, id: string) {
    const w = await this.who(req);
    const app = await this.svc.get(id).catch(() => null);
    if (!app || app.orgRef !== w.orgRef) throw notFound('APPLICATION_NOT_FOUND', 'Provider application not found');
    return w;
  }

  @Post() @ApiOperation({ summary: 'PARTNER (signed): create or replay the authenticated organisation\'s application; Idempotency-Key required' }) @ApiOkResponse(OBJ)
  async create(@Req() req: PassportPartnerReq, @Headers('idempotency-key') key: string | undefined, @Body() b: PartnerProviderApplicationCreateBody, @Res({ passthrough: true }) res: Response) {
    const w = await this.who(req);
    const r = await this.svc.create(w.actor, key, { ...b, orgRef: w.orgRef }, 'PARTNER');
    res.status(r.replay ? 200 : 201); return r.application;
  }
  @Get(':id') @ApiOperation({ summary: 'PARTNER (signed): one application of the authenticated organisation' }) @ApiOkResponse(OBJ)
  async get(@Req() req: PassportPartnerReq, @Param('id') id: string) { await this.own(req, id); return this.svc.get(id); }
  @Post(':id/submit') @HttpCode(200) @ApiOperation({ summary: 'PARTNER (signed): submit the application' }) @ApiOkResponse(OBJ)
  async submit(@Req() req: PassportPartnerReq, @Param('id') id: string, @Headers('idempotency-key') key?: string) { const w = await this.own(req, id); return this.svc.submit(w.actor, id, key, 'PARTNER'); }
  @Post(':id/tasks/:taskKey/evidence') @HttpCode(200) @ApiOperation({ summary: 'PARTNER (signed): attach evidence to a task; a Kiorly person verifies it' }) @ApiOkResponse(OBJ)
  async evidence(@Req() req: PassportPartnerReq, @Param('id') id: string, @Param('taskKey') taskKey: string, @Body() b: PartnerProviderApplicationEvidenceBody, @Headers('idempotency-key') key?: string) {
    const w = await this.own(req, id); return this.svc.attachEvidence(w.actor, id, taskKey, b.evidenceRef, key, 'PARTNER');
  }
  @Get(':id/activation-gates') @ApiOperation({ summary: 'PARTNER (signed): the activation decision (risk, unmet requirements, gates with reason codes)' }) @ApiOkResponse(OBJ)
  async gates(@Req() req: PassportPartnerReq, @Param('id') id: string) { await this.own(req, id); return this.svc.activation(id); }
}
