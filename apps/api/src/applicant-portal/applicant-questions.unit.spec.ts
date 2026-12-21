import { planFor, progressOf, setupProblems, validateAnswers, type Setup } from './applicant-questions';

/** OB-14: the applicant's questions come from the policy pack: only what it requires, each thing asked once, nothing Passport knows, no ID or bank numbers. */
describe('applicant questions from the policy pack', () => {
  const clinicPharmacy: Setup = { market: 'EG', providerType: 'ORGANISATION', organizationType: 'MULTI_VERTICAL', verticals: ['CLINIC', 'PHARMACY'], mode: 'D' };
  const nurse: Setup = { market: 'EG', providerType: 'PROFESSIONAL', organizationType: 'INDEPENDENT_PROFESSIONAL', verticals: ['NURSE'], mode: 'B' };

  it('asks a shared question once across two verticals (professional licence for clinic and pharmacy)', () => {
    const p = planFor(clinicPharmacy);
    const keys = p.questions.map((q) => q.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.filter((k) => k === 'professional_licence_number')).toHaveLength(1);
    expect(keys).toEqual(expect.arrayContaining(['legal_name_ar', 'cr_number', 'tax_card_number', 'facility_licence_number', 'pharmacy_licence_number', 'syndicate_number', 'branch_count']));
    expect(p.documents.map((d) => d.key)).toEqual(expect.arrayContaining(['national_id', 'bank_proof', 'pharmacy_licence']));
    expect(p.documents.find((d) => d.key === 'tax_registration_card')?.evidenceOnly).toBe(true);
  });

  it('asks only what the pack requires: an independent nurse gets no company, tax or pharmacy questions; Mode B needs bank proof, Mode A does not', () => {
    const p = planFor(nurse);
    const keys = p.questions.map((q) => q.key);
    expect(keys).not.toEqual(expect.arrayContaining(['cr_number']));
    expect(keys.some((k) => /^(cr_|tax_|pharmacy_|branch_)/.test(k))).toBe(false);
    expect(keys).toContain('practice_name_ar');
    expect(p.documents.map((d) => d.key)).toContain('bank_proof');
    expect(planFor({ ...nurse, mode: 'A' }).documents.map((d) => d.key)).not.toContain('bank_proof');
  });

  it('never asks a national ID or bank account number, nor anything Passport knows', () => {
    const keys = planFor(clinicPharmacy).questions.map((q) => q.key).join(' ');
    expect(keys).not.toMatch(/national|iban|account|bank|email|phone|mobile/);
  });

  it('setup must be complete and coherent (Mode D only for groups; a single professional has one vertical)', () => {
    expect(setupProblems({})).toEqual(['market', 'providerType', 'organizationType', 'verticals', 'mode']);
    expect(setupProblems({ ...nurse, mode: 'D' })).toContain('mode');
    expect(setupProblems({ ...nurse, verticals: ['NURSE', 'PHYSIO'] })).toContain('verticals');
    expect(setupProblems({ ...nurse, providerType: 'ORGANISATION' })).toContain('organizationType');
    expect(setupProblems(clinicPharmacy)).toEqual([]);
    expect(() => planFor({ ...nurse, market: 'ZZ' })).toThrow(); // unknown market: fail closed
  });

  it('validates with clear codes: required, pattern, past expiry, options, numbers (Arabic-Indic digits accepted), and refuses unknown keys', () => {
    const p = planFor(clinicPharmacy);
    const e = validateAnswers(p, { legal_name_ar: 'ص', governorate: 'ATLANTIS', branch_count: '٣', professional_licence_expiry: '2020-01-01', cr_number: '<script>', other: 'x' }, { today: '2026-12-04' });
    const by = Object.fromEntries(e.map((x) => [x.key, x.code]));
    expect(by).toMatchObject({ legal_name_ar: 'PATTERN', governorate: 'NOT_AN_OPTION', professional_licence_expiry: 'IN_THE_PAST', cr_number: 'PATTERN', other: 'NOT_ASKED', city: 'REQUIRED' });
    expect(by.branch_count).toBeUndefined();
    expect(validateAnswers(p, { city: 'Cairo' }, { partial: true })).toEqual([]);
  });

  it('progress shows each step, the remaining ones and a percentage', () => {
    const plan = planFor(nurse);
    const p0 = progressOf({ verified: true, setup: nurse, answers: {}, plan, documentsWithEvidence: [], submitted: false });
    expect(p0.next).toBe('ORGANISATION');
    expect(p0.remaining).toEqual(['ORGANISATION', 'CREDENTIALS', 'DOCUMENTS', 'REVIEW']);
    const answers = { practice_name_ar: 'منى عادل', governorate: 'CAIRO', city: 'Maadi', professional_licence_number: 'N-12345', professional_licence_expiry: '2030-01-01', syndicate_number: '778899' };
    const p1 = progressOf({ verified: true, setup: nurse, answers, plan, documentsWithEvidence: plan.documents.map((d) => d.key), submitted: false });
    expect(p1.next).toBe('REVIEW');
    expect(p1.percent).toBeGreaterThan(p0.percent);
    expect(p1.percent).toBeLessThan(100);
  });
});
