import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Roles } from '@kiorly/platform/common/auth';
import { ProviderAvailabilityService } from './provider-availability.service';

const OBJ = { schema: { type: 'object', additionalProperties: true } } as const;
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

@ApiTags('provider-availability')
@Controller('admin/provider-availability')
export class ProviderAvailabilityController {
  constructor(private readonly svc: ProviderAvailabilityService) {}
  @Get('policies') @Roles('ADMIN') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'PMA policy versions (read only)' })
  list() { return this.svc.list(); }
  @Get('snapshot') @Roles('ADMIN') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Signed snapshot of the policy set' })
  snapshot() { return this.svc.snapshot(); }
  @Post('policies') @HttpCode(201) @Roles('ADMIN') @ApiOkResponse(OBJ) @ApiOperation({ summary: 'Create a new policy version' })
  create(@CurrentUser() u: AuthUser, @Body() b: Record<string, unknown>) { return this.svc.createVersion({ ...(b as any), policyId: str(b.policyId) }, u.sub); }
}
