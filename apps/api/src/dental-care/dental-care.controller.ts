import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Post } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { badRequest } from '@kiorly/platform/common/errors';
import { AuthUser, CurrentUser } from '@kiorly/platform/common/auth';
import { RequiresFlag } from '@kiorly/platform/control-plane/control-plane-public';
import { DentalCareService } from './dental-care.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
export class DentalLinkBody { @IsString() @MaxLength(80) orgRef!: string; @IsString() @MaxLength(20) code!: string }
export class DentalInvoicePaymentBody {
  @IsIn(['card', 'wallet', 'cash_reference', 'bank_transfer', 'qr', 'bnpl']) method!: string;
  @IsOptional() @IsInt() @Min(1) @Max(2_147_483_647) amountMinor?: number;
  @IsOptional() @IsIn(['web', 'ios', 'android']) channel?: 'web' | 'ios' | 'android';
  @IsOptional() @IsString() @MaxLength(500) @Matches(/^https:\/\//) returnUrl?: string;
}
export class DentalRequestBody { @IsOptional() @IsString() @MaxLength(200) note?: string }
/** Payments pass the patient's key through (same key = same answer at the clinic); a payment without one is refused, never given a generated key. */
const payKey = (h?: string) => { if (!h || !/^[A-Za-z0-9_.:~-]{8,120}$/.test(h)) throw badRequest('IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key (8-120 characters) is required'); return h; };
const key = (h?: string) => (h && /^[A-Za-z0-9_.:~-]{8,120}$/.test(h) ? h : `kx-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);

/** Patient app plane for Kiorly Dental. Link, read and request are behind the launch-locked `dental.patient_app`; listing and revoking your own links is always possible. */
@ApiTags('dental-care')
@Controller()
export class DentalCareController {
  constructor(private readonly svc: DentalCareService) {}
  @Post('me/dental/links') @HttpCode(201) @RequiresFlag('dental.patient_app') @ApiOperation({ summary: 'Link my account to my dental clinic record with the one-time code the clinic gave me' }) @ApiOkResponse(OBJ)
  link(@CurrentUser() u: AuthUser, @Body() b: DentalLinkBody, @Headers('idempotency-key') k?: string) { return this.svc.link(u.sub, b, key(k)); }
  @Get('me/dental/links') @ApiOperation({ summary: 'My linked dental clinics' }) @ApiOkResponse(OBJ)
  links(@CurrentUser() u: AuthUser) { return this.svc.links(u.sub).then((items) => ({ items })); }
  @Get('me/dental') @RequiresFlag('dental.patient_app') @ApiOperation({ summary: 'My dental care: plan, visits and recalls from each linked clinic (read live, never stored)' }) @ApiOkResponse(OBJ)
  home(@CurrentUser() u: AuthUser) { return this.svc.home(u.sub); }
  @Post('me/dental/links/:id/appointment-request') @HttpCode(200) @RequiresFlag('dental.patient_app') @ApiOperation({ summary: 'Ask the clinic for a visit (the clinic books it; nothing is booked by the app)' }) @ApiOkResponse(OBJ)
  request(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: DentalRequestBody, @Headers('idempotency-key') k?: string) { return this.svc.requestAppointment(u.sub, id, b?.note, key(k)); }
  @Delete('me/dental/links/:id') @HttpCode(200) @ApiOperation({ summary: 'Unlink a clinic (always allowed)' }) @ApiOkResponse(OBJ)
  revoke(@CurrentUser() u: AuthUser, @Param('id') id: string, @Headers('idempotency-key') k?: string) { return this.svc.revoke(u.sub, id, key(k)); }

  // WS5 Kiorly Pay on the clinic's invoices, through the patient's own link (Kiorly Dental's own answers, passed through). Behind dental.patient_app here and dental.kiorly_pay at the practice.
  @Get('me/dental/links/:id/invoices') @RequiresFlag('dental.patient_app') @ApiOperation({ summary: 'My open invoices at this clinic, with what can still be paid online' }) @ApiOkResponse(OBJ)
  invoices(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.invoices(u.sub, id); }
  @Post('me/dental/links/:id/invoices/:invoiceId/payments') @HttpCode(201) @RequiresFlag('dental.patient_app') @ApiOperation({ summary: 'Pay an invoice (whole balance or amountMinor) with a method family; answers with the checkout action. Idempotency-Key required' }) @ApiOkResponse(OBJ)
  pay(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('invoiceId') invoiceId: string, @Body() b: DentalInvoicePaymentBody, @Headers('idempotency-key') k?: string) { return this.svc.startPayment(u.sub, id, invoiceId, b, payKey(k)); }
  @Get('me/dental/links/:id/payments') @RequiresFlag('dental.patient_app') @ApiOperation({ summary: 'My online payments at this clinic and their refunds' }) @ApiOkResponse(OBJ)
  payments(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.payments(u.sub, id); }
  @Get('me/dental/links/:id/payments/:intentId') @RequiresFlag('dental.patient_app') @ApiOperation({ summary: 'One payment: status from the clinic (moved only by its signed Kiorly Pay callback)' }) @ApiOkResponse(OBJ)
  payment(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('intentId') intentId: string) { return this.svc.payment(u.sub, id, intentId); }
  @Get('me/dental/links/:id/refunds') @RequiresFlag('dental.patient_app') @ApiOperation({ summary: 'My refunds at this clinic' }) @ApiOkResponse(OBJ)
  refunds(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.refunds(u.sub, id); }
}
