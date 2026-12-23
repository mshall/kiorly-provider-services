import { Global, Module } from '@nestjs/common';
import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { OrganizationRegistryModule, OrganizationRegistryService } from '@kiorly/platform/organization-registry/organization-registry-public';
import { PayOrderHandle, PayReadsHandle, PayRefundCreditHandle } from '@kiorly/platform/pay/pay-public';

/**
 * Provider-served owner handles that are not tied to a feature module: the canonical organisation registry lineage (registry records and merges are provider-owned, DEFECT-18) and the Pay owner's
 * command for the expired refund credit (the marketplace outbox row is delivered here over the signed port). The credential decision (SVC.providerCredentials) is NOT served here: IdentityCredential
 * is written by the marketplace process, so the marketplace serves it and the provider consumes it over the signed port, failing closed (typed 503, deny) when the marketplace is unreachable.
 */
@Global()
@Module({
  imports: [OrganizationRegistryModule],
  providers: [{ provide: SVC.organizationRegistry, useExisting: OrganizationRegistryService }, PayRefundCreditHandle, { provide: SVC.payRefundCredit, useExisting: PayRefundCreditHandle }, PayOrderHandle, { provide: SVC.payOrder, useExisting: PayOrderHandle }, PayReadsHandle, { provide: SVC.payReads, useExisting: PayReadsHandle }],
  exports: [SVC.organizationRegistry, SVC.payRefundCredit, SVC.payOrder, SVC.payReads],
})
export class ProviderOwnedHandlesModule {}
