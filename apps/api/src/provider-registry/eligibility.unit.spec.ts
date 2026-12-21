import { evaluateEligibility, type EligibilityFacts } from './eligibility';

const AT = new Date('2027-03-01T10:00:00Z');
const ok: EligibilityFacts = {
  market: 'EG', procedureId: 'proc_knee',
  practitioner: { status: 'VERIFIED', market: 'EG', licenceValidTo: new Date('2028-01-01') },
  facility: { status: 'VERIFIED', market: 'EG', licenceValidTo: null, procedureCapabilities: ['proc_knee'] },
  affiliation: { status: 'ACTIVE' }, privilege: { status: 'ACTIVE' },
};
const reasons = (o: Partial<EligibilityFacts>) => evaluateEligibility({ ...ok, ...o }, AT).reasons;

describe('surgical eligibility', () => {
  it('is eligible only when every independent fact holds', () => expect(evaluateEligibility(ok, AT)).toEqual({ eligible: true, reasons: [] }));
  it.each([
    [{ practitioner: null }, 'PRACTITIONER_NOT_REGISTERED'],
    [{ practitioner: { ...ok.practitioner!, status: 'SUSPENDED' } }, 'PRACTITIONER_NOT_VERIFIED'],
    [{ practitioner: { ...ok.practitioner!, licenceValidTo: AT } }, 'PRACTITIONER_LICENCE_EXPIRED'],
    [{ practitioner: { ...ok.practitioner!, market: 'SA' } }, 'PRACTITIONER_MARKET_MISMATCH'],
    [{ facility: null }, 'FACILITY_NOT_REGISTERED'],
    [{ facility: { ...ok.facility!, procedureCapabilities: [] } }, 'FACILITY_PROCEDURE_NOT_SUPPORTED'],
    [{ affiliation: null }, 'AFFILIATION_NOT_ACTIVE'],
    [{ affiliation: { status: 'REQUESTED' } }, 'AFFILIATION_NOT_ACTIVE'],
    [{ privilege: { status: 'REVOKED' } }, 'PRIVILEGE_NOT_ACTIVE'],
    [{ privilege: { status: 'ACTIVE', validTo: AT } }, 'PRIVILEGE_NOT_ACTIVE'],
    [{ procedureId: null }, 'PROCEDURE_REQUIRED'],
  ] as const)('refuses %j', (o, code) => expect(reasons(o as Partial<EligibilityFacts>)).toContain(code));
});
