import type { providerOnboarding, providerOnboardingWorkflow } from '@kiorly/engines';

type Rec = providerOnboardingWorkflow.OnboardingRecord;
export type UnitKind = 'BRANCH' | 'PROFESSIONAL' | 'ORGANISATION';

/**
 * OB-21 Mode D evidence reuse policy. A branch of the SAME legal entity may reuse the parent's entity-level evidence (commercial registration, tax
 * registration card as a document only (ADR-011), the commercial registry entry, and the bank account unless the branch declares its own). Nothing tied
 * to premises (facility, pharmacy or radiation licences), to a person (national id, professional licence, syndicate, specialty) or to a different legal
 * entity (member organisations, franchisees, professionals) is ever reused. Policy status: NEEDS_COUNSEL_REVIEW (the mapping is ours, not counsel's).
 */
export const REUSE_POLICY_VERSION = 'reuse-1';
export const REUSE_POLICY_REVIEW = 'NEEDS_COUNSEL_REVIEW';
const ENTITY_LEVEL = new Set(['COMMERCIAL_REGISTRATION', 'TAX_REGISTRATION', 'BANK_OWNERSHIP']);
const SEPARATE_ENTITY_PARENT_TYPES = new Set(['FRANCHISE']); // franchisees are their own legal entities

export interface ReusePlanItem { taskKey: string; kind: string; reuse: boolean; basis: string; parentEvidenceRef?: string; expiresOn?: string }

/** Requirement kind of each task key of a resolved policy (documents and credentials). */
export function kindsOf(pack: Pick<providerOnboarding.CountryPolicyPack, 'documents' | 'credentials'>): Map<string, string> {
  return new Map([...pack.documents.map((d) => [d.key, d.kind] as const), ...pack.credentials.map((c) => [c.key, c.kind] as const)]);
}

/**
 * The reuse plan for one unit (pure): for each task of the child application, whether the parent's evidence carries over and why. `childTaskKeys` are
 * the child's tasks; `kinds` the requirement kinds of the child's policy.
 */
export function reusePlan(i: { parent: Rec; unitKind: UnitKind; childTaskKeys: string[]; kinds: Map<string, string>; childVerificationMode: string; ownBankAccount?: boolean; optOut?: string[]; today: string }): ReusePlanItem[] {
  const p = i.parent;
  const parentOk = !['REJECTED', 'WITHDRAWN', 'EXPIRED', 'SUSPENDED'].includes(p.status);
  return i.childTaskKeys.map((key) => {
    const kind = i.kinds.get(key) ?? 'OTHER';
    const no = (basis: string): ReusePlanItem => ({ taskKey: key, kind, reuse: false, basis });
    if (i.unitKind !== 'BRANCH') return no(i.unitKind === 'PROFESSIONAL' ? 'PERSONAL_CREDENTIAL' : 'SEPARATE_LEGAL_ENTITY');
    if (SEPARATE_ENTITY_PARENT_TYPES.has(p.organizationType)) return no('SEPARATE_LEGAL_ENTITY');
    if (!ENTITY_LEVEL.has(kind)) return no(['FACILITY_LICENCE', 'PHARMACY_LICENCE', 'RADIATION_SAFETY'].includes(kind) ? 'PREMISES_SPECIFIC' : 'NOT_ENTITY_LEVEL');
    if (kind === 'BANK_OWNERSHIP' && i.ownBankAccount) return no('BRANCH_OVERRIDE_OWN_BANK_ACCOUNT');
    if (i.optOut?.includes(key)) return no('BRANCH_OVERRIDE_OPT_OUT');
    if (!parentOk) return no('PARENT_NOT_IN_GOOD_STANDING');
    if (p.verificationMode !== i.childVerificationMode) return no('VERIFICATION_MODE_DIFFERS');
    const t = p.tasks[key];
    if (!t || t.status !== 'VERIFIED' || t.verifiedBy?.kind !== 'PERSON') return no('PARENT_NOT_VERIFIED');
    if (t.expiresOn && t.expiresOn < i.today) return no('PARENT_EVIDENCE_EXPIRED');
    const ref = t.evidenceRefs[t.evidenceRefs.length - 1];
    if (!ref) return no('PARENT_HAS_NO_EVIDENCE');
    return { taskKey: key, kind, reuse: true, basis: 'SAME_LEGAL_ENTITY', parentEvidenceRef: ref, ...(t.expiresOn ? { expiresOn: t.expiresOn } : {}) };
  });
}
