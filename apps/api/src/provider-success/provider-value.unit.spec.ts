import { providerHealth, providerRoi } from './provider-value';

describe('provider value (shared engines adoption)', () => {
  const b = (id: string, state: 'VERIFIED' | 'OBSERVED', amountMinor: number, dedupeKey: string) => ({ id, kind: 'RECOVERED_REVENUE' as const, currency: 'EGP', amountMinor, state, dedupeKey, evidenceRefs: state === 'VERIFIED' ? ['e'] : [] });
  it('counts only verified benefits and does not double count', () => {
    const r = providerRoi([b('a', 'VERIFIED', 100_000, 'k'), b('a2', 'OBSERVED', 100_000, 'k'), b('c', 'OBSERVED', 5_000, 'z')], [{ kind: 'SUBSCRIPTION', currency: 'EGP', amountMinor: 50_000 }], { currency: 'EGP', costScopeComplete: true });
    expect(r.verifiedGrossBenefitMinor).toBe(100_000);
    expect(r.roiBps).toBe(10_000);
    expect(r.pipelineByState.OBSERVED).toBe(5_000);
  });
  it('reports insufficient data instead of a guessed health score and never restricts service', () => {
    const h = providerHealth({ workflowCompletionBps: null, activeUsersBps: null, featureAdoptionBps: null, unresolvedIssues: null, supportTicketsPer100Users: null, feedbackBps: null, subscription: 'ACTIVE', verifiedValueMultipleBps: null });
    expect(h.status).toBe('INSUFFICIENT_DATA');
    expect(h.restrictsService).toBe(false);
  });
});
