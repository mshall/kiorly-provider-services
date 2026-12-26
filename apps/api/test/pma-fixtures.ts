import type {
  ProviderAvailabilityPolicy, ProviderAvailabilityReasonCode, ProviderAvailabilityScope,
  ProviderAvailabilitySnapshot, ProviderOperatingMode, ProviderOperationClass, ProviderPolicyDimension, ProviderPolicyEffect, ProviderPolicyLevel,
} from '@kiorly/contracts';
import { PROVIDER_AVAILABILITY_PRODUCTS } from '@kiorly/contracts';

/**
 * Test fixtures for D-AR PMA (AH-C3 slice 2 U4). Synthetic data only, private test database only.
 * The default seed mirrors spec 7.4: country/product ENABLE rows for the markets TEST uses, modes INTERNAL_TESTING,
 * PROVIDER_ONBOARDING and STANDALONE_BUSINESS_OPERATION. No Marketplace-mode row is ever seeded.
 */
export const PMA_TEST_MODES: readonly ProviderOperatingMode[] = ['INTERNAL_TESTING', 'PROVIDER_ONBOARDING', 'STANDALONE_BUSINESS_OPERATION'];
export const PMA_TEST_COUNTRIES = ['EG', 'SA'] as const;
export const PMA_EFFECTIVE_FROM = '2026-01-01T00:00:00.000Z';

export function pmaPolicy(init: {
  policyId: string; level: ProviderPolicyLevel; dimension: ProviderPolicyDimension; effect: ProviderPolicyEffect; reasonCode: ProviderAvailabilityReasonCode;
  scope?: ProviderAvailabilityScope; modes?: readonly ProviderOperatingMode[]; operationClasses?: readonly ProviderOperationClass[];
  version?: number; setVersion?: number; params?: Record<string, unknown>; effectiveFrom?: string; effectiveTo?: string; status?: ProviderAvailabilityPolicy['status'];
  authorRef?: string; createdAt?: string;
}): ProviderAvailabilityPolicy {
  return {
    policyId: init.policyId,
    version: init.version ?? 1,
    setVersion: init.setVersion ?? 1,
    scope: init.scope ?? {},
    level: init.level,
    dimension: init.dimension,
    modes: [...(init.modes ?? PMA_TEST_MODES)],
    ...(init.operationClasses && init.operationClasses.length ? { operationClasses: [...init.operationClasses] } : {}),
    effect: init.effect,
    ...(init.params ? { params: init.params } : {}),
    effectiveFrom: init.effectiveFrom ?? PMA_EFFECTIVE_FROM,
    ...(init.effectiveTo ? { effectiveTo: init.effectiveTo } : {}),
    status: init.status ?? 'ACTIVE',
    reasonCode: init.reasonCode,
    authorRef: init.authorRef ?? 'TEST_FIXTURE',
    createdAt: init.createdAt ?? PMA_EFFECTIVE_FROM,
  };
}

export function pmaSnapshot(policies: ProviderAvailabilityPolicy[], opts: { setVersion?: number; emergencyEpoch?: number; generatedAt?: string; contractId?: string } = {}): ProviderAvailabilitySnapshot {
  const setVersion = opts.setVersion ?? Math.max(1, ...policies.map((p) => p.setVersion));
  return {
    contractId: 'provider.availability.v1',
    setVersion,
    emergencyEpoch: opts.emergencyEpoch ?? 0,
    generatedAt: opts.generatedAt ?? '2026-12-26T12:00:00.000Z',
    policies,
  };
}

export function defaultPmaPolicies(): ProviderAvailabilityPolicy[] {
  const out: ProviderAvailabilityPolicy[] = [];
  for (const country of PMA_TEST_COUNTRIES) {
    out.push(pmaPolicy({ policyId: `seed:${country}:country`, level: 'COUNTRY', dimension: 'COUNTRY_ENABLEMENT', effect: 'ENABLE', reasonCode: 'COUNTRY_NOT_ENABLED', scope: { country } }));
    for (const product of PROVIDER_AVAILABILITY_PRODUCTS) {
      out.push(pmaPolicy({ policyId: `seed:${country}:product:${product}`, level: 'PRODUCT', dimension: 'PRODUCT_AVAILABILITY', effect: 'ENABLE', reasonCode: 'PRODUCT_NOT_AVAILABLE', scope: { country, product } }));
    }
  }
  return out;
}

const rowOf = (p: ProviderAvailabilityPolicy) => ({
  policyId: p.policyId, version: p.version, setVersion: p.setVersion, scope: p.scope as object, level: p.level, dimension: p.dimension,
  modes: [...p.modes], operationClasses: p.operationClasses ? [...p.operationClasses] : [], effect: p.effect, params: (p.params ?? undefined) as object | undefined,
  effectiveFrom: new Date(p.effectiveFrom), effectiveTo: p.effectiveTo ? new Date(p.effectiveTo) : null, status: p.status, reasonCode: p.reasonCode,
  authorRef: p.authorRef, approverRef: p.approverRef ?? null, approvalRef: p.approvalRef ?? null, createdAt: new Date(p.createdAt),
});

/** Replaces the whole policy store with the given snapshot (test helper). Pass [] to leave an empty but committed set. */
export async function writePmaSnapshot(prisma: any, policies: ProviderAvailabilityPolicy[], opts: { setVersion?: number; emergencyEpoch?: number } = {}): Promise<void> {
  const setVersion = opts.setVersion ?? Math.max(1, ...policies.map((p) => p.setVersion));
  await prisma.providerAvailabilityPolicy.deleteMany({});
  await prisma.providerAvailabilityPolicySet.upsert({
    where: { id: 'singleton' },
    create: { id: 'singleton', setVersion, emergencyEpoch: opts.emergencyEpoch ?? 0 },
    update: { setVersion, emergencyEpoch: opts.emergencyEpoch ?? 0 },
  });
  for (const p of policies) await prisma.providerAvailabilityPolicy.create({ data: rowOf({ ...p, setVersion }) });
}

/** Default TEST-only fixture rows (spec 7.4). Called by the integration harness on every reset. */
export async function seedDefaultPmaPolicies(prisma: any): Promise<void> {
  await writePmaSnapshot(prisma, defaultPmaPolicies(), { setVersion: 1, emergencyEpoch: 0 });
}
