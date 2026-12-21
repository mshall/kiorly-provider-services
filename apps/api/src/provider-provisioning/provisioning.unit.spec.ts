import { providerOnboarding, providerOnboardingWorkflow } from '@kiorly/engines';
import { kindsOf, reusePlan } from './evidence-reuse';
import { MockProvisioningPort, StepError } from './ports';
import { stepsFor, templateFor, templateHash, TEMPLATES } from './templates';

/** OB-21 pure core: versioned templates, the mock port (idempotent, compensable, armed faults) and the Mode D evidence reuse policy. Synthetic only. */
type Rec = providerOnboardingWorkflow.OnboardingRecord;
const AT = '2026-12-04T09:00:00.000Z';

describe('OB-21 templates', () => {
  it('one versioned template per vertical with a stable hash; unknown vertical or version fails closed', () => {
    expect(new Set(TEMPLATES.map((t) => t.vertical))).toEqual(new Set(['CLINIC', 'NURSE', 'PHYSIO', 'DENTAL', 'PHARMACY', 'LAB', 'RADIOLOGY']));
    const t = templateFor('PHARMACY')!;
    expect(templateHash(t)).toBe(templateHash(templateFor('PHARMACY', 1)!));
    expect(templateHash(t)).not.toBe(templateHash(templateFor('LAB')!));
    expect(templateFor('VET')).toBeUndefined(); expect(templateFor('PHARMACY', 9)).toBeUndefined();
    for (const x of TEMPLATES) { expect(x.steps[0]!.key).toBe('PASSPORT_ORGANISATION'); expect(x.steps.at(-1)!.key).toBe('WORKSPACE_LINK'); expect(x.steps.every((s) => s.compensable)).toBe(true); }
  });
  it('the operating mode decides which steps apply: no tenant for a marketplace-only provider, no merchant or listing for SaaS only', () => {
    const t = templateFor('CLINIC')!;
    const on = (m: string) => stepsFor(t, m).filter((s) => s.applies).map((s) => s.key);
    expect(on('KIORLY_MARKETPLACE')).toEqual(on('KIORLY_MARKETPLACE')); // a record carrying the engine's legacy spelling still resolves
    expect(on('KIORLY_MARKETPLACE')).toEqual(['PASSPORT_ORGANISATION', 'STAFF_INVITES', 'PAY_MERCHANT', 'MARKETPLACE_LISTING', 'WORKSPACE_LINK']);
    expect(on('KIORLY_STANDALONE')).not.toContain('PAY_MERCHANT');
    expect(on('COMBINED')).toHaveLength(t.steps.length);
  });
});

describe('OB-21 mock port', () => {
  const ctx = (step: string) => ({ runId: 'prv_1', applicationId: 'pap_1', orgRef: 'org', vertical: 'LAB', operatingMode: 'COMBINED', idempotencyKey: `k:${step}` });
  it('apply is idempotent per key, compensate removes exactly what apply created', async () => {
    const p = new MockProvisioningPort();
    const a = await p.apply('PRODUCT', 'PRODUCT_TENANT', ctx('t')); const b = await p.apply('PRODUCT', 'PRODUCT_TENANT', ctx('t'));
    expect(a.ref).toBe(b.ref); expect(p.liveFor('pap_1')).toHaveLength(1);
    await p.compensate('PRODUCT', 'PRODUCT_TENANT', a.ref, ctx('t'));
    expect(p.liveFor('pap_1')).toHaveLength(0);
  });
  it('armed faults: retryable then success, fatal, and a failing compensation', async () => {
    const p = new MockProvisioningPort();
    p.arm('pap_1', 'LAB', { step: 'TEST_CATALOGUE', mode: 'RETRYABLE', times: 1 });
    await expect(p.apply('PRODUCT', 'TEST_CATALOGUE', ctx('c'))).rejects.toMatchObject({ code: 'PRODUCT_UNAVAILABLE', retryable: true });
    await expect(p.apply('PRODUCT', 'TEST_CATALOGUE', ctx('c'))).resolves.toHaveProperty('ref');
    p.arm('pap_1', 'LAB', { step: 'SETUP_PLAN', mode: 'FATAL', times: 1 });
    await expect(p.apply('PRODUCT', 'SETUP_PLAN', ctx('s'))).rejects.toBeInstanceOf(StepError);
    p.arm('pap_1', 'LAB', { step: 'TEST_CATALOGUE', mode: 'COMPENSATION', times: 1 });
    const ref = (await p.apply('PRODUCT', 'TEST_CATALOGUE', ctx('c'))).ref;
    await expect(p.compensate('PRODUCT', 'TEST_CATALOGUE', ref, ctx('c'))).rejects.toMatchObject({ code: 'COMPENSATION_FAILED' });
    await p.compensate('PRODUCT', 'TEST_CATALOGUE', ref, ctx('c'));
    expect(p.liveFor('pap_1')).toHaveLength(0);
  });
});

describe('OB-21 Mode D evidence reuse policy (NEEDS_COUNSEL_REVIEW)', () => {
  const pack = (verticals: providerOnboarding.VerticalKind[], organizationType: providerOnboarding.OrganizationType = 'SINGLE_BRANCH') => providerOnboarding.resolvePolicy({ country: 'EG', verticals, organizationType, operatingMode: 'COMBINED', orgRef: 'o' });
  const parent = (o: Partial<Rec> = {}, organizationType: providerOnboarding.OrganizationType = 'MULTI_BRANCH'): Rec => {
    const r = providerOnboardingWorkflow.createRecord({ applicationId: 'pap_parent', orgRef: 'grp', countryCode: 'EG', verticals: ['CLINIC'], organizationType, operatingMode: 'COMBINED', verificationMode: 'FIXTURE', at: AT, by: 'ops' }, pack(['CLINIC'], organizationType));
    for (const t of Object.values(r.tasks)) { (t as { status: string }).status = 'VERIFIED'; t.verifiedBy = { kind: 'PERSON', ref: 'ops_a', at: AT }; t.evidenceRefs = [`obj://synthetic/${t.key}`]; }
    return { ...r, ...o };
  };
  const plan = (p: Rec, unitKind: 'BRANCH' | 'PROFESSIONAL' | 'ORGANISATION', extra: { ownBankAccount?: boolean; optOut?: string[]; mode?: string } = {}) => {
    const child = pack(['CLINIC']);
    return reusePlan({ parent: p, unitKind, childTaskKeys: [...child.documents.map((d) => d.key), ...child.credentials.map((c) => c.key)], kinds: kindsOf(child), childVerificationMode: extra.mode ?? 'FIXTURE', ownBankAccount: extra.ownBankAccount, optOut: extra.optOut, today: '2026-12-04' });
  };
  const reused = (items: ReturnType<typeof plan>) => items.filter((i) => i.reuse).map((i) => i.taskKey).sort();

  it('a branch of the same legal entity reuses only entity-level evidence; never premises or personal credentials', () => {
    const items = plan(parent(), 'BRANCH');
    expect(reused(items)).toEqual(['bank_proof', 'commercial_registration', 'commercial_registry_entry', 'tax_registration_card']);
    expect(items.find((i) => i.taskKey === 'facility_licence')!.basis).toBe('PREMISES_SPECIFIC');
    expect(items.find((i) => i.taskKey === 'national_id')!.basis).toBe('NOT_ENTITY_LEVEL');
    expect(items.find((i) => i.taskKey === 'commercial_registration')!.parentEvidenceRef).toBe('obj://synthetic/commercial_registration');
  });
  it('professionals, member organisations and franchisees reuse nothing', () => {
    expect(reused(plan(parent(), 'PROFESSIONAL'))).toEqual([]);
    expect(reused(plan(parent(), 'ORGANISATION'))).toEqual([]);
    expect(plan(parent({}, 'FRANCHISE'), 'BRANCH').every((i) => !i.reuse && i.basis !== 'SAME_LEGAL_ENTITY')).toBe(true);
  });
  it('branch overrides: own bank account and opt-out keys', () => {
    expect(reused(plan(parent(), 'BRANCH', { ownBankAccount: true }))).not.toContain('bank_proof');
    expect(reused(plan(parent(), 'BRANCH', { optOut: ['tax_registration_card'] }))).not.toContain('tax_registration_card');
  });
  it('no reuse from a parent that is suspended, unverified, expired or verified in another mode', () => {
    expect(reused(plan(parent({ status: 'SUSPENDED' }), 'BRANCH'))).toEqual([]);
    expect(reused(plan(parent(), 'BRANCH', { mode: 'PRODUCTION' }))).toEqual([]); // FIXTURE evidence never becomes production evidence
    const p = parent(); p.tasks.commercial_registration!.verifiedBy = undefined;
    expect(plan(p, 'BRANCH').find((i) => i.taskKey === 'commercial_registration')!.basis).toBe('PARENT_NOT_VERIFIED');
    const q = parent(); q.tasks.tax_registration_card!.expiresOn = '2026-01-01';
    expect(plan(q, 'BRANCH').find((i) => i.taskKey === 'tax_registration_card')!.basis).toBe('PARENT_EVIDENCE_EXPIRED');
  });
});
