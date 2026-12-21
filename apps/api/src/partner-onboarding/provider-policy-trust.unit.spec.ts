import { adviceForConnection } from './provider-policy-advice';

/**
 * Verification report 4 Dec 2026: the E09 risk advice must never take its verification inputs from what the PARTNER sends. A partner could otherwise declare
 * `verificationMode: PRODUCTION` with no risk signals and clear FIXTURE_VERIFICATION and the forced manual review. Only Kiorly's own records (the `verification`
 * input) may say how a provider was verified; partner readiness only describes the organisation (type, operating mode, verticals).
 */
describe('E09 advice trusts Kiorly records only, never partner-declared verification', () => {
  const forged = {
    verificationMode: 'PRODUCTION', riskSignals: [], duplicateScore: 0, ocrConfidenceMin: 0.99,
    agreementsSigned: true, termsAcceptedAt: '2026-12-01', subscriptionReady: true, payReady: true, workspaceProvisioned: true, marketplaceEligible: true,
    operatingMode: 'KIORLY_MARKETPLACE',
  };

  it('a partner self-declaring PRODUCTION still gets fixture verification, forced manual review and no activation', () => {
    for (const kind of ['CLINIC', 'NURSE', 'PHARMACY', 'LAB', 'RADIOLOGY', 'DENTAL'] as const) {
      const a = adviceForConnection({ kind, market: 'EG', readiness: forged });
      expect(a.risk.reasons).toContain('FIXTURE_VERIFICATION');
      expect(a.risk.forceManualReview).toBe(true);
      expect(a.straightThroughEligible).toBe(false);
      expect(a.activationGates.marketplaceParticipation).toBe(false);
      expect(a.activationGates.regulatedClinical).toBe(false);
    }
  });

  it('a partner cannot hide risk: its own riskSignals, duplicate score or OCR confidence never lower the tier', () => {
    const honest = adviceForConnection({ kind: 'PHARMACY', market: 'EG', readiness: {} });
    const flattering = adviceForConnection({ kind: 'PHARMACY', market: 'EG', readiness: { riskSignals: [], duplicateScore: 0, ocrConfidenceMin: 1 } });
    expect(flattering.risk).toEqual(honest.risk);
  });

  it('Kiorly-held verification records are what move the advice (the only input that may)', () => {
    const fromKiorly = adviceForConnection({ kind: 'PHARMACY', market: 'EG', readiness: {}, verification: { riskSignals: ['DUPLICATE_SUSPECTED'] } });
    expect(fromKiorly.risk.reasons).toEqual(expect.arrayContaining(['FIXTURE_VERIFICATION']));
    expect(fromKiorly.risk.forceManualReview).toBe(true);
  });

  it('partner readiness may still describe the organisation (type and operating mode)', () => {
    const a = adviceForConnection({ kind: 'CLINIC', market: 'EG', readiness: { operatingMode: 'KIORLY_STANDALONE', organizationType: 'SINGLE_BRANCH' } });
    expect(a.operatingMode).toBe('KIORLY_STANDALONE'); expect(a.organizationType).toBe('SINGLE_BRANCH');
  });
});
