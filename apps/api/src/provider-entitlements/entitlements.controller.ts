import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, OPS_ROLES, Roles, StepUp, SUPER_ADMIN_ROLES } from '@kiorly/platform/common/auth';
import { badRequest, conflict, forbidden, notFound } from '@kiorly/platform/common/errors';
import { DomainError, type Actor } from '../provider-domains/provider-domains-public';
import { ProviderEntitlementsGuard } from './entitlements.guard';
import { CommercialError, ProviderEntitlementsService, type OperatorAction } from './entitlements.service';
import { PLANS, type Plan, type PlanInput } from './plan-matrix';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
type B = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const opsActor = (u: AuthUser): Actor => ({ sub: u.sub, organizationIds: [], ops: true });
const wrap = async <T>(p: Promise<T>): Promise<T> => {
  try { return await p; } catch (e) {
    if (e instanceof CommercialError) {
      const x = { code: e.code, ...(e.detail ?? {}) };
      if (e.code === 'FORBIDDEN') throw forbidden(e.code, e.message, x);
      if (e.code === 'MATRIX_NOT_APPROVED_FOR_ENV') throw forbidden(e.code, e.message, x);
      if (e.code === 'NO_PREVIOUS_PLAN') throw conflict(e.code, e.message, x);
      throw badRequest(e.code, e.message, x);
    }
    if (e instanceof DomainError) {
      const x = { code: e.code, ...(e.detail ?? {}) };
      if (e.code === 'FORBIDDEN') throw forbidden(e.code, e.message, x);
      if (e.code === 'SITE_NOT_FOUND' || e.code === 'BINDING_NOT_FOUND') throw notFound(e.code, e.message);
      if (['ILLEGAL_TRANSITION', 'CONFLICT_RETRY', 'CUSTOM_HOST_LIMIT'].includes(e.code)) throw conflict(e.code, e.message, x);
      throw badRequest(e.code, e.message, x);
    }
    throw e;
  }
};
const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);
function planInput(b: B): PlanInput {
  const plan = str(b.plan).toUpperCase();
  if (!(PLANS as readonly string[]).includes(plan)) throw badRequest('PLAN_UNKNOWN', 'plan must be one of ' + PLANS.join(', '));
  const a = (b.addons ?? {}) as B; const t = b.enterpriseTerm as B | undefined; const ex = b.exception as B | undefined;
  return {
    plan: plan as Plan,
    addons: { customDomain: a.customDomain === true, extraDomains: num(a.extraDomains) ?? 0 },
    ...(t ? { enterpriseTerm: { domains: num(t.domains) ?? 0, contractId: str(t.contractId) } } : {}),
    ...(ex ? { exception: { reason: str(ex.reason), approvedBy: str(ex.approvedBy), ...(ex.customDomain ? { customDomain: str(ex.customDomain).toUpperCase() as never } : {}), ...(num(ex.maxCustomHosts) !== undefined ? { maxCustomHosts: num(ex.maxCustomHosts) } : {}), expiresAt: str(ex.expiresAt) || null } } : {}),
    brandingRemovalContractId: str(b.brandingRemovalContractId) || null,
    marketplaceEligible: b.marketplaceEligible === true, marketplaceConsent: b.marketplaceConsent === true,
  };
}

/**
 * V5-E commercial controls and Control Center operator view. Platform staff only; the route prefix is already tagged to the Business workspace.
 * Reads: any ops role. Plan changes and cost figures: Control Center super roles (plan changes also need a fresh MFA step-up). No patient data, no certificate keys.
 */
@ApiTags('provider-domains')
@UseGuards(ProviderEntitlementsGuard)
@Roles(...OPS_ROLES)
@Controller('admin/provider-domains/commercial')
export class ProviderEntitlementsAdminController {
  constructor(private readonly svc: ProviderEntitlementsService) {}
  @Get('overview') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Operator view: site, domain, effective plan, publication, DNS/TLS, expiring certificates, conflicts, pending actions, cost' })
  overview(@CurrentUser() u: AuthUser, @Query('organizationId') org?: string, @Query('limit') limit?: string, @Query('after') after?: string) { return wrap(this.svc.overview(opsActor(u), { organizationId: org || undefined, limit: Number(limit) || undefined, afterSiteId: after || undefined })); }
  @Get('cost-sheet') @Roles(...SUPER_ADMIN_ROLES) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Cost scenarios (100/360/1,000/10,000 providers x 0/20/100% x 1-2 hostnames), founder example, price flags' })
  cost(@CurrentUser() u: AuthUser) { return wrap(Promise.resolve().then(() => this.svc.costSheet(opsActor(u)))); }
  @Get('sites/:siteId/plan') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Effective plan and entitlement of one site' })
  plan(@CurrentUser() u: AuthUser, @Param('siteId') id: string) { return wrap(this.svc.planFor(opsActor(u), id)); }
  @Post('sites/:siteId/plan') @HttpCode(200) @Roles(...SUPER_ADMIN_ROLES) @StepUp() @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Apply a plan choice (proposed matrix, isolated TEST only)' })
  apply(@CurrentUser() u: AuthUser, @Param('siteId') id: string, @Body() b: B) { return wrap(this.svc.applyPlan(opsActor(u), id, planInput(b))); }
  @Post('sites/:siteId/plan/rollback') @HttpCode(200) @Roles(...SUPER_ADMIN_ROLES) @StepUp() @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Roll back to the previous plan (registry grace rules apply)' })
  rollback(@CurrentUser() u: AuthUser, @Param('siteId') id: string) { return wrap(this.svc.rollbackPlan(opsActor(u), id)); }
  @Post('bindings/:id/action') @HttpCode(200) @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Scoped operator action on one binding: PAUSE, RETRY or ESCALATE' })
  action(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() b: B) { const a = str(b.action).toUpperCase(); if (!['PAUSE', 'RETRY', 'ESCALATE'].includes(a)) throw badRequest('ACTION_UNKNOWN', 'action must be PAUSE, RETRY or ESCALATE'); return wrap(this.svc.operate(opsActor(u), id, a as OperatorAction, str(b.note))); }
}
