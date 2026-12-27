import { Body, Controller, UseGuards, Get, Headers, HttpCode, Param, Post } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsString, MaxLength } from 'class-validator';
import { AuthUser, CurrentUser } from '@kiorly/platform/common/auth';
import { ApplicantRateLimitGuard } from './applicant-rate-limit.guard';
import { ApplicantMeService } from './applicant-me.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
class MeUploadBody {
  @IsString() @MaxLength(60) taskKey!: string; @IsString() @MaxLength(200) fileName!: string; @IsString() @MaxLength(60) mimeType!: string; @IsString() contentBase64!: string;
}
class MeEvidenceBody { @IsString() @MaxLength(200) evidenceRef!: string }

/**
 * F-02 applicant routes of the Business mobile onboarding client (contract: provider-onboarding OpenAPI v1, applicant side OB-14). The signed-in person only sees
 * and changes the applications of their own portal draft. Verification and activation stay with Kiorly people; nothing here can verify a task.
 */
@ApiTags('applicant')
@UseGuards(ApplicantRateLimitGuard)
@Controller('me/provider-applications')
export class ApplicantMeController {
  constructor(private readonly svc: ApplicantMeService) {}

  @Get() @ApiOperation({ summary: 'Your provider applications (applicant side)' }) @ApiOkResponse(OBJ)
  list(@CurrentUser() u: AuthUser) { return this.svc.list(u); }
  @Get(':id/activation-gates') @ApiOperation({ summary: 'Activation gates of your application, with reason codes' }) @ApiOkResponse(OBJ)
  gates(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.gates(u, id); }
  @Post(':id/documents') @HttpCode(201) @ApiOperation({ summary: 'Upload one document (JSON with base64 content, up to 5 MB, scanned); returns the evidence reference' }) @ApiOkResponse(OBJ)
  upload(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: MeUploadBody) { return this.svc.upload(u, id, b); }
  @Post(':id/tasks/:taskKey/evidence') @HttpCode(200) @ApiOperation({ summary: 'Attach one of your uploads to a task; a Kiorly person verifies it' }) @ApiOkResponse(OBJ)
  evidence(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('taskKey') taskKey: string, @Body() b: MeEvidenceBody, @Headers('idempotency-key') key?: string) { return this.svc.attachEvidence(u, id, taskKey, b.evidenceRef, key); }
}
