/**
 * End-to-end *composition* smoke for everything buildable without live gov/Passport.
 * Not a Playwright joint stack — exercises the same pure adapters products call.
 */
import { analysePartnerDocument } from './document-intelligence';
import { enterpriseApplicationDraft, guidedBodies } from './guided-onboarding';
import { governmentRegistryPanel } from './government-registry-gate';
import { adviceForConnection, enterprisePolicyAdvice } from './provider-policy-advice';
import { radiologyPassportHandshake } from './radiology-handshake';
import { CONN_KINDS } from './steps';

describe('Provider onboarding buildable E2E smoke', () => {
  it('Mode A standalone CLINIC: policy fixture-blocked + EMS human gate', () => {
    const policy = adviceForConnection({
      kind: 'CLINIC',
      readiness: { operatingMode: 'KIORLY_STANDALONE', verificationMode: 'FIXTURE' },
    });
    expect(policy.operatingMode).toBe('KIORLY_STANDALONE');
    expect(policy.straightThroughEligible).toBe(false);
    const gates = governmentRegistryPanel('CLINIC', {});
    expect(gates[0]?.registry).toBe('EMS');
    expect(gates[0]?.liveIntegrationAllowed).toBe(false);
  });

  it('Mode B/C: every ConnKind has policy + human registry gate', () => {
    for (const kind of CONN_KINDS) {
      const policy = adviceForConnection({
        kind,
        readiness: { operatingMode: 'KIORLY_MARKETPLACE', verificationMode: 'FIXTURE' },
      });
      expect(policy.productionVerificationRequired).toBe(true);
      expect(policy.straightThroughEligible).toBe(false);
      expect(governmentRegistryPanel(kind, {}).length).toBeGreaterThan(0);
    }
  });

  it('Mode D multi-vertical merges requirements and stays fixture-safe', () => {
    const d = enterprisePolicyAdvice({
      verticals: ['CLINIC', 'PHARMACY', 'LAB', 'RADIOLOGY'],
      organizationType: 'MULTI_VERTICAL',
    });
    expect(d.mode).toBe('D');
    expect(d.decisionRequired).toBe(true);
    expect(d.credentials.some((c) => c.registry === 'EDA')).toBe(true);
    const draft = enterpriseApplicationDraft({
      applicationId: 'e2e-mode-d',
      verticals: ['CLINIC', 'PHARMACY'],
      organizationType: 'MULTI_VERTICAL',
    });
    expect(draft.verificationMode).toBe('FIXTURE');
  });

  it('document intelligence + guided messaging + radiology simulated handshake', () => {
    const blur = analysePartnerDocument({
      documentRef: 'e2e',
      mimeType: 'image/jpeg',
      byteLength: 800,
      label: 'lic#blur',
    });
    expect(blur.decisionRequired).toBe(true);
    expect(blur.recommendation).toBe('REPLACE');

    const guide = guidedBodies('SUBMITTED', 'en', adviceForConnection({ kind: 'PHARMACY' }));
    expect(guide.templateId).toContain('guide');
    expect(guide.body.length).toBeGreaterThan(20);

    const hs = radiologyPassportHandshake({ KX_RADIOLOGY_HANDSHAKE: 'simulated' });
    expect(hs.code).toBe('RADIOLOGY_PASSPORT_SIMULATED');
    expect(hs.detail.decisionRequired).toBe(true);
  });
});
