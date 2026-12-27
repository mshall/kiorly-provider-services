import { Body, Controller, UseGuards, Delete, Get, HttpCode, Param, Post, Put, Res } from '@nestjs/common';
import { ApiHeader, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import type { Response } from 'express';
import { AuthUser, CurrentUser } from '@kiorly/platform/common/auth';
import { ApplicantRateLimitGuard } from './applicant-rate-limit.guard';
import { AssistId } from './assist-header';
import { ApplicantPortalService } from './applicant-portal.service';
import { ConsultantService } from './consultant.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
const ASSIST = () => ApiHeader({ name: 'X-Kiorly-Assist', required: false, description: 'Kiorly support helping an applicant (an accepted assist grant id); the person acts as themselves, audited with onBehalfOf' });

export class ApplicantSetupBody {
  @IsOptional() @IsString() @MaxLength(2) market?: string;
  @IsOptional() @IsIn(['PROFESSIONAL', 'ORGANISATION']) providerType?: 'PROFESSIONAL' | 'ORGANISATION';
  @IsOptional() @IsString() @MaxLength(40) organizationType?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) verticals?: string[];
  @IsOptional() @IsIn(['A', 'B', 'C', 'D']) mode?: 'A' | 'B' | 'C' | 'D';
}
export class ApplicantSaveBody {
  @IsInt() version!: number;
  @IsOptional() @IsObject() setup?: ApplicantSetupBody;
  @IsOptional() @IsObject() answers?: Record<string, string | number>;
  @IsOptional() @IsIn(['ar', 'en', 'fr', 'es']) locale?: 'ar' | 'en' | 'fr' | 'es';
}
export class ApplicantStartBody { @IsOptional() @IsIn(['ar', 'en', 'fr', 'es']) locale?: 'ar' | 'en' | 'fr' | 'es' }
export class ApplicantUploadBody {
  @IsString() @MaxLength(60) taskKey!: string;
  @IsString() @MaxLength(200) fileName!: string;
  @IsString() @MaxLength(60) mimeType!: string;
  @IsString() contentBase64!: string;
}
export class ApplicantDeclarationBody { @IsOptional() @IsBoolean() declaration?: boolean }
export class ApplicantConfirmBody { @IsOptional() @IsBoolean() confirm?: boolean }
export class ApplicantAssistRedeemBody { @IsString() @MaxLength(12) code!: string }
export class ApplicantConsultantBody { @IsOptional() @IsString() @MaxLength(500) message?: string; @IsOptional() @IsBoolean() aiConsent?: boolean }

/** OB-14 self-service applicant portal (kiorly.provider_applicant_portal): any verified Passport account applies as a provider (AR/EN web). */
@ApiTags('applicant')
@UseGuards(ApplicantRateLimitGuard)
@Controller('applicant')
export class ApplicantPortalController {
  constructor(private readonly svc: ApplicantPortalService, private readonly consultant: ConsultantService) {}

  @Get('me') @ApiOperation({ summary: 'The applicant: account verification and the open application (setup, questions from the policy pack, documents, progress, status)' }) @ApiOkResponse(OBJ)
  me(@CurrentUser() u: AuthUser) { return this.svc.me(u); }
  @Post('drafts') @HttpCode(200) @ApiOperation({ summary: 'Start (or return) the one open application' }) @ApiOkResponse(OBJ)
  start(@CurrentUser() u: AuthUser, @Body() b: ApplicantStartBody) { return this.svc.start(u, b.locale); }
  @ASSIST() @Get('drafts/:id') @ApiOperation({ summary: 'One application (owner, or an assistant with a live grant)' }) @ApiOkResponse(OBJ)
  async get(@CurrentUser() u: AuthUser, @Param('id') id: string, @AssistId() assist?: string) { return this.svc.view(await this.svc.access(u, id, assist), u); }
  @ASSIST() @Put('drafts/:id') @ApiOperation({ summary: 'Autosave setup and answers (compare-and-set on version: 409 VERSION_CONFLICT returns the current state)' }) @ApiOkResponse(OBJ)
  save(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: ApplicantSaveBody, @AssistId() assist?: string) { return this.svc.save(u, id, b as never, assist); }
  @Post('drafts/:id/application') @HttpCode(200) @ApiOperation({ summary: 'Create the provider application from the setup (verified account; idempotent)' }) @ApiOkResponse(OBJ)
  create(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.createApplication(u, id); }
  @ASSIST() @Post('drafts/:id/documents') @HttpCode(201) @ApiOperation({ summary: 'Upload a document for one task (PDF/JPEG/PNG/HEIC up to 5 MB, type sniffed, malware-scanned; only clean files are stored)' }) @ApiOkResponse(OBJ)
  upload(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: ApplicantUploadBody, @AssistId() assist?: string) { return this.svc.upload(u, id, b, assist); }
  @ASSIST() @Get('drafts/:id/documents/:docId') @ApiOperation({ summary: 'Read back one of your uploads' }) @ApiOkResponse({ description: 'The file', schema: { type: 'string', format: 'binary' } })
  async file(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('docId') docId: string, @Res() res: Response, @AssistId() assist?: string) {
    const f = await this.svc.document(u, id, docId, assist);
    res.setHeader('content-type', f.mimeType); res.setHeader('content-disposition', `inline; filename="${f.fileName.replace(/"/g, '')}"`); res.setHeader('cache-control', 'private, no-store'); res.setHeader('x-content-type-options', 'nosniff');
    res.send(f.bytes);
  }
  @Post('drafts/:id/submit') @HttpCode(200) @ApiOperation({ summary: 'Submit with the declaration (applicant only; 422 APPLICATION_INCOMPLETE lists what is missing)' }) @ApiOkResponse(OBJ)
  submit(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: ApplicantDeclarationBody) { return this.svc.submit(u, id, b); }
  @Post('drafts/:id/resubmit') @HttpCode(200) @ApiOperation({ summary: 'Send corrections back after Kiorly asked for changes' }) @ApiOkResponse(OBJ)
  resubmit(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.resubmit(u, id); }
  @Post('drafts/:id/withdraw') @HttpCode(200) @ApiOperation({ summary: 'Withdraw (applicant only, confirm: true)' }) @ApiOkResponse(OBJ)
  withdraw(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: ApplicantConfirmBody) { return this.svc.withdraw(u, id, b); }
  @Post('drafts/:id/assist-codes') @HttpCode(201) @ApiOperation({ summary: 'Assisted onboarding: a one-time code (30 min) the applicant reads to Kiorly support' }) @ApiOkResponse(OBJ)
  code(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.createAssistCode(u, id); }
  @Delete('drafts/:id/assists/:assistId') @ApiOperation({ summary: 'Stop a support person helping' }) @ApiOkResponse(OBJ)
  revoke(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('assistId') assistId: string) { return this.svc.revokeAssist(u, id, assistId); }
  @Post('assist/redeem') @HttpCode(200) @ApiOperation({ summary: 'Kiorly support: redeem an applicant\'s code (then help as yourself for 24 h)' }) @ApiOkResponse(OBJ)
  redeem(@CurrentUser() u: AuthUser, @Body() b: ApplicantAssistRedeemBody) { return this.svc.redeemAssistCode(u, b.code); }
  @ASSIST() @Post('drafts/:id/consultant') @HttpCode(200) @ApiOperation({ summary: 'OB-35: the next steps. With kiorly.onboarding_ai_consultant OFF (default) a deterministic checklist; ON, a non-clinical consultant that only reads and proposes' }) @ApiOkResponse(OBJ)
  ask(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: ApplicantConsultantBody, @AssistId() assist?: string) { return this.consultant.ask(u, id, b.message, assist, b.aiConsent === true); }
  @Post('drafts/:id/consultant/proposals/:pid/apply') @HttpCode(200) @ApiOperation({ summary: 'OB-35: the applicant confirms a suggested answer (applied through autosave)' }) @ApiOkResponse(OBJ)
  applyProposal(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('pid') pid: string) { return this.consultant.apply(u, id, pid); }
  @Post('drafts/:id/consultant/proposals/:pid/discard') @HttpCode(200) @ApiOperation({ summary: 'OB-35: the applicant discards a suggestion' }) @ApiOkResponse(OBJ)
  discardProposal(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('pid') pid: string) { return this.consultant.discard(u, id, pid); }
  @Get('assist') @ApiOperation({ summary: 'Kiorly support: applications you are helping now' }) @ApiOkResponse({ schema: { type: 'array', items: { type: 'object', additionalProperties: true } } })
  assists(@CurrentUser() u: AuthUser) { return this.svc.myAssists(u); }
}
