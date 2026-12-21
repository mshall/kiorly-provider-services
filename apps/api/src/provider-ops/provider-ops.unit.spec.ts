import { providerOnboarding, providerOnboardingWorkflow } from '@kiorly/engines';
import { dedupeKeyOf, detect, lastProvisioningFailed, nextStatus } from './detector';
import { QUEUES, QUEUE_DEFS, SIGNAL_QUEUES, escalationLevel, needsChecker, pickAgent, priorityFor, renderMessage, slaDueAt, slaMinutesFor } from './queues';

/** OB-15 pure core: the queue catalogue (§26), the exception detector, SLA and escalation, skill routing and the resume planner. Synthetic records only. */
type Rec = providerOnboardingWorkflow.OnboardingRecord;
const AT = '2026-12-04T09:00:00.000Z';
const pack = () => providerOnboarding.resolvePolicy({ country: 'EG', verticals: ['PHARMACY'], organizationType: 'SINGLE_BRANCH', operatingMode: 'KIORLY_MARKETPLACE' as never, orgRef: 'org_u' });
const rec = (o: Partial<Rec> = {}): Rec => ({ ...providerOnboardingWorkflow.createRecord({ applicationId: 'pap_u1', orgRef: 'org_u', countryCode: 'EG', verticals: ['PHARMACY'], organizationType: 'SINGLE_BRANCH', operatingMode: 'KIORLY_MARKETPLACE' as never, verificationMode: 'FIXTURE', at: AT, by: 'ops' }, pack()), ...o });
const risk = (r: Rec) => providerOnboarding.assessRisk(providerOnboardingWorkflow.toDraft(r), pack());
const run = (r: Rec, now = new Date(AT)) => detect({ record: r, risk: risk(r), renewalOpenDays: 90, now });
const setTasks = (r: Rec, status: string, filter: (k: string, kind: string) => boolean = () => true) => { for (const t of Object.values(r.tasks)) if (filter(t.key, t.kind)) (t as { status: string }).status = status; return r; };

describe('OB-15 queue catalogue', () => {
  it('covers every §26 queue with a skill, a required action and ACKNOWLEDGE; signal queues are outage, migration and appeal', () => {
    expect(QUEUES).toHaveLength(15);
    for (const q of QUEUES) { expect(QUEUE_DEFS[q].skill).toBeTruthy(); expect(QUEUE_DEFS[q].requiredAction).toMatch(/^[A-Z_]+$/); expect(QUEUE_DEFS[q].actions).toContain('ACKNOWLEDGE'); }
    expect(SIGNAL_QUEUES.sort()).toEqual(['APPEAL', 'MIGRATION_FAILURE', 'PROVIDER_OUTAGE']);
    expect(QUEUE_DEFS.EXPIRING_CREDENTIAL.blocking).toBe(false);
  });
  it('maker-checker: risk, duplicate, rejection, suspension and appeal decisions need a second person; a task verification only on identity and risk queues', () => {
    expect(needsChecker('HIGH_RISK', 'CLEAR_RISK_SIGNAL')).toBe(true);
    expect(needsChecker('DUPLICATE', 'MARK_NOT_DUPLICATE')).toBe(true);
    expect(needsChecker('MISSING_DOCUMENTS', 'REJECT_APPLICATION')).toBe(true);
    expect(needsChecker('VERIFICATION_FAILURE', 'VERIFY_TASK')).toBe(false);
    expect(needsChecker('IDENTITY_MISMATCH', 'VERIFY_TASK')).toBe(true);
    expect(needsChecker('MISSING_DOCUMENTS', 'REQUEST_PROVIDER_ACTION')).toBe(false);
  });
  it('priority follows risk (HIGH one step up, BLOCK always P1) and the SLA is the tighter of the priority and the queue', () => {
    expect(priorityFor('MISSING_DOCUMENTS', 'LOW')).toBe('P3');
    expect(priorityFor('MISSING_DOCUMENTS', 'HIGH')).toBe('P2');
    expect(priorityFor('CONTRACT', 'BLOCK')).toBe('P1');
    expect(slaMinutesFor('PROVIDER_OUTAGE', 'P1')).toBe(120);
    expect(slaMinutesFor('PAYMENT', 'P2')).toBe(24 * 60);
    expect(slaDueAt('MISSING_DOCUMENTS', 'P3', new Date(AT)).toISOString()).toBe('2026-12-07T09:00:00.000Z');
  });
  it('escalation: 0 on time, 1 at 75 %, 2 at breach, 3 at 150 %; a paused clock stops at the pause', () => {
    const c = { createdAt: new Date('2026-12-04T00:00:00Z'), slaDueAt: new Date('2026-12-04T04:00:00Z') };
    const at = (h: number) => new Date(Date.parse('2026-12-04T00:00:00Z') + h * 3_600_000);
    expect([1, 3, 4, 6].map((h) => escalationLevel(c, at(h)))).toEqual([0, 1, 2, 3]);
    expect(escalationLevel({ ...c, slaPausedAt: at(1) }, at(10))).toBe(0);
  });
  it('routing: least-loaded active agent with the skill and capacity; ties by id; none = unassigned', () => {
    const agents = [{ sub: 'b', skills: ['DOCUMENTS'], active: true, maxOpen: 5, open: 1 }, { sub: 'a', skills: ['DOCUMENTS'], active: true, maxOpen: 5, open: 1 }, { sub: 'c', skills: ['DOCUMENTS'], active: true, maxOpen: 2, open: 2 }, { sub: 'd', skills: ['IDENTITY'], active: true, maxOpen: 5, open: 0 }, { sub: 'e', skills: ['DOCUMENTS'], active: false, maxOpen: 5, open: 0 }];
    expect(pickAgent(agents, 'DOCUMENTS')).toBe('a');
    expect(pickAgent(agents, 'DOCUMENTS', ['a'])).toBe('b');
    expect(pickAgent(agents, 'COMMERCIAL')).toBeNull();
  });
  it('provider messages carry the application reference only, in Arabic and English', () => {
    expect(renderMessage('DOCUMENTS_NEEDED', 'en', 'ref123').body).toContain('ref123');
    expect(renderMessage('DOCUMENTS_NEEDED', 'ar', 'ref123').body).toMatch(/ref123.*كيورلي/);
  });
});

describe('OB-15 detector', () => {
  it('missing documents while the application waits for them; nothing once everything is in hand', () => {
    const r = rec({ status: 'AWAITING_DOCUMENTS' });
    const d = run(r).find((x) => x.queue === 'MISSING_DOCUMENTS')!;
    expect(d.reasonCodes).toContain('DOCUMENT_MISSING:pharmacy_licence');
    setTasks(r, 'SUBMITTED', (_k, kind) => kind === 'DOCUMENT');
    expect(run(r).some((x) => x.queue === 'MISSING_DOCUMENTS')).toBe(false);
  });
  it('low OCR confidence, identity mismatch, duplicate, high risk and regulatory signals each open their own queue (regulatory wins over high risk)', () => {
    const q = (o: Partial<Rec>) => run(rec({ status: 'VERIFICATION_IN_PROGRESS', ...o })).map((x) => x.queue);
    expect(q({ ocrConfidenceMin: 0.6 })).toContain('LOW_CONFIDENCE_EXTRACTION');
    expect(q({ riskSignals: ['NAME_MISMATCH'] })).toEqual(expect.arrayContaining(['IDENTITY_MISMATCH', 'HIGH_RISK']));
    expect(q({ duplicateScore: 0.9 })).toEqual(expect.arrayContaining(['DUPLICATE', 'HIGH_RISK']));
    const reg = q({ riskSignals: ['SANCTIONS_HIT'] });
    expect(reg).toContain('REGULATORY'); expect(reg).not.toContain('HIGH_RISK');
    expect(q({})).toEqual([]); // FIXTURE verification alone is MEDIUM: not an exception
  });
  it('a failed mandatory verification is one case per task', () => {
    const r = setTasks(rec({ status: 'VERIFICATION_IN_PROGRESS' }), 'REJECTED', (k) => k === 'pharmacy_licence' || k === 'national_id');
    const f = run(r).filter((x) => x.queue === 'VERIFICATION_FAILURE');
    expect(f.map((x) => x.subjectKey).sort()).toEqual(['national_id', 'pharmacy_licence']);
    expect(dedupeKeyOf('pap_u1', f[0]!)).toMatch(/^pap_u1:VERIFICATION_FAILURE:/);
  });
  it('stale agreement and payment, pending compensations, expiring and lapsed credentials, suspension and restriction', () => {
    const later = new Date(Date.parse(AT) + 4 * 86_400_000);
    expect(run(rec({ status: 'AWAITING_AGREEMENT' }), later).map((x) => x.queue)).toEqual(['CONTRACT']);
    expect(run(rec({ status: 'AWAITING_AGREEMENT' })).map((x) => x.queue)).toEqual([]);
    expect(run(rec({ status: 'AWAITING_PAYMENT' }), later).map((x) => x.queue)).toEqual(['PAYMENT']);
    expect(run(rec({ status: 'AWAITING_MANUAL_REVIEW', pendingCompensations: ['PHARMACY:PRODUCT_TENANT'] }))[0]).toMatchObject({ queue: 'PROVISIONING_FAILURE', reasonCodes: ['COMPENSATION_PENDING:PHARMACY:PRODUCT_TENANT'] });
    const exp = setTasks(rec({ status: 'ACTIVATED' }), 'VERIFIED'); exp.tasks.pharmacy_licence!.expiresOn = '2027-01-10';
    expect(run(exp).filter((x) => x.queue === 'EXPIRING_CREDENTIAL').map((x) => x.subjectKey)).toEqual(['pharmacy_licence']);
    const lapsed = setTasks(rec({ status: 'RESTRICTED', restrictedCapabilities: ['marketplace.pharmacy_orders'] }), 'VERIFIED'); (lapsed.tasks.eda_pharmacy as { status: string }).status = 'EXPIRED';
    const l = run(lapsed);
    expect(l.find((x) => x.queue === 'EXPIRING_CREDENTIAL')!.reasonCodes).toEqual(['CREDENTIAL_EXPIRED']);
    expect(l.find((x) => x.queue === 'SUSPENDED_PROVIDER')!.reasonCodes).toContain('RESTRICTED:marketplace.pharmacy_orders');
    expect(run(rec({ status: 'SUSPENDED' })).map((x) => x.queue)).toEqual(['SUSPENDED_PROVIDER']);
    expect(run(rec({ status: 'REJECTED', riskSignals: ['SANCTIONS_HIT'] }))).toEqual([]); // closed applications have no exceptions
  });
});

describe('OB-15 resume planner (the workflow continues from where it waited)', () => {
  it('manual review with everything verified goes to the agreement; with a bad task back to the provider; a provisioning failure re-runs provisioning', () => {
    expect(nextStatus(setTasks(rec({ status: 'AWAITING_MANUAL_REVIEW' }), 'VERIFIED'))).toBe('AWAITING_AGREEMENT');
    expect(nextStatus(setTasks(rec({ status: 'AWAITING_MANUAL_REVIEW' }), 'REJECTED', (k) => k === 'national_id'))).toBe('AWAITING_PROVIDER_ACTION');
    const failed = rec({ status: 'AWAITING_MANUAL_REVIEW', history: [{ at: AT, by: 's', kind: 'APPLICATION', from: 'PROVISIONING', to: 'AWAITING_MANUAL_REVIEW', idempotencyKey: 'k' }] });
    expect(lastProvisioningFailed(failed)).toBe(true);
    expect(nextStatus(failed)).toBe('RETRY_PROVISIONING');
    expect(nextStatus({ ...failed, pendingCompensations: ['x'] })).toBeNull();
  });
  it('documents in hand move the provider-action wait on to verification; nothing moves past the agreement or activation', () => {
    expect(nextStatus(setTasks(rec({ status: 'AWAITING_PROVIDER_ACTION' }), 'SUBMITTED', (_k, kind) => kind === 'DOCUMENT'))).toBe('AWAITING_VERIFICATION');
    expect(nextStatus(rec({ status: 'AWAITING_PROVIDER_ACTION' }))).toBeNull();
    expect(nextStatus(rec({ status: 'AWAITING_VERIFICATION' }))).toBe('VERIFICATION_IN_PROGRESS');
    for (const s of ['AWAITING_AGREEMENT', 'AWAITING_PAYMENT', 'READY_FOR_ACTIVATION', 'ACTIVATED'] as const) expect(nextStatus(rec({ status: s }))).toBeNull();
  });
  it('every planned step is a legal engine transition', () => {
    for (const s of Object.keys(providerOnboardingWorkflow.WORKFLOW_V1.transitions) as Rec['status'][]) {
      for (const variant of [rec({ status: s }), setTasks(rec({ status: s }), 'VERIFIED'), setTasks(rec({ status: s }), 'SUBMITTED', (_k, kind) => kind === 'DOCUMENT')]) {
        const n = nextStatus(variant);
        if (n && n !== 'RETRY_PROVISIONING') expect(providerOnboardingWorkflow.WORKFLOW_V1.transitions[s]).toContain(n);
      }
    }
  });
});
