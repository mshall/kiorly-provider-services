/**
 * D-67: the applicant-facing vocabulary of a rejection and its encoding in the engine's application history.
 * Only these public-safe codes can reach an applicant. Internal risk signals, ops queue names, free-text notes,
 * duplicate/OCR scores and every other internal risk control stay outside this vocabulary and are never copied
 * into the applicant view. The encoding lives in the engine history note only so no schema change is needed:
 * an unknown or legacy note is never echoed and always degrades to the generic NOT_APPROVED reason.
 */
export const APPLICANT_REJECTION_REASONS = [
  'MISSING_DOCUMENTS',
  'DOCUMENTS_NOT_ACCEPTED',
  'INFORMATION_MISMATCH',
  'REQUIREMENTS_NOT_MET',
  'VERIFICATION_NOT_CONFIRMED',
  'NOT_APPROVED',
] as const;
export type ApplicantRejectionReason = (typeof APPLICANT_REJECTION_REASONS)[number];

/** i18n keys of the applicant-facing wording (the web portal localises the code; the API never returns ops text). */
export const APPLICANT_REJECTION_MESSAGE_KEYS: Record<ApplicantRejectionReason, string> = {
  MISSING_DOCUMENTS: 'apply.rejection.MISSING_DOCUMENTS',
  DOCUMENTS_NOT_ACCEPTED: 'apply.rejection.DOCUMENTS_NOT_ACCEPTED',
  INFORMATION_MISMATCH: 'apply.rejection.INFORMATION_MISMATCH',
  REQUIREMENTS_NOT_MET: 'apply.rejection.REQUIREMENTS_NOT_MET',
  VERIFICATION_NOT_CONFIRMED: 'apply.rejection.VERIFICATION_NOT_CONFIRMED',
  NOT_APPROVED: 'apply.rejection.NOT_APPROVED',
};

const NOTE_PREFIX = 'applicant-rejection:v1:';

export const isApplicantRejectionReason = (v: unknown): v is ApplicantRejectionReason =>
  typeof v === 'string' && (APPLICANT_REJECTION_REASONS as readonly string[]).includes(v);

/** The engine history note of a structured rejection (never free text). */
export const applicantRejectionNote = (code: ApplicantRejectionReason) => `${NOTE_PREFIX}${code}`;

/** A strict decode: only our own v1 token with a code from the public vocabulary is accepted. */
export function applicantRejectionFromNote(note: unknown): ApplicantRejectionReason | null {
  if (typeof note !== 'string' || !note.startsWith(NOTE_PREFIX)) return null;
  const code = note.slice(NOTE_PREFIX.length);
  return isApplicantRejectionReason(code) ? code : null;
}

/**
 * Default public reason for an ops rejection, by the queue the decision came from. Risk, duplicate and suspension
 * queues deliberately fall through to NOT_APPROVED: the applicant is told the application was not approved, never why
 * Kiorly's internal controls were triggered. An explicit code is honoured only when it is already in the public vocabulary.
 */
const QUEUE_REASON: Record<string, ApplicantRejectionReason> = {
  MISSING_DOCUMENTS: 'MISSING_DOCUMENTS',
  LOW_CONFIDENCE_EXTRACTION: 'DOCUMENTS_NOT_ACCEPTED',
  VERIFICATION_FAILURE: 'DOCUMENTS_NOT_ACCEPTED',
  IDENTITY_MISMATCH: 'VERIFICATION_NOT_CONFIRMED',
  REGULATORY: 'REQUIREMENTS_NOT_MET',
};

export function applicantRejectionReasonFor(queue: unknown, requested?: unknown): ApplicantRejectionReason {
  if (isApplicantRejectionReason(requested)) return requested;
  return typeof queue === 'string' && Object.prototype.hasOwnProperty.call(QUEUE_REASON, queue) ? QUEUE_REASON[queue] : 'NOT_APPROVED';
}

/**
 * The public rejection reason of a rejected application record. Only a structured v1 token decodes; free-text ops notes
 * (including legacy `OPS_REJECTED`, queue names and risk codes) map to NOT_APPROVED and are never returned.
 */
export function applicantRejectionReasonFromRecord(record: { status?: unknown; history?: unknown }): ApplicantRejectionReason | null {
  if (record.status !== 'REJECTED') return null;
  const history: Array<{ kind?: unknown; to?: unknown; note?: unknown }> = Array.isArray(record.history) ? record.history : [];
  for (let i = history.length - 1; i >= 0; i--) {
    const e = history[i];
    if (e?.kind === 'APPLICATION' && e.to === 'REJECTED') return applicantRejectionFromNote(e.note) ?? 'NOT_APPROVED';
  }
  return 'NOT_APPROVED';
}
