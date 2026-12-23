import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Roles, type AuthUser } from '@kiorly/platform/common/auth';
import { CommercialOffersService, type Reply } from './commercial-offers.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
const OPS = ['ops_admin', 'kiorly_ops', 'super_admin', 'kiorly_admin', 'pricing_publisher'] as const;
const APPROVERS = ['super_admin', 'pricing_publisher'] as const;
const send = <T>(res: any, r: Reply<T>): T => { if (r.replay) res.setHeader('Idempotent-Replay', 'true'); return r.body; };

/** Kiorly side of ADR-212 rule 2, under the already workspace-classified admin/kiorly-offers prefix (an own classification entry is a platform-repo follow-up). Behind the flag `kiorly.commercial_offers` (OFF unless defined and ON). */
@ApiTags('ops')
@Controller('admin/kiorly-offers/commercial')
export class CommercialOffersAdminController {
  constructor(private readonly svc: CommercialOffersService) {}

  @Roles(...OPS) @Get() @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Offers of a contract with their decisions' })
  list(@Query('contractRef') contractRef?: string) { return this.svc.list(contractRef); }

  @Roles(...OPS) @Get('in-force') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'The accepted terms that bind a contract now (never a pending or rejected offer)' })
  inForce(@Query('contractRef') contractRef: string) { return this.svc.inForce(contractRef); }

  @Roles(...APPROVERS) @Post('baseline') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Record the contract current terms as accepted baseline v1 (idempotent)' })
  async baseline(@CurrentUser() u: AuthUser, @Body() b: any, @Res({ passthrough: true }) res: any) { return send(res, await this.svc.ensureBaseline(u, b)); }

  @Roles(...OPS) @Post() @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Create the next offer version as a draft (Idempotency-Key optional)' })
  async create(@CurrentUser() u: AuthUser, @Body() b: unknown, @Headers('idempotency-key') key: string | undefined, @Res({ passthrough: true }) res: any) { return send(res, await this.svc.create(u, b, key)); }

  @Roles(...OPS) @Post(':id/send') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Send a draft to the provider (notice, expiry and no-retroactivity rules)' })
  async sendOffer(@CurrentUser() u: AuthUser, @Param('id') id: string, @Headers('idempotency-key') key: string | undefined, @Res({ passthrough: true }) res: any) { return send(res, await this.svc.send(u, id, key)); }

  @Roles(...OPS) @Post(':id/withdraw') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Withdraw a draft or open offer, with a reason' })
  async withdraw(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: { reason?: string }, @Headers('idempotency-key') key: string | undefined, @Res({ passthrough: true }) res: any) { return send(res, await this.svc.withdraw(u, id, b?.reason, key)); }

  @Roles(...APPROVERS) @Post(':id/exceptions') @HttpCode(201) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Request an audited admin exception to record acceptance on behalf of the provider' })
  async exception(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: any, @Headers('idempotency-key') key: string | undefined, @Res({ passthrough: true }) res: any) { return send(res, await this.svc.requestException(u, id, b ?? {}, key)); }

  @Roles(...APPROVERS) @Post('exceptions/:exceptionId/approve') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'A different person approves the exception' })
  approve(@CurrentUser() u: AuthUser, @Param('exceptionId') eid: string) { return this.svc.approveException(u, eid); }

  @Roles(...APPROVERS) @Post(':id/exceptions/:exceptionId/accept') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'The requester records the acceptance with the approved exception (used once)' })
  accept(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('exceptionId') eid: string) { return this.svc.adminAccept(u, id, eid); }
}

/** Provider side: the named counterparty reads its offers and accepts or rejects. Authorisation is the offer's counterparty, not a role. */
@ApiTags('provider')
@Controller('commercial-offers')
export class CommercialOffersProviderController {
  constructor(private readonly svc: CommercialOffersService) {}

  @Get('mine') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Offers addressed to me, with their decisions' })
  mine(@CurrentUser() u: AuthUser) { return this.svc.list(undefined, u.sub); }

  @Post(':id/accept') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Accept an open offer (evidence stored; Idempotency-Key optional)' })
  async accept(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: { note?: string } | undefined, @Headers('idempotency-key') key: string | undefined, @Res({ passthrough: true }) res: any) {
    return send(res, await this.svc.decide(u, id, 'ACCEPT', { channel: 'PORTAL', sessionId: u.sid, note: b?.note }, key));
  }

  @Post(':id/reject') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Reject an open offer: the current terms stay' })
  async reject(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: { note?: string } | undefined, @Headers('idempotency-key') key: string | undefined, @Res({ passthrough: true }) res: any) {
    return send(res, await this.svc.decide(u, id, 'REJECT', { channel: 'PORTAL', sessionId: u.sid, note: b?.note }, key));
  }
}
