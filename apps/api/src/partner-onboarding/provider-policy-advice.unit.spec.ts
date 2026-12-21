import { adviceForConnection, enterprisePolicyAdvice } from './provider-policy-advice';
import { CONN_KINDS } from './steps';

describe('provider-policy-advice (E09 / ADR-109)', () => {
  it('covers every ConnKind with EG pack credentials and forces manual review for fixture mode', () => {
    for (const kind of CONN_KINDS) {
      const a = adviceForConnection({ kind, market: 'EG', readiness: {} });
      expect(a.countryCode).toBe('EG');
      expect(a.productionVerificationRequired).toBe(true);
      expect(a.straightThroughEligible).toBe(false);
      expect(a.risk.forceManualReview).toBe(true);
      expect(a.risk.reasons).toContain('FIXTURE_VERIFICATION');
      expect(a.documents.length).toBeGreaterThan(0);
      expect(a.credentials.length).toBeGreaterThan(0);
    }
  });

  it('RADIOLOGY requires radiation safety; PHARMACY requires EDA; DENTAL requires the Dental Syndicate, not the Medical Syndicate (N-5, engines 0.14.0)', () => {
    const rad = adviceForConnection({ kind: 'RADIOLOGY', market: 'EG' });
    expect(rad.documents.some((d) => d.key === 'radiation_safety')).toBe(true);
    expect(rad.credentials.some((c) => c.key === 'radiation')).toBe(true);

    const ph = adviceForConnection({ kind: 'PHARMACY', market: 'EG' });
    expect(ph.credentials.some((c) => c.registry === 'EDA')).toBe(true);

    const den = adviceForConnection({ kind: 'DENTAL', market: 'EG' });
    expect(den.credentials.some((c) => c.registry === 'DENTAL_SYNDICATE')).toBe(true);
    expect(den.credentials.some((c) => c.registry === 'EMS')).toBe(false);
  });

  it('never grants marketplace activation under fixture verification even when readiness looks complete', () => {
    const a = adviceForConnection({
      kind: 'CLINIC',
      market: 'EG',
      readiness: {
        verificationMode: 'FIXTURE',
        agreementsSigned: true,
        subscriptionReady: true,
        payReady: true,
        workspaceProvisioned: true,
        marketplaceEligible: true,
        operatingMode: 'KIORLY_MARKETPLACE',
      },
    });
    expect(a.activationGates.marketplaceParticipation).toBe(false);
    expect(a.activationGates.regulatedClinical).toBe(false);
    expect(a.straightThroughEligible).toBe(false);
  });

  it('Mode D merges CLINIC+PHARMACY+LAB requirements and still requires a human', () => {
    const a = enterprisePolicyAdvice({
      verticals: ['CLINIC', 'PHARMACY', 'LAB'],
      organizationType: 'MULTI_VERTICAL',
      operatingMode: 'COMBINED',
    });
    expect(a.mode).toBe('D');
    expect(a.decisionRequired).toBe(true);
    expect(a.organizationType).toBe('MULTI_VERTICAL');
    expect(a.straightThroughEligible).toBe(false);
    expect(a.credentials.some((c) => c.registry === 'EDA')).toBe(true);
    expect(a.verticals).toEqual(['CLINIC', 'PHARMACY', 'LAB']);
  });

  it('Mode D with multiple verticals defaults MULTI_VERTICAL when org type omitted', () => {
    const a = enterprisePolicyAdvice({ verticals: ['CLINIC', 'RADIOLOGY'] });
    expect(a.organizationType).toBe('MULTI_VERTICAL');
    expect(a.mode).toBe('D');
    expect(a.documents.some((d) => d.key === 'radiation_safety')).toBe(true);
  });

  it('Mode D single vertical with mode hint uses ENTERPRISE_GROUP', () => {
    const a = enterprisePolicyAdvice({ verticals: ['CLINIC'], organizationType: 'ENTERPRISE_GROUP' });
    expect(a.organizationType).toBe('ENTERPRISE_GROUP');
    expect(a.mode).toBe('D');
  });
});

/** Cross-vertical Mode A/B/C smoke: policy advice stays fixture-safe for every ConnKind. */
describe('Modes A/B/C policy smoke', () => {
  it('Mode A standalone uses KIORLY_STANDALONE without marketplace activation under fixture', () => {
    const a = adviceForConnection({
      kind: 'CLINIC',
      readiness: { operatingMode: 'KIORLY_STANDALONE', verificationMode: 'FIXTURE' },
    });
    expect(a.operatingMode).toBe('KIORLY_STANDALONE');
    expect(a.straightThroughEligible).toBe(false);
  });

  it('Mode B/C marketplace kinds stay fixture-blocked', () => {
    for (const kind of ['PHARMACY', 'LAB', 'RADIOLOGY', 'DENTAL'] as const) {
      const a = adviceForConnection({ kind, readiness: { operatingMode: 'KIORLY_MARKETPLACE', verificationMode: 'FIXTURE' } });
      expect(a.straightThroughEligible).toBe(false);
      expect(a.productionVerificationRequired).toBe(true);
    }
  });
});
