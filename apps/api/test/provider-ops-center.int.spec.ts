import { createCtx, TestCtx } from './harness';
import { ProviderApplicationsService } from '../src/provider-applications/provider-applications-public';

/**
 * OB-15 Provider Operations Center (mandate §26) on a private database. Detection, skill routing, SLA timers and escalation, maker-checker, provider
 * messages through the MessagingHub only, and the workflow resuming by itself when the last blocking case closes. Every row is synthetic.
 */
const APPS = '/api/v1/provider-applications';
const OPS = '/api/v1/admin/provider-ops';
const DOCS = ['national_id', 'commercial_registration', 'tax_registration_card', 'facility_licence', 'bank_proof', 'pharmacy_licence', 'syndicate_card', 'professional_licence'];
type H = { Authorization: string };

describe('provider operations center (OB-15)', () => {
  let c: TestCtx; let docA: H; let docB: H; let riskA: H; let riskB: H; let sa: H; let tech: H;
  const gate = (flagKey: string) => c.prisma.flagGateEvidence.create({ data: { flagKey, gateId: 'TEST-FIXTURE', approver: 'test fixture', approvedOn: new Date(), documentUrl: 'https://dev.invalid/fixture', recordedBy: 'TEST_FIXTURE' } }).then(() => c.flags.invalidate());
  const svc = () => c.get(ProviderApplicationsService) as ProviderApplicationsService;
  let n = 0;
  const newApp = async (o: Record<string, unknown> = {}, contact = true) => {
    const orgRef = `org_poc_${++n}`;
    if (contact) await c.prisma.partnerConnection.create({ data: { id: `pc_poc_${n}`, kind: 'PHARMACY', orgRef, name: 'Synthetic Pharmacy', contactEmail: `ops-test-${n}@example.test`, statusTokenHash: 'h', status: 'SUBMITTED' } });
    const r = await c.http().post(APPS).set(docA).set('Idempotency-Key', `poc-app-${n}-${Date.now()}`).send({ orgRef, market: 'EG', verticals: ['PHARMACY'], organizationType: 'SINGLE_BRANCH', operatingMode: 'KIORLY_MARKETPLACE', ...(contact ? { partnerConnectionId: `pc_poc_${n}` } : {}), ...o }).expect(201);
    return r.body.applicationId as string;
  };
  const submit = (id: string) => c.http().post(`${APPS}/${id}/submit`).set(docA).expect(200);
  const evidence = (id: string, k: string) => c.http().post(`${APPS}/${id}/tasks/${k}/evidence`).set(docA).send({ evidenceRef: `obj://synthetic/${k}` }).expect(200);
  const sync = (id?: string) => c.http().post(`${OPS}/sync`).set(docA).send(id ? { applicationId: id } : {}).expect(200);
  const cases = async (q: string) => (await c.http().get(`${OPS}/cases?${q}`).set(docA).expect(200)).body as any[];
  const app = async (id: string) => (await c.http().get(`${APPS}/${id}`).set(docA).expect(200)).body;
  const agent = (sub: string, skills: string[], maxOpen = 25) => c.http().put(`${OPS}/agents/${sub}`).set(sa).send({ skills, maxOpen }).expect(200);

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); delete process.env.KIORLY_ENV; });
  beforeEach(async () => {
    await c.reset();
    [docA, docB, riskA, riskB, tech] = await Promise.all(['ops_doc_a', 'ops_doc_b', 'ops_risk_a', 'ops_risk_b', 'ops_tech'].map((s) => c.as(s, { roles: ['ops_admin'] })));
    sa = await c.as('sa_poc', { roles: ['super_admin'] });
    await gate('kiorly.provider_ops_center');
    await agent('ops_doc_a', ['DOCUMENTS']); await agent('ops_doc_b', ['DOCUMENTS']); await agent('ops_risk_a', ['RISK_COMPLIANCE', 'IDENTITY']); await agent('ops_risk_b', ['RISK_COMPLIANCE', 'IDENTITY']); await agent('ops_tech', ['TECHNICAL']);
  });

  it('flag OFF: every change answers 403 FEATURE_DISABLED, reads stay available', async () => {
    await c.prisma.flagGateEvidence.deleteMany({ where: { flagKey: 'kiorly.provider_ops_center' } }); c.flags.invalidate();
    expect((await c.http().post(`${OPS}/sync`).set(docA).send({}).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED', key: 'kiorly.provider_ops_center' });
    expect((await c.http().get(`${OPS}/summary`).set(docA).expect(200)).body).toMatchObject({ enabled: false });
    await c.http().get(`${OPS}/catalogue`).set(docA).expect(200);
    await c.http().get(`${OPS}/cases`).set(await c.as('pat', { roles: ['patient'] })).expect(403);
  });

  it('detects missing documents, routes by skill and load, times the SLA, never opens a duplicate under concurrent runs', async () => {
    const id = await newApp(); await submit(id);
    const runs = await Promise.all(Array.from({ length: 5 }, () => sync(id)));
    expect(runs.reduce((s, r) => s + r.body.opened, 0)).toBe(1);
    const [k] = await cases(`applicationId=${id}`);
    expect(k).toMatchObject({ queue: 'MISSING_DOCUMENTS', skill: 'DOCUMENTS', priority: 'P3', requiredAction: 'REQUEST_MISSING_DOCUMENTS', assignee: 'ops_doc_a', status: 'OPEN', blocking: true });
    expect(k.reasonCodes).toEqual(expect.arrayContaining(DOCS.map((d) => `DOCUMENT_MISSING:${d}`)));
    expect(Date.parse(k.sla.dueAt) - Date.parse(k.createdAt)).toBe(72 * 3_600_000);
    const second = await newApp(); await submit(second); await sync(second);
    expect((await cases(`applicationId=${second}`))[0].assignee).toBe('ops_doc_b'); // least loaded with the skill
    const detail = (await c.http().get(`${OPS}/cases/${k.id}`).set(docA).expect(200)).body;
    expect(detail.events.map((e: any) => e.kind)).toEqual(['CREATED', 'ASSIGNED']);
    expect(detail.application.status).toBe('SUBMITTED');
    expect(detail.allowedActions.find((a: any) => a.action === 'REJECT_APPLICATION').needsChecker).toBe(true);
    expect(detail.providerContact).toBe(true);
  });

  it('asks the provider through the MessagingHub (SLA paused), and when the documents arrive the case clears and the application continues by itself', async () => {
    const id = await newApp(); await submit(id); await sync(id);
    const [k] = await cases(`applicationId=${id}`);
    const r = (await c.http().post(`${OPS}/cases/${k.id}/resolve`).set(docA).send({ action: 'REQUEST_PROVIDER_ACTION', params: { template: 'DOCUMENTS_NEEDED', locale: 'ar' } }).expect(200)).body;
    expect(r).toMatchObject({ outcome: 'WAITING_PROVIDER', status: 'WAITING_PROVIDER', sla: { paused: true } });
    const log = await c.prisma.messageLog.findFirst({ where: { templateId: 'provider.ops.documents_needed' } });
    expect(log).toMatchObject({ channel: 'EMAIL', locale: 'ar', mode: 'mock' });
    expect(log!.body).toContain(id.slice(-10));
    for (const d of DOCS) await evidence(id, d);
    const s = (await sync(id)).body; expect(s).toMatchObject({ cleared: 1, resumed: 1 });
    const done = (await c.http().get(`${OPS}/cases/${k.id}`).set(docA).expect(200)).body;
    expect(done.status).toBe('RESOLVED'); expect(done.resolution.action).toBe('AUTO_CLEARED');
    // SUBMITTED -> DOCUMENTS_PROCESSING -> AWAITING_VERIFICATION -> VERIFICATION_IN_PROGRESS: it continues, it does not restart
    expect((await app(id)).status).toBe('VERIFICATION_IN_PROGRESS');
    const audit = await c.prisma.auditLog.findFirst({ where: { action: 'provider_ops.workflow_resumed', resourceId: id } });
    expect((audit!.metadata as any).path).toEqual(['DOCUMENTS_PROCESSING', 'AWAITING_VERIFICATION', 'VERIFICATION_IN_PROGRESS']);
  });

  it('a provider message without a contact on file is refused; a message template outside the catalogue is refused', async () => {
    const id = await newApp({}, false); await submit(id); await sync(id);
    const [k] = await cases(`applicationId=${id}`);
    expect((await c.http().post(`${OPS}/cases/${k.id}/messages`).set(docA).send({ template: 'DOCUMENTS_NEEDED' }).expect(409)).body.code).toBe('NO_PROVIDER_CONTACT');
    expect((await c.http().post(`${OPS}/cases/${k.id}/messages`).set(docA).send({ template: 'FREE_TEXT' }).expect(400)).body.code).toBe('INVALID_TEMPLATE');
    expect(await c.prisma.messageLog.count()).toBe(0);
  });

  it('an inconclusive verification is a case per task; the person verifies it and the case closes; an unverified task needs the provider', async () => {
    const id = await newApp(); await submit(id); for (const d of DOCS) await evidence(id, d);
    await svc().command('ops_doc_a', id, { type: 'TASK', taskKey: 'pharmacy_licence', to: 'PROCESSING', verifier: { kind: 'PERSON', ref: 'ops_doc_a' } });
    await svc().command('ops_doc_a', id, { type: 'TASK', taskKey: 'pharmacy_licence', to: 'INCONCLUSIVE', verifier: { kind: 'PERSON', ref: 'ops_doc_a' } });
    await c.http().post(`${APPS}/${id}/tasks/national_id/decision`).set(docA).send({ decision: 'UNVERIFIED' }).expect(200);
    await sync(id);
    const vf = await cases(`applicationId=${id}&queue=VERIFICATION_FAILURE`);
    expect(vf.map((x) => x.subjectKey).sort()).toEqual(['national_id', 'pharmacy_licence']);
    const lic = vf.find((x) => x.subjectKey === 'pharmacy_licence');
    const r = (await c.http().post(`${OPS}/cases/${lic.id}/resolve`).set(docB).send({ action: 'VERIFY_TASK', params: { expiresOn: '2028-06-30' } }).expect(200)).body;
    expect(r.status).toBe('RESOLVED');
    expect((await app(id)).tasks.find((t: any) => t.taskKey === 'pharmacy_licence')).toMatchObject({ status: 'VERIFIED', verificationSource: 'HUMAN', expiresOn: '2028-06-30' });
    const nid = vf.find((x) => x.subjectKey === 'national_id');
    expect((await c.http().post(`${OPS}/cases/${nid.id}/resolve`).set(docB).send({ action: 'VERIFY_TASK' }).expect(409)).body.code).toBe('NEEDS_RESUBMISSION');
    const ev = (await c.http().get(`${OPS}/cases/${nid.id}`).set(docA).expect(200)).body.events.map((e: any) => e.kind);
    expect(ev).toContain('ACTION_FAILED');
  });

  it('maker-checker: clearing an identity and risk signal needs a second person with the skill; the proposer and an unskilled agent cannot approve', async () => {
    const id = await newApp(); await submit(id);
    await svc().command('system', id, { type: 'RISK', riskSignals: ['NAME_MISMATCH'], source: 'KIORLY' });
    await sync(id);
    const hr = (await cases(`applicationId=${id}&queue=HIGH_RISK`))[0];
    expect(hr).toMatchObject({ priority: 'P1', riskTier: 'HIGH', skill: 'RISK_COMPLIANCE' });
    expect((await cases(`applicationId=${id}&queue=IDENTITY_MISMATCH`))[0].priority).toBe('P1'); // P2 queue, one step up on HIGH risk
    const p = (await c.http().post(`${OPS}/cases/${hr.id}/resolve`).set(riskA).send({ action: 'CLEAR_RISK_SIGNAL' }).expect(200)).body;
    expect(p).toMatchObject({ outcome: 'AWAITING_APPROVAL', proposal: { action: 'CLEAR_RISK_SIGNAL', by: 'ops_risk_a' } });
    expect((await c.http().post(`${OPS}/cases/${hr.id}/approve`).set(riskA).expect(403)).body.code).toBe('MAKER_CANNOT_CHECK');
    expect((await c.http().post(`${OPS}/cases/${hr.id}/approve`).set(docB).expect(403)).body.code).toBe('CHECKER_LACKS_ROLE');
    expect((await c.http().post(`${OPS}/cases/${hr.id}/resolve`).set(riskB).send({ action: 'ACKNOWLEDGE' }).expect(409)).body.code).toBe('PROPOSAL_PENDING');
    const ok = (await c.http().post(`${OPS}/cases/${hr.id}/approve`).set(riskB).expect(200)).body;
    expect(ok).toMatchObject({ status: 'RESOLVED', resolution: { action: 'CLEAR_RISK_SIGNAL', by: 'ops_risk_a', approvedBy: 'ops_risk_b' } });
    expect((await cases(`applicationId=${id}&queue=IDENTITY_MISMATCH&status=ALL`))[0].status).toBe('RESOLVED'); // the same signal: cleared too
    const rec = await c.prisma.providerApplication.findUnique({ where: { id } });
    expect((rec!.record as any).riskSignals).toEqual([]);
    expect(await c.prisma.auditLog.count({ where: { action: 'provider_ops.proposed' } })).toBe(1);
  });

  it('a rejected proposal goes back to work; only someone else may reject it', async () => {
    const id = await newApp(); await submit(id); await sync(id);
    const [k] = await cases(`applicationId=${id}`);
    await c.http().post(`${OPS}/cases/${k.id}/resolve`).set(docA).send({ action: 'REJECT_APPLICATION', params: { reasonCode: 'INCOMPLETE' } }).expect(200);
    expect((await c.http().post(`${OPS}/cases/${k.id}/reject-proposal`).set(docA).send({ reason: 'x' }).expect(403)).body.code).toBe('MAKER_CANNOT_CHECK');
    expect((await c.http().post(`${OPS}/cases/${k.id}/reject-proposal`).set(docB).send({ reason: 'ask once more first' }).expect(200)).body).toMatchObject({ status: 'IN_PROGRESS', proposal: null });
    expect((await app(id)).status).toBe('SUBMITTED');
  });

  it('SLA timers: escalation at 75 %, breach and reassignment to another skilled agent, super admin at 150 %; a provider who never answers brings the case back', async () => {
    const id = await newApp(); await submit(id); await sync(id);
    const [k] = await cases(`applicationId=${id}`);
    const h = 3_600_000; const now = Date.now();
    await c.prisma.providerOpsCase.update({ where: { id: k.id }, data: { createdAt: new Date(now - 60 * h), slaDueAt: new Date(now + 12 * h) } });
    expect((await c.http().post(`${OPS}/sweep`).set(docA).expect(200)).body).toMatchObject({ escalated: 1, breached: 0 });
    await c.prisma.providerOpsCase.update({ where: { id: k.id }, data: { createdAt: new Date(now - 80 * h), slaDueAt: new Date(now - 8 * h) } });
    expect((await c.http().post(`${OPS}/sweep`).set(docA).expect(200)).body).toMatchObject({ escalated: 1, breached: 1 });
    let d = (await c.http().get(`${OPS}/cases/${k.id}`).set(docA).expect(200)).body;
    expect(d).toMatchObject({ escalationLevel: 2, assignee: 'ops_doc_b', sla: { breached: true } });
    await c.prisma.providerOpsCase.update({ where: { id: k.id }, data: { createdAt: new Date(now - 120 * h), slaDueAt: new Date(now - 48 * h) } });
    await c.http().post(`${OPS}/sweep`).set(docA).expect(200);
    d = (await c.http().get(`${OPS}/cases/${k.id}`).set(docA).expect(200)).body;
    expect(d.escalationLevel).toBe(3);
    expect(d.events.filter((e: any) => e.kind === 'ESCALATED').map((e: any) => e.data.to)).toEqual(['ASSIGNEE', 'SUPERVISOR', 'SUPER_ADMIN']);
    expect((await c.http().get(`${OPS}/cases?breached=true`).set(docA).expect(200)).body).toHaveLength(1);
    // waiting for the provider: the clock stops, and after 7 days without an answer the case returns with the paused time added
    const id2 = await newApp(); await submit(id2); await sync(id2);
    const [w] = await cases(`applicationId=${id2}`);
    await c.http().post(`${OPS}/cases/${w.id}/resolve`).set(docA).send({ action: 'REQUEST_PROVIDER_ACTION' }).expect(200);
    const before = await c.prisma.providerOpsCase.findUnique({ where: { id: w.id } });
    await c.prisma.providerOpsCase.update({ where: { id: w.id }, data: { slaPausedAt: new Date(now - 8 * 24 * h) } });
    expect((await c.http().post(`${OPS}/sweep`).set(docA).expect(200)).body.returned).toBe(1);
    const back = await c.prisma.providerOpsCase.findUnique({ where: { id: w.id } });
    expect(back).toMatchObject({ status: 'IN_PROGRESS', slaPausedAt: null });
    expect(back!.slaDueAt.getTime()).toBeGreaterThan(before!.slaDueAt.getTime() + 7 * 24 * h);
  });

  it('signal cases: an outage is P1 on a 2 h SLA for the technical skill; detector queues cannot be raised; acknowledging closes a signal case', async () => {
    const id = await newApp();
    const o = (await c.http().post(`${OPS}/cases`).set(tech).send({ queue: 'PROVIDER_OUTAGE', applicationId: id, subjectKey: 'EDA', reasonCodes: ['REGISTRY_TIMEOUT'] }).expect(201)).body;
    expect(o).toMatchObject({ queue: 'PROVIDER_OUTAGE', priority: 'P1', skill: 'TECHNICAL', assignee: 'ops_tech', source: 'SIGNAL' });
    expect(Date.parse(o.sla.dueAt) - Date.parse(o.createdAt)).toBe(2 * 3_600_000);
    expect((await c.http().post(`${OPS}/cases`).set(tech).send({ queue: 'MISSING_DOCUMENTS', applicationId: id, reasonCodes: ['X'] }).expect(400)).body.code).toBe('QUEUE_NOT_RAISABLE');
    await c.http().post(`${OPS}/cases/${o.id}/notes`).set(tech).send({ text: 'Registry back at 10:40, re-checked by hand.' }).expect(200);
    expect((await c.http().post(`${OPS}/cases/${o.id}/resolve`).set(tech).send({ action: 'ACKNOWLEDGE' }).expect(200)).body.status).toBe('RESOLVED');
    const ev = (await c.http().get(`${OPS}/cases/${o.id}`).set(tech).expect(200)).body.events.map((e: any) => e.kind);
    expect(ev).toEqual(['CREATED', 'ASSIGNED', 'NOTE', 'ACTION_APPLIED', 'RESOLVED']);
  });

  it('an upheld appeal (checker) opens a new application with the old evidence; the rejected one stays as history', async () => {
    const id = await newApp(); await submit(id); await evidence(id, 'national_id');
    await c.http().post(`${APPS}/${id}/transitions`).set(docA).send({ to: 'REJECTED', reason: 'synthetic' }).expect(200);
    const ap = (await c.http().post(`${OPS}/cases`).set(riskA).send({ queue: 'APPEAL', applicationId: id, reasonCodes: ['PROVIDER_APPEAL'] }).expect(201)).body;
    await c.http().post(`${OPS}/cases/${ap.id}/resolve`).set(riskA).send({ action: 'UPHOLD_APPEAL' }).expect(200);
    const ok = (await c.http().post(`${OPS}/cases/${ap.id}/approve`).set(riskB).expect(200)).body;
    expect(ok.status).toBe('RESOLVED'); expect(ok.newApplicationId).toMatch(/^pap_/);
    expect((await app(id)).status).toBe('REJECTED');
    expect((await app(ok.newApplicationId)).tasks.find((t: any) => t.taskKey === 'national_id')).toMatchObject({ status: 'SUBMITTED', evidenceRefs: ['obj://synthetic/national_id'] });
  });

  it('a suspended provider: lifting the suspension needs the checker and returns the application to manual review', async () => {
    const id = await newApp();
    const row = await c.prisma.providerApplication.findUnique({ where: { id } });
    await c.prisma.providerApplication.update({ where: { id }, data: { status: 'SUSPENDED', record: { ...(row!.record as object), status: 'SUSPENDED' } } }); // test fixture: activation needs PRODUCTION evidence
    await sync(id);
    const [s] = await cases(`applicationId=${id}&queue=SUSPENDED_PROVIDER`);
    expect(s).toMatchObject({ priority: 'P1', reasonCodes: ['STATUS_SUSPENDED'] });
    await c.http().post(`${OPS}/cases/${s.id}/resolve`).set(riskA).send({ action: 'LIFT_SUSPENSION' }).expect(200);
    await c.http().post(`${OPS}/cases/${s.id}/approve`).set(sa).expect(200); // a super admin is always a qualified checker
    // SUSPENDED -> AWAITING_MANUAL_REVIEW by the action, then the resume continues: documents are missing, so it goes back to the provider
    const rec = (await c.prisma.providerApplication.findUnique({ where: { id } }))!.record as any;
    expect(rec.history.filter((h: any) => h.kind === 'APPLICATION' && h.from).map((h: any) => `${h.from}>${h.to}`)).toEqual(['SUSPENDED>AWAITING_MANUAL_REVIEW', 'AWAITING_MANUAL_REVIEW>AWAITING_PROVIDER_ACTION']);
    expect((await c.http().get(`${OPS}/cases/${s.id}`).set(docA).expect(200)).body).toMatchObject({ status: 'RESOLVED', resolution: { action: 'LIFT_SUSPENSION', by: 'ops_risk_a', approvedBy: 'sa_poc' } });
  });

  it('assignment: manual only to an active agent with the skill; claim takes the case; the summary counts per queue', async () => {
    const id = await newApp(); await submit(id); await sync(id);
    const [k] = await cases(`applicationId=${id}`);
    expect((await c.http().post(`${OPS}/cases/${k.id}/assign`).set(docA).send({ assignee: 'ops_tech' }).expect(400)).body.code).toBe('AGENT_LACKS_SKILL');
    expect((await c.http().post(`${OPS}/cases/${k.id}/assign`).set(docA).send({ assignee: 'ops_doc_b' }).expect(200)).body.assignee).toBe('ops_doc_b');
    expect((await c.http().post(`${OPS}/cases/${k.id}/claim`).set(docA).expect(200)).body).toMatchObject({ assignee: 'ops_doc_a', status: 'IN_PROGRESS' });
    const sum = (await c.http().get(`${OPS}/summary`).set(docA).expect(200)).body;
    expect(sum).toMatchObject({ enabled: true, totals: { open: 1, mine: 1 } });
    expect(sum.queues.find((q: any) => q.queue === 'MISSING_DOCUMENTS').open).toBe(1);
    expect((await c.http().put(`${OPS}/agents/x1`).set(docA).send({ skills: ['DOCUMENTS'] }).expect(403)).body.code).toBeDefined(); // super admin only
  });
});
