import { validatePolicyInput, nextPolicyVersion, nextSetVersion, isLoosening } from './availability-policy.core';

const base = { policyId: 'p1', level: 'COUNTRY', dimension: 'COUNTRY_ENABLEMENT', effect: 'ENABLE', reasonCode: 'COUNTRY_NOT_ENABLED', modes: ['STANDALONE_BUSINESS_OPERATION'], effectiveFrom: '2026-01-01T00:00:00.000Z', authorRef: 'a' };
describe('PMA U3 policy store core', () => {
  it('accepts a valid policy input', () => expect(validatePolicyInput(base as any)).toEqual([]));
  it('rejects unknown modes/dimension/effect/reason', () => {
    expect(validatePolicyInput({ ...base, modes: ['NOPE'] } as any)).toContain('MODES_INVALID');
    expect(validatePolicyInput({ ...base, dimension: 'NOPE' } as any)).toContain('DIMENSION_INVALID');
    expect(validatePolicyInput({ ...base, effect: 'NOPE' } as any)).toContain('EFFECT_INVALID');
    expect(validatePolicyInput({ ...base, reasonCode: 'NOPE' } as any)).toContain('REASON_CODE_INVALID');
  });
  it('rejects an empty modes array and a bad effective window', () => {
    expect(validatePolicyInput({ ...base, modes: [] } as any)).toContain('MODES_INVALID');
    expect(validatePolicyInput({ ...base, effectiveTo: '2025-01-01T00:00:00.000Z' } as any)).toContain('EFFECTIVE_TO_INVALID');
  });
  it('versions are monotonic', () => {
    expect(nextPolicyVersion([])).toBe(1);
    expect(nextPolicyVersion([1, 3, 2])).toBe(4);
    expect(nextSetVersion(7)).toBe(8);
  });
  it('flags a loosening for maker-checker', () => {
    expect(isLoosening('DENY', 'ENABLE')).toBe(true);
    expect(isLoosening('ENABLE', 'ENABLE')).toBe(false);
    expect(isLoosening('ENABLE', 'DENY')).toBe(false);
  });
});
