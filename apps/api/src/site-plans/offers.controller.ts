import { Body, Controller, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Roles, type AuthUser } from '@kiorly/platform/common/auth';
import { OffersService } from './offers.service';
import { SitePlansService } from './site-plans.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
/** Everyone who may look at or draft an offer; the service decides per action (a publisher is never the proposer). */
const OFFER_ROLES = ['ops_admin', 'kiorly_ops', 'marketing', 'kiorly_marketing', 'super_admin', 'kiorly_admin', 'pricing_publisher'] as const;

/** Offers: configured by country, currency, sector, channel, plan, billing period and effective period; proposed, previewed, approved by a different person, audited and rolled back. */
@ApiTags('ops')
@Controller('admin/kiorly-offers')
export class OffersAdminController {
  constructor(private readonly offers: OffersService, private readonly plans: SitePlansService) {}

  @Roles(...OFFER_ROLES) @Get() @ApiOkResponse(OBJ) @ApiOperation({ summary: 'All offers with their history' })
  list(@CurrentUser() u: AuthUser) { return this.offers.list(u); }

  @Roles(...OFFER_ROLES) @Post() @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Create a draft offer. Nothing is published' })
  create(@CurrentUser() u: AuthUser, @Body() b: unknown) { return this.offers.create(u, b); }

  @Roles(...OFFER_ROLES) @Post('preview') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Preview an offer body against the live catalogue: per plan and period, before and after. Writes nothing' })
  async previewBody(@CurrentUser() u: AuthUser, @Body() b: unknown) { return this.offers.preview(u, b, await this.plans.publicPlans()); }

  @Roles(...OFFER_ROLES) @Get(':id/preview') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Preview a stored offer against the live catalogue' })
  async preview(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.offers.preview(u, id, await this.plans.publicPlans()); }

  @Roles(...OFFER_ROLES) @Patch(':id') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Edit a draft' })
  edit(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: unknown) { return this.offers.edit(u, id, b); }

  @Roles(...OFFER_ROLES) @Post(':id/submit') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Submit a draft for approval' })
  submit(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.offers.submit(u, id); }

  @Roles(...OFFER_ROLES) @Post(':id/withdraw') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Withdraw a draft or a pending offer' })
  withdraw(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.offers.withdraw(u, id); }

  @Roles('super_admin', 'pricing_publisher') @Post(':id/approve') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'A publisher other than the proposer approves and publishes (future start, no overlap)' })
  approve(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b?: { note?: unknown }) { return this.offers.approve(u, id, b?.note); }

  @Roles('super_admin', 'pricing_publisher') @Post(':id/reject') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'A publisher other than the proposer rejects' })
  reject(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b?: { note?: unknown }) { return this.offers.reject(u, id, b?.note); }

  @Roles('super_admin', 'pricing_publisher') @Post(':id/rollback') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Take a published offer out now, with a reason. Prices and existing subscriptions are untouched' })
  rollback(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b?: { note?: unknown }) { return this.offers.rollback(u, id, b?.note); }
}
