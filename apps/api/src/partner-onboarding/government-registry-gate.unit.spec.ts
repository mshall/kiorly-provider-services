import { governmentRegistryGate, governmentRegistryPanel, governmentRegistriesForKind } from './government-registry-gate';

describe('governmentRegistryGate (human confirmation)', () => {
  it('defaults to AWAITING_HUMAN_CONFIRMATION with live off', () => {
    const g = governmentRegistryGate('EMS', {});
    expect(g.integrationStatus).toBe('AWAITING_HUMAN_CONFIRMATION');
    expect(g.liveIntegrationAllowed).toBe(false);
    expect(g.humanVerificationRequired).toBe(true);
  });

  it('fixture advisory when KYC wire is on but founder live confirm is off', () => {
    const g = governmentRegistryGate('EDA', { KX_WIRE_KYC_LICENCE: 'true' });
    expect(g.integrationStatus).toBe('FIXTURE_ADVISORY_ONLY');
    expect(g.liveIntegrationAllowed).toBe(false);
    expect(g.humanVerificationRequired).toBe(true);
  });

  it('LIVE_ENABLED only when both wire and KX_GOV_REGISTRY_LIVE are set', () => {
    const g = governmentRegistryGate('MOH', { KX_WIRE_KYC_LICENCE: 'true', KX_GOV_REGISTRY_LIVE: 'true' });
    expect(g.integrationStatus).toBe('LIVE_ENABLED');
    expect(g.liveIntegrationAllowed).toBe(true);
    expect(g.humanVerificationRequired).toBe(true);
  });

  it('maps kinds to expected registries', () => {
    expect(governmentRegistriesForKind('PHARMACY')).toEqual(['EDA', 'PHARMACISTS_SYNDICATE']); // engines 0.14.0 (N-5): the professional syndicates are listed too
    expect(governmentRegistriesForKind('LAB')).toEqual(['MOH']);
    expect(governmentRegistriesForKind('CLINIC')).toEqual(['EMS']);
    expect(governmentRegistriesForKind('DENTAL')).toEqual(['DENTAL_SYNDICATE']);
    expect(governmentRegistriesForKind('NURSE')).toEqual(['NURSING_SYNDICATE']);
    for (const k of ['CLINIC', 'NURSE', 'PHARMACY', 'LAB', 'RADIOLOGY', 'DENTAL']) {
      const panel = governmentRegistryPanel(k, {});
      expect(panel.length).toBeGreaterThan(0);
      expect(panel.every((r) => r.humanVerificationRequired && r.liveIntegrationAllowed === false)).toBe(true);
    }
  });
});
