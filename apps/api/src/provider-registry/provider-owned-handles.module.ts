import { Global, Module } from '@nestjs/common';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { OrganizationRegistryModule } from '@kiorly/platform/organization-registry/organization-registry-public';
import { OrganizationRegistryService } from '@kiorly/platform/organization-registry/organization-registry-public';
import { PayRefundCreditHandle } from '@kiorly/platform/pay/pay-public';
import { ProviderCredentialsHandle, RelationshipsModule } from '@kiorly/platform/relationships/relationships-public';

/**
 * Provider-owned decision reads for callers that do not own the tables (DEFECT-17, DEFECT-18): credential decisions (identityCredential) and the canonical organisation registry lineage.
 * Also the Pay owner's command for the expired refund credit (the marketplace outbox row is delivered here over the signed port). All are db-free: the marketplace never sends its transaction, the owner answers from its own database. Global like the registry module so the signed port server resolves the tokens.
 */
@Global()
@Module({
  imports: [RelationshipsModule, OrganizationRegistryModule],
  providers: [ProviderCredentialsHandle, { provide: SVC.providerCredentials, useExisting: ProviderCredentialsHandle }, { provide: SVC.organizationRegistry, useExisting: OrganizationRegistryService }, PayRefundCreditHandle, { provide: SVC.payRefundCredit, useExisting: PayRefundCreditHandle }],
  exports: [SVC.providerCredentials, SVC.organizationRegistry, SVC.payRefundCredit],
})
export class ProviderOwnedHandlesModule {}
