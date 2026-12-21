import { operatingModeOf } from './applicant-questions';
import { providerOnboarding, providerOnboardingWorkflow } from '@kiorly/engines';
import { applicantRejectionNote } from '../provider-applications/provider-applications-public';
import { applicantCorrectionReason, applicantRejectionFor, applicantTaskState } from './applicant-rejection';

/** D-67: what the applicant portal exposes after a rejection — public reason + unmet mandatory requirements, never internal controls. */

type Rec = providerOnboardingWorkflow.OnboardingRecord;
const AT = '2026-12-04T09:00:00.000Z';
const pack = () => providerOnboarding.resolvePolicy({ country: 'EG', verticals: ['PHARMACY'], organizationType: 'SINGLE_BRANCH', operatingMode: operatingModeOf('B'), orgRef: 'org_u' });
const baseRecord = (): Rec => providerOnboardingWorkflow.createRecord({ applicationId: 'pap_u1', orgRef: 'org_u', countryCode: 'EG', verticals: ['PHARMACY'], organizationType: 'SINGLE_BRANCH', operatingMode: operatingModeOf('B'), verificationMode: 'FIXTURE', at: AT, by: 'applicant' }, pack());

/** A rejected record built by the real engine: one document verified, one uploaded, one rejected, the rest untouched. */
function rejectedRecord(note: string = applicantRejectionNote('MISSING_DOCUMENTS')): Rec {
  const p = pack(); let r = baseRecord(); let n = 0;
  const step = (command: Parameters<typeof providerOnboardingWorkflow.apply>[1]['command']) => { r = providerOnboardingWorkflow.apply(r, { idempotencyKey: `k${++n}`, at: AT, by: 'ops', command }, p); };
  step({ type: 'TRANSITION', to: 'SUBMITTED' });
  step({ type: 'TASK', taskKey: 'national_id', to: 'SUBMITTED', evidenceRef: 'obj://id.pdf' });
  step({ type: 'TASK', taskKey: 'national_id', to: 'PROCESSING', verifier: { kind: 'PERSON', ref: 'ops_1' } });
  step({ type: 'TASK', taskKey: 'national_id', to: 'VERIFIED', verifier: { kind: 'PERSON', ref: 'ops_1' } });
  step({ type: 'TASK', taskKey: 'bank_proof', to: 'SUBMITTED', evidenceRef: 'obj://bank.pdf' });
  step({ type: 'TASK', taskKey: 'pharmacy_licence', to: 'SUBMITTED', evidenceRef: 'obj://lic.pdf' });
  step({ type: 'TASK', taskKey: 'pharmacy_licence', to: 'PROCESSING', verifier: { kind: 'PERSON', ref: 'ops_1' } });
  step({ type: 'TASK', taskKey: 'pharmacy_licence', to: 'REJECTED', verifier: { kind: 'PERSON', ref: 'ops_1' } });
  step({ type: 'TRANSITION', to: 'REJECTED', reason: note });
  return r;
}

describe('D-67 applicant rejection view', () => {
  it('is null unless the application is REJECTED', () => {
    expect(applicantRejectionFor(null)).toBeNull();
    expect(applicantRejectionFor(undefined)).toBeNull();
    expect(applicantRejectionFor(baseRecord() as never)).toBeNull();
    expect(applicantRejectionFor({ ...(rejectedRecord() as never as object), status: 'AWAITING_MANUAL_REVIEW' } as never)).toBeNull();
  });

  it('returns the public reason and the mandatory requirements still not accepted, in plain states, with nothing internal attached', () => {
    const view = applicantRejectionFor(rejectedRecord() as never)!;
    expect(view.reasonCode).toBe('MISSING_DOCUMENTS');
    expect(view.messageKey).toBe('apply.rejection.MISSING_DOCUMENTS');
    expect(Object.keys(view).sort()).toEqual(['messageKey', 'missingRequirements', 'reasonCode']);
    const missing = view.missingRequirements;
    // verified or not: national_id is accepted and NEVER listed as missing
    expect(missing.find((x) => x.key === 'national_id')).toBeUndefined();
    // uploaded but not yet accepted, rejected needing replacement, untouched required documents
    expect(missing.find((x) => x.key === 'bank_proof')).toEqual({ key: 'bank_proof', kind: 'DOCUMENT', state: 'UPLOADED' });
    expect(missing.find((x) => x.key === 'pharmacy_licence')).toEqual({ key: 'pharmacy_licence', kind: 'DOCUMENT', state: 'NEEDS_REPLACEMENT' });
    expect(missing.find((x) => x.key === 'commercial_registration')).toEqual({ key: 'commercial_registration', kind: 'DOCUMENT', state: 'MISSING' });
    // credentials still waiting for their evidence
    expect(missing.find((x) => x.key === 'commercial_registry_entry')).toEqual({ key: 'commercial_registry_entry', kind: 'CREDENTIAL', state: 'WAITING' });
    // documents first then credentials, deterministic key order inside each kind
    expect(missing.map((x) => x.kind)).toEqual([...missing.map((x) => x.kind)].sort((a, b) => (a === b ? 0 : a === 'DOCUMENT' ? -1 : 1)));
    expect(missing.every((x) => Object.keys(x).sort().join(',') === 'key,kind,state')).toBe(true);
    // the raw engine record (history, notes, verifier refs) is not part of the view
    const json = JSON.stringify(view);
    expect(json).not.toMatch(/history|note|verifier|riskSignals|ops_1|obj:\/\//);
    expect(json).not.toContain('applicant-rejection:v1');
  });

  it('never exposes risk signals, scores, ops notes or legacy reason text, whatever the stored record carries', () => {
    const r = rejectedRecord() as unknown as Rec & { duplicateScore?: number; ocrConfidenceMin?: number };
    const tainted: Rec = { ...r, riskSignals: ['KYC_REJECT', 'NAME_MISMATCH', 'DUPLICATE_HIGH'], duplicateScore: 0.87, ocrConfidenceMin: 0.42 };
    const view = applicantRejectionFor(tainted as never)!;
    const json = JSON.stringify(view);
    for (const secret of ['KYC_REJECT', 'NAME_MISMATCH', 'DUPLICATE_HIGH', 'duplicateScore', 'ocrConfidenceMin', 'riskSignals', '0.87', '0.42']) expect(json).not.toContain(secret);
    expect(view.reasonCode).toBe('MISSING_DOCUMENTS');

    // legacy free-text / internal-code rejection: the raw note is never echoed, the reason degrades to the generic code
    for (const note of ['OPS_REJECTED', 'HIGH_RISK', 'KYC_REJECT: NAME_MISMATCH score 0.87', 'synthetic', 'applicant-rejection:v1:HIGH_RISK']) {
      const legacy = applicantRejectionFor(rejectedRecord(note) as never)!;
      expect(legacy.reasonCode).toBe('NOT_APPROVED');
      expect(legacy.messageKey).toBe('apply.rejection.NOT_APPROVED');
      const out = JSON.stringify(legacy);
      for (const secret of [note, 'HIGH_RISK', 'KYC_REJECT', 'NAME_MISMATCH', '0.87', 'synthetic']) expect(out).not.toContain(secret);
    }
  });

  it('ignores optional and superseded tasks and tolerates a malformed/empty task map', () => {
    const r = rejectedRecord() as unknown as Rec;
    const withOptional: Rec = { ...r, tasks: { ...r.tasks, optional_doc: { key: 'optional_doc', kind: 'DOCUMENT', mandatory: false, dependsOn: [], status: 'REQUIRED', evidenceRefs: [], capabilities: [] }, dropped_doc: { key: 'dropped_doc', kind: 'DOCUMENT', mandatory: true, dependsOn: [], status: 'SUPERSEDED', evidenceRefs: [], capabilities: [] } } };
    const missing = applicantRejectionFor(withOptional as never)!.missingRequirements.map((x) => x.key);
    expect(missing).not.toContain('optional_doc');
    expect(missing).not.toContain('dropped_doc');
    expect(missing).not.toContain('national_id');
    const noTasks = applicantRejectionFor({ ...(rejectedRecord() as never as object), tasks: null } as never)!;
    expect(noTasks.missingRequirements).toEqual([]);
    expect(noTasks.reasonCode).toBe('MISSING_DOCUMENTS');
  });

  it('the existing correction-loop reason hides internal machine codes (queues, risk codes) and keeps a human sentence', () => {
    for (const code of ['MISSING_DOCUMENTS', 'HIGH_RISK', 'DUPLICATE', 'KYC_REJECT', 'OPS_REJECTED', 'DOCUMENT_MISSING:national_id', 'IDENTITY_MISMATCH']) expect(applicantCorrectionReason(code)).toBeNull();
    expect(applicantCorrectionReason('The ID photo is blurred; please upload a clear copy of both sides')).toBe('The ID photo is blurred; please upload a clear copy of both sides');
    expect(applicantCorrectionReason('  صورة البطاقة غير واضحة  ')).toBe('صورة البطاقة غير واضحة');
    expect(applicantCorrectionReason(null)).toBeNull();
    expect(applicantCorrectionReason(undefined)).toBeNull();
    expect(applicantCorrectionReason('')).toBeNull();
  });

  it('the plain task states used by the portal are unchanged', () => {
    expect(applicantTaskState({ kind: 'DOCUMENT', status: 'REQUIRED', evidenceRefs: [] })).toBe('MISSING');
    expect(applicantTaskState({ kind: 'DOCUMENT', status: 'SUBMITTED', evidenceRefs: ['d'] })).toBe('UPLOADED');
    expect(applicantTaskState({ kind: 'DOCUMENT', status: 'VERIFIED', evidenceRefs: ['d'] })).toBe('ACCEPTED');
    expect(applicantTaskState({ kind: 'CREDENTIAL', status: 'PROCESSING', evidenceRefs: [] })).toBe('CHECKING');
    expect(applicantTaskState({ kind: 'CREDENTIAL', status: 'VERIFIED', evidenceRefs: [] })).toBe('CONFIRMED');
  });
});
