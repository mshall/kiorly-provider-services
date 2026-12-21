import { APPLICANT_REJECTION_MESSAGE_KEYS, applicantRejectionReasonFromRecord, type ApplicantRejectionReason } from '../provider-applications/provider-applications-public';

/** What the applicant sees for one task, in plain states (no engine jargon, no verifier identity). */
export function applicantTaskState(t: { kind: string; status: string; evidenceRefs: string[] }): string {
  if (t.kind === 'CREDENTIAL') return t.status === 'VERIFIED' ? 'CONFIRMED' : ['REJECTED', 'UNVERIFIED', 'INCONCLUSIVE'].includes(t.status) ? 'NOT_CONFIRMED' : ['EXPIRED', 'REVOKED'].includes(t.status) ? 'LAPSED' : t.status === 'PROCESSING' ? 'CHECKING' : 'WAITING';
  if (t.status === 'VERIFIED') return 'ACCEPTED';
  if (['REJECTED', 'UNVERIFIED', 'INCONCLUSIVE'].includes(t.status)) return 'NEEDS_REPLACEMENT';
  if (['EXPIRED', 'REVOKED'].includes(t.status)) return 'EXPIRED';
  if (t.status === 'PROCESSING') return 'IN_REVIEW';
  return t.evidenceRefs.length ? 'UPLOADED' : 'MISSING';
}

export interface ApplicantMissingRequirement { key: string; kind: 'DOCUMENT' | 'CREDENTIAL'; state: string }
export interface ApplicantRejection { reasonCode: ApplicantRejectionReason; messageKey: string; missingRequirements: ApplicantMissingRequirement[] }

type RejectionRecord = {
  status?: unknown;
  history?: unknown;
  tasks?: Record<string, { key?: unknown; kind?: unknown; mandatory?: unknown; status?: unknown; evidenceRefs?: unknown }> | null;
};

/**
 * D-67: the structured, public-safe rejection explanation an applicant sees. It carries ONLY the reason code from the
 * public vocabulary (never a raw history note, ops queue name, risk signal or score) and the mandatory requirements
 * that were still not accepted when the application was rejected, in the same plain states the portal already uses.
 */
export function applicantRejectionFor(record: RejectionRecord | null | undefined): ApplicantRejection | null {
  const reasonCode = record ? applicantRejectionReasonFromRecord(record) : null;
  if (!reasonCode) return null;
  const tasks = Object.values(record?.tasks ?? {}).filter(Boolean) as Array<{ key?: unknown; kind?: unknown; mandatory?: unknown; status?: unknown; evidenceRefs?: unknown }>;
  const missingRequirements: ApplicantMissingRequirement[] = tasks
    .filter((t) => t.mandatory === true && t.status !== 'VERIFIED' && t.status !== 'SUPERSEDED')
    .map((t) => {
      const kind: 'DOCUMENT' | 'CREDENTIAL' = t.kind === 'CREDENTIAL' ? 'CREDENTIAL' : 'DOCUMENT';
      const evidenceRefs = Array.isArray(t.evidenceRefs) ? t.evidenceRefs.map(String) : [];
      return { key: String(t.key ?? ''), kind, state: applicantTaskState({ kind, status: String(t.status ?? ''), evidenceRefs }) };
    })
    .filter((x) => x.key.length > 0)
    .sort((a, b) => (a.kind === b.kind ? a.key.localeCompare(b.key) : a.kind === 'DOCUMENT' ? -1 : 1));
  return { reasonCode, messageKey: APPLICANT_REJECTION_MESSAGE_KEYS[reasonCode], missingRequirements };
}

/**
 * D-67 privacy hardening for the existing correction loop: ops writes the queue code as the reason when it asks the
 * provider for changes (`MISSING_DOCUMENTS`, `HIGH_RISK`, `DUPLICATE`...). Such a machine code is internal vocabulary
 * and is not shown to the applicant; a human-written sentence stays visible as before.
 */
export function applicantCorrectionReason(note: unknown): string | null {
  const text = typeof note === 'string' ? note.trim() : '';
  if (!text) return null;
  return /^[A-Z][A-Za-z0-9_:-]{2,80}$/.test(text) ? null : text;
}
