import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { Public } from '@kiorly/platform/common/auth';
import { SurveyService } from './survey.service';

export class SurveyAnswerBody {
  @IsInt() @Min(0) @Max(10) nps!: number;
  @IsOptional() @IsString() @MaxLength(1000) comment?: string;
}
const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;

/** Contracts 1.63.0: the shared survey page behind review-invitation links (public; the signed sv1 token is the only key; kiorly.survey_page). */
@ApiTags('survey')
@Controller('surveys')
export class SurveyController {
  constructor(private readonly svc: SurveyService) {}
  @Public() @Get(':token') @ApiOperation({ summary: 'The survey behind a signed link: organisation name, language, whether it was answered (404 SURVEY_INVALID, 410 SURVEY_EXPIRED)' }) @ApiOkResponse(OBJ)
  view(@Param('token') token: string) { return this.svc.view(token); }
  @Public() @Post(':token') @HttpCode(201) @ApiOperation({ summary: 'Answer the survey once: a 0-10 score and an optional comment, sent to the organisation (409 ALREADY_ANSWERED)' }) @ApiOkResponse(OBJ)
  answer(@Param('token') token: string, @Body() b: SurveyAnswerBody) { return this.svc.answer(token, b); }
}
