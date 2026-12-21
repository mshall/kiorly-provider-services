import type { providerOnboardingWorkflow } from '@kiorly/engines';
import type { Queue } from './queues';

type Rec = providerOnboardingWorkflow.OnboardingRecord;
type Status = Rec['status'];

export interface Detection { queue: Queue; subjectKey: string; reasonCodes: string[]; evidenceRefs: string[] }
export interface DetectInput { record: Rec; risk: { tier: string; reasons: string[] }; renewalOpenDays: number; now: Date; staleDays?: number }

const TERMINAL: Status[] = ['REJECTED', 'WITHDRAWN', 'EXPIRED'];
const DOC_WAIT: Status[] = ['SUBMITTED', 'AWAITING_DOCUMENTS', 'AWAITING_PROVIDER_ACTION'];
const REGULATORY_SIGNALS = ['SANCTIONS_HIT', 'REGULATOR_NOTICE'];
const IDENTITY_SIGNALS = ['NAME_MISMATCH', 'IDENTITY_MISMATCH'];
const DAY = 86_400_000;

/** The dedupe key of a detection: one open case per application, queue and subject. */
export const dedupeKeyOf = (applicationId: string, d: Pick<Detection, 'queue' | 'subjectKey'>) => `${applicationId}:${d.queue}:${d.subjectKey}`;

/**
 * OB-15 detector (pure): the exceptions an application has right now, from the engine record and the engine's risk assessment. The service opens a case
 * per new detection and auto-clears a detector case whose detection is gone. Signal-only queues (provider outage, migration failure, appeal) are raised
 * by their sources, never inferred here.
 */
export function detect(i: DetectInput): Detection[] {
  const r = i.record; const out: Detection[] = [];
  if (TERMINAL.includes(r.status)) return out;
  const tasks = Object.values(r.tasks);
  const stale = (i.staleDays ?? 3) * DAY;
  const idle = i.now.getTime() - Date.parse(r.lastActivityAt);

  if (DOC_WAIT.includes(r.status)) {
    const missing = tasks.filter((t) => t.kind === 'DOCUMENT' && t.mandatory && t.status === 'REQUIRED').map((t) => t.key).sort();
    if (missing.length) out.push({ queue: 'MISSING_DOCUMENTS', subjectKey: '', reasonCodes: missing.map((k) => `DOCUMENT_MISSING:${k}`), evidenceRefs: [] });
  }
  if ((r.ocrConfidenceMin ?? 1) < 0.85) out.push({ queue: 'LOW_CONFIDENCE_EXTRACTION', subjectKey: '', reasonCodes: ['LOW_OCR_CONFIDENCE'], evidenceRefs: [] });
  const identity = r.riskSignals.filter((s) => IDENTITY_SIGNALS.includes(s));
  if (identity.length) out.push({ queue: 'IDENTITY_MISMATCH', subjectKey: '', reasonCodes: identity, evidenceRefs: [] });
  for (const t of tasks) {
    if (['REJECTED', 'INCONCLUSIVE', 'UNVERIFIED'].includes(t.status) && t.mandatory) out.push({ queue: 'VERIFICATION_FAILURE', subjectKey: t.key, reasonCodes: [`TASK_${t.status}`], evidenceRefs: t.evidenceRefs.slice(-5) });
  }
  const regulatory = r.riskSignals.filter((s) => REGULATORY_SIGNALS.includes(s));
  if (regulatory.length) out.push({ queue: 'REGULATORY', subjectKey: '', reasonCodes: regulatory, evidenceRefs: [] });
  else if (i.risk.tier === 'HIGH' || i.risk.tier === 'BLOCK') out.push({ queue: 'HIGH_RISK', subjectKey: '', reasonCodes: i.risk.reasons.filter((x) => x !== 'FIXTURE_VERIFICATION'), evidenceRefs: [] });
  if ((r.duplicateScore ?? 0) >= 0.8) out.push({ queue: 'DUPLICATE', subjectKey: '', reasonCodes: ['DUPLICATE_SIGNAL'], evidenceRefs: [] });
  if (r.status === 'AWAITING_AGREEMENT' && idle >= stale) out.push({ queue: 'CONTRACT', subjectKey: '', reasonCodes: ['AGREEMENT_PENDING'], evidenceRefs: [] });
  if (r.status === 'AWAITING_PAYMENT' && idle >= stale) out.push({ queue: 'PAYMENT', subjectKey: '', reasonCodes: ['PAYMENT_SETUP_PENDING'], evidenceRefs: [] });
  if (r.pendingCompensations.length) out.push({ queue: 'PROVISIONING_FAILURE', subjectKey: '', reasonCodes: r.pendingCompensations.map((c) => `COMPENSATION_PENDING:${c}`), evidenceRefs: [] });
  const horizon = i.now.getTime() + i.renewalOpenDays * DAY;
  for (const t of tasks) {
    if (t.status === 'VERIFIED' && t.expiresOn && Date.parse(t.expiresOn) <= horizon) out.push({ queue: 'EXPIRING_CREDENTIAL', subjectKey: t.key, reasonCodes: ['CREDENTIAL_EXPIRING'], evidenceRefs: [] });
    if ((t.status === 'EXPIRED' || t.status === 'REVOKED') && (r.status === 'ACTIVATED' || r.status === 'RESTRICTED')) out.push({ queue: 'EXPIRING_CREDENTIAL', subjectKey: t.key, reasonCodes: [`CREDENTIAL_${t.status}`], evidenceRefs: [] });
  }
  if (r.status === 'SUSPENDED') out.push({ queue: 'SUSPENDED_PROVIDER', subjectKey: '', reasonCodes: ['STATUS_SUSPENDED'], evidenceRefs: [] });
  if (r.status === 'RESTRICTED') out.push({ queue: 'SUSPENDED_PROVIDER', subjectKey: '', reasonCodes: ['CAPABILITIES_RESTRICTED', ...r.restrictedCapabilities.map((c) => `RESTRICTED:${c}`)], evidenceRefs: [] });
  return out;
}

const mandatory = (r: Rec) => Object.values(r.tasks).filter((t) => t.mandatory && t.status !== 'SUPERSEDED');
const allVerified = (r: Rec) => mandatory(r).every((t) => t.status === 'VERIFIED');
const allInHand = (r: Rec) => mandatory(r).filter((t) => t.kind === 'DOCUMENT').every((t) => ['SUBMITTED', 'PROCESSING', 'VERIFIED'].includes(t.status));
/** Something only the provider can fix: a missing document or a task that failed verification (a credential waiting for ops is not). */
const anyBad = (r: Rec) => mandatory(r).some((t) => ['REJECTED', 'UNVERIFIED', 'INCONCLUSIVE'].includes(t.status) || (t.kind === 'DOCUMENT' && t.status === 'REQUIRED'));

/**
 * The next workflow status once no blocking case is open (pure). The application continues from where it waited; it never restarts. Returns null where
 * the next step needs an input the ops centre does not own (a signature, a payment, an activation decision) or a provisioning retry (the caller runs it).
 */
export function nextStatus(r: Rec): Status | 'RETRY_PROVISIONING' | null {
  switch (r.status) {
    case 'AWAITING_MANUAL_REVIEW':
      if (r.pendingCompensations.length) return null;
      if (lastProvisioningFailed(r)) return 'RETRY_PROVISIONING';
      if (allVerified(r)) return 'AWAITING_AGREEMENT';
      return anyBad(r) ? 'AWAITING_PROVIDER_ACTION' : null;
    case 'AWAITING_PROVIDER_ACTION': return allInHand(r) ? 'AWAITING_VERIFICATION' : null;
    case 'AWAITING_DOCUMENTS': return allInHand(r) ? 'DOCUMENTS_PROCESSING' : null;
    case 'DOCUMENTS_PROCESSING': return 'AWAITING_VERIFICATION';
    case 'AWAITING_VERIFICATION': return 'VERIFICATION_IN_PROGRESS';
    case 'VERIFICATION_IN_PROGRESS': return allVerified(r) ? 'AWAITING_AGREEMENT' : anyBad(r) ? 'AWAITING_PROVIDER_ACTION' : null;
    case 'SUBMITTED': return allInHand(r) ? 'DOCUMENTS_PROCESSING' : 'AWAITING_DOCUMENTS';
    default: return null;
  }
}

/** True when the application came to manual review because a provisioning or configuration step failed (the engine's STEP_FAILED). */
export function lastProvisioningFailed(r: Rec): boolean {
  const h = [...r.history].reverse().find((x) => x.kind === 'APPLICATION' && x.to === 'AWAITING_MANUAL_REVIEW');
  return !!h && (h.from === 'PROVISIONING' || h.from === 'CONFIGURATION_IN_PROGRESS');
}
