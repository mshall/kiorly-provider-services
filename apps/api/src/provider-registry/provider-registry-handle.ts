import { Injectable } from '@nestjs/common';
import type { AuthUser } from '@kiorly/platform/common/auth';
import { badRequest } from '@kiorly/platform/common/errors';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { ProviderRegistryService } from './provider-registry.service';

/**
 * The provider registry as served over the signed handle port (SVC.providerRegistry; docs/PROVIDER_INTENTS_CONTRACT.md, intent 2). The in-process port takes the CALLER's
 * transaction (`db`); a transaction cannot cross services, so over the wire the two methods that took it (`assertEligible`, `linkAccount`) run here in the provider's OWN
 * client and transaction. Every other method is the service's own, unchanged. The actor is the `{ sub, roles }` subset (the service reads `sub` for audit rows).
 */
/** The HTTP controller validates these through its DTOs; the signed port is a second entry, so the required text fields are checked here too (a missing one is a 400, never a database 500). */
function requireText(input: unknown, fields: string[]): void {
  const o = (input ?? {}) as Record<string, unknown>;
  const missing = fields.filter((f) => typeof o[f] !== 'string' || !(o[f] as string).trim());
  if (missing.length) throw badRequest('REGISTRY_INPUT_INVALID', `Missing or empty: ${missing.join(', ')}`);
}

@Injectable()
export class ProviderRegistryHandle {
  constructor(private readonly registry: ProviderRegistryService, private readonly prisma: PrismaService) {}

  registerPractitioner(u: AuthUser, input: Parameters<ProviderRegistryService['registerPractitioner']>[1]) { requireText(input, ['market', 'nameEn', 'nameAr', 'specialty', 'licenceAuthority', 'licenceNumber']); return this.registry.registerPractitioner(u, input); }
  registerFacility(u: AuthUser, input: Parameters<ProviderRegistryService['registerFacility']>[1]) { requireText(input, ['market', 'kind', 'nameEn', 'nameAr', 'licenceAuthority', 'licenceNumber']); return this.registry.registerFacility(u, input); }
  setStatus(u: AuthUser, kind: 'practitioner' | 'facility', id: string, status: 'VERIFIED' | 'SUSPENDED', reason: string) { return this.registry.setStatus(u, kind, id, status, reason); }
  requestAffiliation(u: AuthUser, practitionerId: string, facilityId: string, validTo?: string) { return this.registry.requestAffiliation(u, practitionerId, facilityId, validTo); }
  affiliationsFor(facilityId: string) { return this.registry.affiliationsFor(facilityId); }
  decideAffiliation(u: AuthUser, facilityId: string, affiliationId: string, decision: 'ACTIVE' | 'REJECTED') { return this.registry.decideAffiliation(u, facilityId, affiliationId, decision); }
  grantPrivilege(u: AuthUser, facilityId: string, affiliationId: string, input: { procedureId: string; evidenceRef: string; validTo?: string }) { return this.registry.grantPrivilege(u, facilityId, affiliationId, input); }
  endAffiliation(u: AuthUser, affiliationId: string, status: 'SUSPENDED' | 'REVOKED', reason: string) { return this.registry.endAffiliation(u, affiliationId, status, reason); }
  check(q: Parameters<ProviderRegistryService['check']>[0], at: Date) { return this.registry.check(q, at); }

  /** No `db` argument over the wire: the check reads the provider's own tables (the caller reads it just before its own transaction, see the intents contract). */
  assertEligible(q: { accountSub: string; facilityId: string; procedureId: string | null; market: string }, at: Date) { return this.registry.assertEligible(this.prisma, q, at); }
  linkAccount(practitionerId: string, accountSub: string): Promise<boolean> { return this.prisma.$transaction((tx) => this.registry.linkAccount(tx, practitionerId, accountSub)); }
}
