import {
  PROVIDER_AVAILABILITY_PRODUCTS, PMA_OPERATING_MODES, PROVIDER_OPERATION_CLASSES, PROVIDER_AVAILABILITY_REASON_CODES,
  PROVIDER_POLICY_DIMENSIONS, PROVIDER_POLICY_LEVELS, PROVIDER_POLICY_EFFECTS, PROVIDER_POLICY_STATUSES,
} from '@kiorly/contracts';

/** D-AR Provider Market Availability U3 — policy store core (pure helpers; no I/O). */
export interface ProviderAvailabilityPolicyInput {
  policyId?: string; version?: number; setVersion?: number; scope?: Record<string, unknown>; level?: string;
  dimension?: string; modes?: string[]; operationClasses?: string[]; effect?: string; params?: Record<string, unknown>;
  effectiveFrom?: string; effectiveTo?: string; status?: string; reasonCode?: string; authorRef?: string;
}
const has = (arr: readonly string[], v: unknown): boolean => typeof v === 'string' && arr.includes(v);
const iso = (v: unknown): boolean => typeof v === 'string' && Number.isFinite(Date.parse(v));

/** Returns the list of validation error codes; empty = valid input for a new policy version. */
export function validatePolicyInput(p: ProviderAvailabilityPolicyInput): string[] {
  const e: string[] = [];
  if (!p.policyId) e.push('POLICY_ID_REQUIRED');
  if (!has(PROVIDER_POLICY_LEVELS, p.level)) e.push('LEVEL_INVALID');
  if (!has(PROVIDER_POLICY_DIMENSIONS, p.dimension)) e.push('DIMENSION_INVALID');
  if (!has(PROVIDER_POLICY_EFFECTS, p.effect)) e.push('EFFECT_INVALID');
  if (!has(PROVIDER_AVAILABILITY_REASON_CODES, p.reasonCode)) e.push('REASON_CODE_INVALID');
  if (!Array.isArray(p.modes) || p.modes.length === 0 || p.modes.some((m) => !has(PMA_OPERATING_MODES, m))) e.push('MODES_INVALID');
  if (p.operationClasses && (p.operationClasses.length === 0 || p.operationClasses.some((c) => !has(PROVIDER_OPERATION_CLASSES, c)))) e.push('OPERATION_CLASSES_INVALID');
  if (p.status !== undefined && !has(PROVIDER_POLICY_STATUSES, p.status)) e.push('STATUS_INVALID');
  if (!iso(p.effectiveFrom)) e.push('EFFECTIVE_FROM_INVALID');
  if (p.effectiveTo !== undefined && (!iso(p.effectiveTo) || Date.parse(p.effectiveTo) <= Date.parse(p.effectiveFrom ?? ''))) e.push('EFFECTIVE_TO_INVALID');
  if (p.scope?.product !== undefined && !has(PROVIDER_AVAILABILITY_PRODUCTS, p.scope.product)) e.push('PRODUCT_INVALID');
  if (!p.authorRef) e.push('AUTHOR_REQUIRED');
  return e;
}

/** Per-policy version: monotonic (the next is the highest existing + 1). */
export function nextPolicyVersion(existingVersions: number[]): number {
  return (existingVersions.length ? Math.max(...existingVersions) : 0) + 1;
}
/** Global policy-set version increments on every committed change. */
export function nextSetVersion(current: number): number { return (Number.isInteger(current) && current >= 0 ? current : 0) + 1; }

/** Loosening (DENY -> ENABLE, or a new ENABLE where none existed) requires a second approver (maker-checker). */
export function isLoosening(previousEffect: string | null | undefined, nextEffect: string | null | undefined): boolean {
  if (nextEffect !== 'ENABLE') return false;
  return previousEffect !== undefined && previousEffect !== null ? previousEffect !== 'ENABLE' : false;
}
