import { enterpriseApplicationDraft, guidedBodies } from './guided-onboarding';
import { adviceForConnection } from './provider-policy-advice';

describe('guidedBodies (MessagingHub templates)', () => {
  it('appends required docs on SUBMITTED when policy is present', () => {
    const policy = adviceForConnection({ kind: 'CLINIC', market: 'EG' });
    const m = guidedBodies('SUBMITTED', 'en', policy);
    expect(m.templateId).toBe('partner.onboarding.guide.submitted');
    expect(m.body.length).toBeGreaterThan(40);
    expect(m.body).toMatch(/Required documents/i);
  });

  it('supports Arabic CHANGES_REQUESTED without throwing', () => {
    const m = guidedBodies('CHANGES_REQUESTED', 'ar');
    expect(m.body.length).toBeGreaterThan(10);
    expect(m.templateId).toContain('changes_requested');
  });
});

describe('enterpriseApplicationDraft (Mode D)', () => {
  it('seeds a FIXTURE multi-vertical draft', () => {
    const d = enterpriseApplicationDraft({
      applicationId: 'app_mode_d',
      verticals: ['CLINIC', 'PHARMACY', 'LAB'],
      organizationType: 'MULTI_VERTICAL',
    });
    expect(d.mode).toBe('D');
    expect(d.verificationMode).toBe('FIXTURE');
    expect(d.verticals).toEqual(['CLINIC', 'PHARMACY', 'LAB']);
    expect(d.status).toBe('DRAFT');
    expect(Object.keys(d.tasks).length).toBeGreaterThan(0);
  });
});
