import type {
  ProviderAvailabilityPolicy, ProviderAvailabilitySnapshot, ProviderAvailabilityScope, ProviderPolicyDimension,
  ProviderPolicyEffect, ProviderPolicyLevel, ProviderPolicyStatus, ProviderAvailabilityReasonCode,
  ProviderOperatingMode, ProviderOperationClass,
} from '@kiorly/contracts';

/**
 * D-AR PMA (AH-C3 slice 2 U4): reads the provider-owned policy store into the contracts snapshot shape the shared
 * evaluator consumes. No Marketplace client, no network beyond the provider database.
 *
 * The store is local to the provider (LOCAL_ONLY in the spec vocabulary). A missing ProviderAvailabilityPolicySet row means
 * COLD/unknown: the reader answers null and the evaluator fails closed. Prisma stores operationClasses as a non-null array;
 * an empty array means "all classes" in the policy schema (4.1), so it is normalised to undefined here. Applying the raw
 * row (with []) would make the evaluator select no row for every operation class.
 */
export interface AvailabilityPolicyPrisma {
  providerAvailabilityPolicySet: { findUnique(args: { where: { id: string } }): Promise<{ setVersion: number; emergencyEpoch: number } | null> };
  providerAvailabilityPolicy: { findMany(args: { where?: Record<string, unknown>; orderBy?: Record<string, unknown> | Record<string, unknown>[] }): Promise<AvailabilityPolicyRow[]> };
}

export interface AvailabilityPolicyRow {
  policyId: string; version: number; setVersion: number; scope: unknown; level: string; dimension: string;
  modes: string[]; operationClasses: string[]; effect: string; params: unknown; effectiveFrom: Date | string;
  effectiveTo: Date | string | null; status: string; reasonCode: string; authorRef: string;
  approverRef?: string | null; approvalRef?: string | null; createdAt: Date | string;
}

const iso = (v: Date | string): string => (v instanceof Date ? v.toISOString() : String(v));

export function toProviderAvailabilityPolicy(row: AvailabilityPolicyRow): ProviderAvailabilityPolicy {
  return {
    policyId: row.policyId,
    version: row.version,
    setVersion: row.setVersion,
    scope: (row.scope ?? {}) as ProviderAvailabilityScope,
    level: row.level as ProviderPolicyLevel,
    dimension: row.dimension as ProviderPolicyDimension,
    modes: row.modes as ProviderOperatingMode[],
    ...(row.operationClasses && row.operationClasses.length ? { operationClasses: row.operationClasses as ProviderOperationClass[] } : {}),
    effect: row.effect as ProviderPolicyEffect,
    ...(row.params !== null && row.params !== undefined ? { params: row.params as Record<string, unknown> } : {}),
    effectiveFrom: iso(row.effectiveFrom),
    ...(row.effectiveTo ? { effectiveTo: iso(row.effectiveTo) } : {}),
    status: row.status as ProviderPolicyStatus,
    reasonCode: row.reasonCode as ProviderAvailabilityReasonCode,
    authorRef: row.authorRef,
    ...(row.approverRef ? { approverRef: row.approverRef } : {}),
    ...(row.approvalRef ? { approvalRef: row.approvalRef } : {}),
    createdAt: iso(row.createdAt),
  };
}

const SET_ID = 'singleton';

/** Returns null when no policy set has been committed (unknown/COLD), never an invented allow. */
export async function readProviderAvailabilitySnapshot(prisma: AvailabilityPolicyPrisma): Promise<ProviderAvailabilitySnapshot | null> {
  const set = await prisma.providerAvailabilityPolicySet.findUnique({ where: { id: SET_ID } });
  if (!set) return null;
  const rows = await prisma.providerAvailabilityPolicy.findMany({ where: { status: 'ACTIVE' }, orderBy: [{ policyId: 'asc' }, { version: 'desc' }] });
  return {
    contractId: 'provider.availability.v1',
    setVersion: set.setVersion,
    emergencyEpoch: set.emergencyEpoch,
    generatedAt: new Date().toISOString(),
    policies: rows.map(toProviderAvailabilityPolicy),
  };
}
