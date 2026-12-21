import { operatingModeOf } from '../applicant-portal/applicant-portal-public';
import { providerOnboarding, providerOnboardingWorkflow } from '@kiorly/engines';
import { ApiError } from '@kiorly/platform/common/errors';
import { ProviderApplicationsService } from './provider-applications.service';
import {
  APPLICANT_REJECTION_MESSAGE_KEYS, APPLICANT_REJECTION_REASONS, applicantRejectionFromNote, applicantRejectionNote, applicantRejectionReasonFor,
  applicantRejectionReasonFromRecord, isApplicantRejectionReason,
} from './provider-rejection';

/** D-67: the applicant-facing rejection vocabulary, its strict decoding and the service gate that only accepts public codes. */

const AT = '2026-12-04T09:00:00.000Z';
const pack = () => providerOnboarding.resolvePolicy({ country: 'EG', verticals: ['PHARMACY'], organizationType: 'SINGLE_BRANCH', operatingMode: operatingModeOf('B'), orgRef: 'org_u' });
const baseRecord = () => providerOnboardingWorkflow.createRecord({ applicationId: 'pap_u1', orgRef: 'org_u', countryCode: 'EG', verticals: ['PHARMACY'], organizationType: 'SINGLE_BRANCH', operatingMode: operatingModeOf('B'), verificationMode: 'FIXTURE', at: AT, by: 'ops' }, pack());
const rejected = (reason?: string) => {
  const p = pack();
  const submitted = providerOnboardingWorkflow.apply(baseRecord(), { idempotencyKey: 'k1', at: AT, by: 'ops', command: { type: 'TRANSITION', to: 'SUBMITTED' } }, p);
  return providerOnboardingWorkflow.apply(submitted, { idempotencyKey: 'k2', at: AT, by: 'ops', command: { type: 'TRANSITION', to: 'REJECTED', ...(reason !== undefined ? { reason } : {}) } }, p);
};

describe('D-67 applicant rejection vocabulary', () => {
  it('is a closed, public-safe vocabulary with a message key for every code', () => {
    expect([...APPLICANT_REJECTION_REASONS]).toEqual(['MISSING_DOCUMENTS', 'DOCUMENTS_NOT_ACCEPTED', 'INFORMATION_MISMATCH', 'REQUIREMENTS_NOT_MET', 'VERIFICATION_NOT_CONFIRMED', 'NOT_APPROVED']);
    for (const c of APPLICANT_REJECTION_REASONS) expect(APPLICANT_REJECTION_MESSAGE_KEYS[c]).toBe(`apply.rejection.${c}`);
  });

  it('encodes and decodes only its own strict token; free text, risk codes, queue names and other notes never decode', () => {
    for (const c of APPLICANT_REJECTION_REASONS) {
      expect(applicantRejectionFromNote(applicantRejectionNote(c))).toBe(c);
      expect(isApplicantRejectionReason(c)).toBe(true);
    }
    for (const bad of [undefined, null, '', 'OPS_REJECTED', 'HIGH_RISK', 'KYC_REJECT', 'synthetic', 'applicant-rejection:v1:', 'applicant-rejection:v1:HIGH_RISK', 'applicant-rejection:v1:NOT_APPROVED ', 'applicant-rejection:v2:NOT_APPROVED', 'applicant-rejection:v1:NOT_APPROVED INJECTED']) {
      expect(applicantRejectionFromNote(bad)).toBeNull();
    }
    for (const bad of ['HIGH_RISK', 'KYC_REJECT', 'OPS_REJECTED', 'documents_not_accepted', 'NOT_APPROVED:internal', '']) expect(isApplicantRejectionReason(bad)).toBe(false);
  });

  it('maps ops queues to public defaults: evidence queues get an actionable code, risk/duplicate/suspension queues get the generic NOT_APPROVED', () => {
    expect(applicantRejectionReasonFor('MISSING_DOCUMENTS')).toBe('MISSING_DOCUMENTS');
    expect(applicantRejectionReasonFor('LOW_CONFIDENCE_EXTRACTION')).toBe('DOCUMENTS_NOT_ACCEPTED');
    expect(applicantRejectionReasonFor('VERIFICATION_FAILURE')).toBe('DOCUMENTS_NOT_ACCEPTED');
    expect(applicantRejectionReasonFor('IDENTITY_MISMATCH')).toBe('VERIFICATION_NOT_CONFIRMED');
    expect(applicantRejectionReasonFor('REGULATORY')).toBe('REQUIREMENTS_NOT_MET');
    for (const q of ['HIGH_RISK', 'DUPLICATE', 'SUSPENDED_PROVIDER', 'APPEAL', '', undefined, null]) expect(applicantRejectionReasonFor(q)).toBe('NOT_APPROVED');
    // an internal reason code (the ops console sends e.g. INCOMPLETE, HIGH_RISK or OPS_REJECTED) is never promoted to an applicant reason
    for (const internal of ['INCOMPLETE', 'HIGH_RISK', 'KYC_REJECT', 'OPS_REJECTED', 'synthetic']) expect(applicantRejectionReasonFor('MISSING_DOCUMENTS', internal)).toBe('MISSING_DOCUMENTS');
    for (const internal of ['INCOMPLETE', 'HIGH_RISK', 'KYC_REJECT', 'OPS_REJECTED']) expect(applicantRejectionReasonFor('HIGH_RISK', internal)).toBe('NOT_APPROVED');
    // an explicit public code is honoured only when it is already in the vocabulary
    expect(applicantRejectionReasonFor('HIGH_RISK', 'MISSING_DOCUMENTS')).toBe('MISSING_DOCUMENTS');
  });

  it('the engine history keeps the structured token, and only that token is decoded back; legacy free-text rejections degrade to NOT_APPROVED', () => {
    const rec = rejected(applicantRejectionNote('MISSING_DOCUMENTS'));
    expect(rec.status).toBe('REJECTED');
    const last = rec.history[rec.history.length - 1];
    expect(last).toMatchObject({ kind: 'APPLICATION', from: 'SUBMITTED', to: 'REJECTED', note: 'applicant-rejection:v1:MISSING_DOCUMENTS' });
    expect(applicantRejectionReasonFromRecord(rec)).toBe('MISSING_DOCUMENTS');

    // the previous ops flow wrote `reasonCode` / free text straight into the note: the decoder never echoes it
    expect(applicantRejectionReasonFromRecord(rejected('OPS_REJECTED'))).toBe('NOT_APPROVED');
    expect(applicantRejectionReasonFromRecord(rejected('HIGH_RISK: KYC name mismatch, score 0.83'))).toBe('NOT_APPROVED');
    expect(applicantRejectionReasonFromRecord(rejected('applicant-rejection:v1:KYC_REJECT'))).toBe('NOT_APPROVED');
    expect(applicantRejectionReasonFromRecord(rejected())).toBe('NOT_APPROVED');
    expect(applicantRejectionReasonFromRecord({ ...rec, history: [] })).toBe('NOT_APPROVED');
    // not rejected: no rejection explanation at all
    expect(applicantRejectionReasonFromRecord(baseRecord())).toBeNull();
    expect(applicantRejectionReasonFromRecord({ ...rec, status: 'AWAITING_MANUAL_REVIEW' })).toBeNull();
    // a later non-rejection history entry never changes the decode; a spoofed non-APPLICATION entry is ignored
    const spoofed = { ...rec, history: [...rec.history, { kind: 'FACT', to: 'REJECTED', note: applicantRejectionNote('NOT_APPROVED') }] };
    expect(applicantRejectionReasonFromRecord(spoofed)).toBe('MISSING_DOCUMENTS');
  });
});

describe('D-67 ProviderApplicationsService.rejectApplication gate', () => {
  const svc = () => new ProviderApplicationsService({} as never);

  it('accepts every public code and sends only the strict token to the engine — never the raw code or any note', async () => {
    for (const code of APPLICANT_REJECTION_REASONS) {
      const s = svc(); const cmd = jest.spyOn(s, 'command').mockResolvedValue({} as never);
      await s.rejectApplication('ops_1', 'pap_1', code, 'idem-1');
      expect(cmd).toHaveBeenCalledWith('ops_1', 'pap_1', { type: 'TRANSITION', to: 'REJECTED', reason: `applicant-rejection:v1:${code}` }, 'idem-1');
    }
  });

  it('refuses internal / free-text / malformed reasons with 400 INVALID_REJECTION_REASON and dispatches nothing', async () => {
    for (const bad of ['HIGH_RISK', 'KYC_REJECT', 'OPS_REJECTED', 'INCOMPLETE', 'NOT_APPROVED because KYC failed', 'applicant-rejection:v1:NOT_APPROVED', 'missing_documents', '', 'MISSING_DOCUMENTS ']) {
      const s = svc(); const cmd = jest.spyOn(s, 'command').mockResolvedValue({} as never);
      let thrown: unknown;
      try { await s.rejectApplication('ops_1', 'pap_1', bad); } catch (e) { thrown = e; }
      expect(thrown).toBeInstanceOf(ApiError);
      const err = thrown as ApiError;
      expect(err.getStatus()).toBe(400);
      expect((err.getResponse() as { code: string }).code).toBe('INVALID_REJECTION_REASON');
      if (bad) expect(err.message).not.toContain(bad); // the refused internal text is not echoed back to the caller either
      expect(cmd).not.toHaveBeenCalled();
    }
  });
});
