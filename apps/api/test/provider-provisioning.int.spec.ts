import { createCtx, TestCtx } from './harness';
import { MockProvisioningPort, PROVISIONING_PORT } from '../src/provider-provisioning/provider-provisioning-public';

/**
 * OB-21 provisioning orchestration and Mode D enterprise onboarding on a private database: versioned templates, idempotent steps, resume after a
 * retryable failure, compensation of every run after a fatal one (no orphaned tenant), recovery from a failed compensation, the ops centre case and its
 * retry, and the enterprise roster through the import pipeline with evidence reuse, the two-person rule and per-unit recovery. Every row is synthetic.
 */
const APPS = '/api/v1/provider-applications';
const PRV = '/api/v1/admin/provisioning';
const ENT = '/api/v1/admin/enterprise-onboarding';
const OPS = '/api/v1/admin/provider-ops';
type H = { Authorization: string };
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

describe('provisioning orchestration and enterprise onboarding (OB-21)', () => {
  let c: TestCtx; let ops: H; let opsB: H; let sa: H; let sa2: H; let port: MockProvisioningPort;
  const gate = (flagKey: string) => c.prisma.flagGateEvidence.create({ data: { flagKey, gateId: 'TEST-FIXTURE', approver: 'test fixture', approvedOn: new Date(), documentUrl: 'https://dev.invalid/fixture', recordedBy: 'TEST_FIXTURE' } }).then(() => c.flags.invalidate());
  let n = 0;
  const create = async (o: Record<string, unknown> = {}) => (await c.http().post(APPS).set(ops).set('Idempotency-Key', `prv-app-${++n}-${Date.now()}`).send({ orgRef: `org_prv_${n}`, market: 'EG', verticals: ['CLINIC', 'LAB'], organizationType: 'MULTI_VERTICAL', operatingMode: 'COMBINED', ...o }).expect(201)).body.applicationId as string;
  const move = async (id: string, ...to: string[]) => { for (const s of to) await c.http().post(`${APPS}/${id}/transitions`).set(ops).send({ to: s }).expect(200); };
  const toProvisioning = async (id: string) => { await c.http().post(`${APPS}/${id}/submit`).set(ops).expect(200); await move(id, 'AWAITING_MANUAL_REVIEW', 'AWAITING_AGREEMENT', 'PROVISIONING'); };
  const status = async (id: string) => (await c.http().get(`${APPS}/${id}`).set(ops).expect(200)).body.status as string;
  const record = async (id: string) => (await c.prisma.providerApplication.findUnique({ where: { id } }))!.record as any;
  const runs = async (id: string) => (await c.http().get(`${PRV}/runs?applicationId=${id}`).set(ops).expect(200)).body as any[];

  beforeAll(async () => { c = await createCtx(); port = c.app.get<MockProvisioningPort>(PROVISIONING_PORT); });
  afterAll(async () => { await c.close(); delete process.env.KIORLY_ENV; });
  beforeEach(async () => {
    await c.reset(); delete process.env.KIORLY_ENV;
    ops = await c.as('ops_prv_a', { roles: ['ops_admin'] }); opsB = await c.as('ops_prv_b', { roles: ['ops_admin'] });
    sa = await c.as('sa_prv_1', { roles: ['super_admin'] }); sa2 = await c.as('sa_prv_2', { roles: ['super_admin'] });
    for (const f of ['kiorly.provider_provisioning', 'kiorly.enterprise_onboarding', 'kiorly.provider_ops_center']) await gate(f);
  });

  it('flags OFF: start and enterprise changes answer 403; templates and runs stay readable', async () => {
    await c.prisma.flagGateEvidence.deleteMany({}); c.flags.invalidate();
    const id = await create();
    expect((await c.http().post(`${PRV}/applications/${id}/start`).set(ops).send({}).expect(403)).body.key).toBe('kiorly.provider_provisioning');
    expect((await c.http().post(ENT).set(ops).send({ parentApplicationId: id }).expect(403)).body.key).toBe('kiorly.enterprise_onboarding');
    const t = (await c.http().get(`${PRV}/templates`).set(ops).expect(200)).body;
    expect(t.find((x: any) => x.vertical === 'LAB')).toMatchObject({ version: 1, hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
  });

  it('success: one run per vertical from its pinned template, idempotent under parallel starts; the engine records the workspace and moves to readiness', async () => {
    const id = await create(); await toProvisioning(id);
    const r = await Promise.all(Array.from({ length: 4 }, () => c.http().post(`${PRV}/applications/${id}/start`).set(ops).send({})));
    expect(r.filter((x) => x.status === 200).length).toBeGreaterThanOrEqual(1);
    const list = await runs(id);
    expect(list.map((x) => x.vertical).sort()).toEqual(['CLINIC', 'LAB']);
    expect(list.every((x) => x.status === 'SUCCEEDED' && x.template.version === 1)).toBe(true);
    expect(list.find((x) => x.vertical === 'LAB').steps.map((s: any) => s.key)).toContain('TEST_CATALOGUE');
    expect(list.flatMap((x) => x.steps).every((s: any) => s.status === 'DONE' && s.attempts === 1 && s.externalRef)).toBe(true);
    expect(await status(id)).toBe('AWAITING_READINESS');
    expect((await record(id)).facts.workspaceProvisioned).toBe(true);
    expect(port.liveFor(id).length).toBe(list.flatMap((x) => x.steps).length);
    expect((await c.http().post(`${PRV}/applications/${id}/start`).set(ops).send({}).expect(409)).body.code).toBe('APPLICATION_NOT_IN_PROVISIONING');
    const m = (await c.http().get(`${PRV}/metrics`).set(ops).expect(200)).body;
    expect(m).toMatchObject({ runsByStatus: { SUCCEEDED: 2 }, port: 'mock' });
  });

  it('a marketplace-only provider gets no product tenant: the template skips the SaaS steps', async () => {
    const id = await create({ verticals: ['PHARMACY'], organizationType: 'SINGLE_BRANCH', operatingMode: 'KIORLY_MARKETPLACE' }); await toProvisioning(id);
    await c.http().post(`${PRV}/applications/${id}/start`).set(ops).send({}).expect(200);
    const [run] = await runs(id);
    expect(run.steps.filter((s: any) => s.status === 'DONE').map((s: any) => s.key)).toEqual(['PASSPORT_ORGANISATION', 'STAFF_INVITES', 'PAY_MERCHANT', 'MARKETPLACE_LISTING', 'WORKSPACE_LINK']);
    expect(run.steps.filter((s: any) => s.status === 'SKIPPED').map((s: any) => s.key)).toContain('PRODUCT_TENANT');
  });

  it('a retryable failure stops where it is; the retry resumes at that step (earlier steps are not repeated)', async () => {
    const id = await create(); await toProvisioning(id);
    const r = (await c.http().post(`${PRV}/applications/${id}/start`).set(ops).send({ simulate: { step: 'TEST_CATALOGUE', mode: 'RETRYABLE', times: 1, vertical: 'LAB' } }).expect(200)).body;
    expect(r.status).toBe('FAILED_RETRYABLE');
    expect(await status(id)).toBe('PROVISIONING');
    const lab = (await runs(id)).find((x) => x.vertical === 'LAB');
    expect(lab).toMatchObject({ status: 'FAILED_RETRYABLE', errorCode: 'TEST_CATALOGUE:PRODUCT_UNAVAILABLE' });
    expect((await c.http().post(`${PRV}/applications/${id}/retry`).set(ops).expect(200)).body.status).toBe('SUCCEEDED');
    const after = (await runs(id)).find((x) => x.vertical === 'LAB');
    expect(after.steps.find((s: any) => s.key === 'TEST_CATALOGUE').attempts).toBe(2);
    expect(after.steps.find((s: any) => s.key === 'PRODUCT_TENANT').attempts).toBe(1);
    expect(await status(id)).toBe('AWAITING_READINESS');
  });

  it('a fatal failure compensates every run of the application (no orphan), waits in manual review with a P1 case; the ops retry starts attempt 2 and succeeds', async () => {
    const id = await create(); await toProvisioning(id);
    const r = (await c.http().post(`${PRV}/applications/${id}/start`).set(ops).send({ simulate: { step: 'SETUP_PLAN', mode: 'FATAL', times: 1, vertical: 'LAB' } }).expect(200)).body;
    expect(r.status).toBe('COMPENSATED');
    expect(port.liveFor(id)).toEqual([]); // the CLINIC run had succeeded: it was undone too
    const list = await runs(id);
    expect(list.every((x) => x.status === 'COMPENSATED')).toBe(true);
    expect(list.flatMap((x) => x.steps).some((s: any) => s.status === 'DONE')).toBe(false);
    const rec = await record(id);
    expect(rec.status).toBe('AWAITING_MANUAL_REVIEW'); expect(rec.pendingCompensations).toEqual([]);
    expect(rec.history.filter((h: any) => h.kind === 'COMPENSATION').length).toBeGreaterThan(1);
    const [k] = (await c.http().get(`${OPS}/cases?applicationId=${id}`).set(ops).expect(200)).body;
    expect(k).toMatchObject({ queue: 'PROVISIONING_FAILURE', priority: 'P1', source: 'PROVISIONING', skill: 'TECHNICAL' });
    expect(k.reasonCodes[0]).toMatch(/^PROVISIONING_FAILED:SETUP_PLAN:PRODUCT_REFUSED/);
    const res = (await c.http().post(`${OPS}/cases/${k.id}/resolve`).set(opsB).send({ action: 'RETRY_PROVISIONING' }).expect(200)).body;
    expect(res).toMatchObject({ status: 'RESOLVED', provisioning: { status: 'SUCCEEDED' } });
    expect(await status(id)).toBe('AWAITING_READINESS');
    expect((await runs(id)).filter((x) => x.attempt === 2 && x.status === 'SUCCEEDED')).toHaveLength(2);
  });

  it('a compensation that fails stays pending in the engine (no restart possible) and is finished by the retry before a new attempt', async () => {
    const id = await create(); await toProvisioning(id);
    port.arm(id, 'CLINIC', { step: 'PASSPORT_ORGANISATION', mode: 'COMPENSATION', times: 1 });
    const r = (await c.http().post(`${PRV}/applications/${id}/start`).set(ops).send({ simulate: { step: 'SETUP_PLAN', mode: 'FATAL', times: 1, vertical: 'LAB' } }).expect(200)).body;
    expect(r.status).toBe('COMPENSATION_INCOMPLETE');
    expect((await record(id)).pendingCompensations).toEqual(['CLINIC:PASSPORT_ORGANISATION']);
    expect(port.liveFor(id).map((x) => x.step)).toEqual(['PASSPORT_ORGANISATION']);
    const [k] = (await c.http().get(`${OPS}/cases?applicationId=${id}`).set(ops).expect(200)).body;
    expect(k.reasonCodes).toContain('COMPENSATION_INCOMPLETE');
    expect((await c.http().post(`${PRV}/applications/${id}/retry`).set(ops).expect(200)).body.status).toBe('SUCCEEDED');
    expect((await record(id)).pendingCompensations).toEqual([]);
    const done = (await runs(id)).filter((x) => x.status === 'SUCCEEDED').flatMap((x) => x.steps).filter((st: any) => st.status === 'DONE');
    expect(port.liveFor(id)).toHaveLength(done.length); // exactly what attempt 2 built, nothing left from attempt 1
    expect(await status(id)).toBe('AWAITING_READINESS');
  });

  it('PRODUCTION refuses a simulated fault', async () => {
    const id = await create(); await toProvisioning(id);
    process.env.KIORLY_ENV = 'pilot';
    expect((await c.http().post(`${PRV}/applications/${id}/start`).set(ops).send({ simulate: { step: 'SETUP_PLAN', mode: 'FATAL', times: 1 } }).expect(403)).body.code).toBe('SIMULATION_NOT_ALLOWED');
  });

  describe('Mode D enterprise onboarding', () => {
    const ENTITY = ['commercial_registration', 'tax_registration_card', 'bank_proof'];
    const parent = async () => {
      const id = await create({ verticals: ['CLINIC'], organizationType: 'MULTI_BRANCH', operatingMode: 'COMBINED' });
      for (const k of ENTITY) await c.http().post(`${APPS}/${id}/tasks/${k}/evidence`).set(ops).send({ evidenceRef: `obj://synthetic/parent/${k}` }).expect(200);
      for (const k of ENTITY) await c.http().post(`${APPS}/${id}/tasks/${k}/decision`).set(ops).send({ decision: 'VERIFIED', expiresOn: '2029-01-31' }).expect(200);
      await c.http().post(`${APPS}/${id}/tasks/commercial_registry_entry/evidence`).set(ops).send({ evidenceRef: 'obj://synthetic/parent/cr-entry' }).expect(200);
      await c.http().post(`${APPS}/${id}/tasks/commercial_registry_entry/decision`).set(ops).send({ decision: 'VERIFIED' }).expect(200);
      return id;
    };
    const ROSTER = ['unit_ref,kind,verticals,own_bank_account,no_reuse', 'b1,BRANCH,CLINIC,,', 'b2,BRANCH,CLINIC,yes,', 'p1,PROFESSIONAL,CLINIC,,', 'o1,ORGANISATION,PHARMACY,,', 'bad,WRONG,CLINIC,,', 'b1,BRANCH,CLINIC,,'].join('\n');

    it('roster through the import quarantine, dry-run with evidence reuse, two-person approval on the report hash, partial failure and recovery, bulk provisioning', async () => {
      const pid = await parent();
      const e = (await c.http().post(ENT).set(ops).send({ parentApplicationId: pid, label: 'Synthetic group' }).expect(201)).body;
      expect((await c.http().post(`${ENT}/${e.id}/roster`).set(ops).send({ name: 'roster.csv', contentBase64: Buffer.from([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0]).toString('base64') }).expect(400)).body.code).toBe('ROSTER_TYPE_NOT_ALLOWED');
      const up = (await c.http().post(`${ENT}/${e.id}/roster`).set(ops).send({ name: 'roster.csv', contentBase64: b64(ROSTER) }).expect(200)).body;
      expect(up.units).toBe(4);
      expect(up.errors.map((x: any) => x.code).sort()).toEqual(['DUPLICATE_UNIT_REF', 'INVALID_KIND']);
      const rep = (await c.http().get(`${ENT}/${e.id}/report`).set(ops).expect(200)).body;
      const reuse = Object.fromEntries(rep.units.map((u: any) => [u.unitRef, u.reuse.sort()]));
      expect(reuse).toEqual({ b1: ['bank_proof', 'commercial_registration', 'commercial_registry_entry', 'tax_registration_card'], b2: ['commercial_registration', 'commercial_registry_entry', 'tax_registration_card'], o1: [], p1: [] });
      expect(rep.units.find((u: any) => u.unitRef === 'b1').notReused.find((x: any) => x.taskKey === 'facility_licence').basis).toBe('PREMISES_SPECIFIC');
      expect(rep.policy).toEqual({ version: 'reuse-1', review: 'NEEDS_COUNSEL_REVIEW' });
      // two-person rule
      await c.http().post(`${ENT}/${e.id}/request`).set(ops).expect(200);
      expect((await c.http().post(`${ENT}/${e.id}/approve`).set(ops).send({ reportHash: rep.reportHash }).expect(403)).body).toBeDefined(); // ops_admin cannot approve at all
      expect((await c.http().post(`${ENT}/${e.id}/approve`).set(sa).send({ reportHash: 'f'.repeat(64) }).expect(409)).body.code).toBe('REPORT_CHANGED');
      expect((await c.http().post(`${ENT}/${e.id}/approve`).set(sa).send({ reportHash: rep.reportHash }).expect(200)).body).toMatchObject({ status: 'APPROVED', approvedBy: 'sa_prv_1' });
      // a unit whose organisation already has an open application fails; the others go through
      await c.http().post(APPS).set(ops).set('Idempotency-Key', 'prv-blocker-0001').send({ orgRef: `${(await record(pid)).orgRef}:b2`, market: 'EG', verticals: ['CLINIC'], organizationType: 'SINGLE_BRANCH', operatingMode: 'COMBINED' }).expect(201);
      const first = (await c.http().post(`${ENT}/${e.id}/execute`).set(sa2).expect(200)).body;
      expect(first).toMatchObject({ status: 'PARTIAL', run: { ok: 3, failed: 1 } });
      expect(first.units.find((u: any) => u.unitRef === 'b2')).toMatchObject({ status: 'FAILED', errorCode: 'APPLICATION_ALREADY_OPEN' });
      const b1 = first.units.find((u: any) => u.unitRef === 'b1');
      expect(b1.inherited.map((x: any) => x.taskKey).sort()).toEqual(['bank_proof', 'commercial_registration', 'commercial_registry_entry', 'tax_registration_card']);
      const child = (await c.http().get(`${APPS}/${b1.applicationId}`).set(ops).expect(200)).body;
      expect(child.status).toBe('SUBMITTED');
      expect(child.tasks.find((t: any) => t.taskKey === 'commercial_registration')).toMatchObject({ status: 'VERIFIED', verificationSource: 'HUMAN', expiresOn: '2029-01-31' });
      expect(child.tasks.find((t: any) => t.taskKey === 'commercial_registration').evidenceRefs[0]).toMatch(new RegExp(`^inherited:${pid}:commercial_registration:`));
      expect(child.tasks.find((t: any) => t.taskKey === 'facility_licence').status).toBe('REQUIRED');
      expect((await c.http().get(`${APPS}/${first.units.find((u: any) => u.unitRef === 'p1').applicationId}`).set(ops).expect(200)).body.organizationType).toBe('INDEPENDENT_PROFESSIONAL');
      // recovery: the blocker is withdrawn, running again retries only b2; b1 keeps its application
      const blocker = (await c.prisma.providerApplication.findFirst({ where: { orgRef: { endsWith: ':b2' } } }))!;
      await move(blocker.id, 'WITHDRAWN');
      const second = (await c.http().post(`${ENT}/${e.id}/execute`).set(sa2).expect(200)).body;
      expect(second).toMatchObject({ status: 'COMPLETED', run: { ok: 1, failed: 0 } });
      expect(second.units.find((u: any) => u.unitRef === 'b1')).toMatchObject({ applicationId: b1.applicationId, attempts: 1 });
      expect(second.units.find((u: any) => u.unitRef === 'b2')).toMatchObject({ status: 'SUBMITTED', attempts: 2 });
      expect(await c.prisma.providerApplication.count({ where: { orgRef: { startsWith: `${(await record(pid)).orgRef}:` } } })).toBe(5); // 4 units + the withdrawn blocker
      // bulk provisioning: only units in PROVISIONING are provisioned, the others are reported as skipped
      await move(b1.applicationId, 'AWAITING_MANUAL_REVIEW', 'AWAITING_AGREEMENT', 'PROVISIONING');
      const prov = (await c.http().post(`${ENT}/${e.id}/provision`).set(sa).expect(200)).body.results;
      expect(prov.find((x: any) => x.unitRef === 'b1').status).toBe('SUCCEEDED');
      expect(prov.filter((x: any) => x.status.startsWith('SKIPPED'))).toHaveLength(3);
      expect((await runs(b1.applicationId))[0].enterpriseId).toBe(e.id);
    });

    it('the creator and the requester can never approve; a franchise parent shares no evidence; a non-enterprise parent is refused', async () => {
      const pid = await parent();
      const e = (await c.http().post(ENT).set(sa).send({ parentApplicationId: pid }).expect(201)).body;
      await c.http().post(`${ENT}/${e.id}/roster`).set(sa).send({ name: 'r.csv', contentBase64: b64('unit_ref,kind,verticals\nb1,BRANCH,CLINIC\n') }).expect(200);
      const rep = (await c.http().get(`${ENT}/${e.id}/report`).set(ops).expect(200)).body;
      await c.http().post(`${ENT}/${e.id}/request`).set(sa2).expect(200);
      expect((await c.http().post(`${ENT}/${e.id}/approve`).set(sa).send({ reportHash: rep.reportHash }).expect(403)).body.code).toBe('MAKER_CANNOT_CHECK');
      expect((await c.http().post(`${ENT}/${e.id}/approve`).set(sa2).send({ reportHash: rep.reportHash }).expect(403)).body.code).toBe('MAKER_CANNOT_CHECK');
      const fr = await create({ verticals: ['CLINIC'], organizationType: 'FRANCHISE', operatingMode: 'COMBINED' });
      const fe = (await c.http().post(ENT).set(ops).send({ parentApplicationId: fr }).expect(201)).body;
      await c.http().post(`${ENT}/${fe.id}/roster`).set(ops).send({ name: 'r.csv', contentBase64: b64('unit_ref,kind,verticals\nf1,BRANCH,CLINIC\n') }).expect(200);
      expect((await c.http().get(`${ENT}/${fe.id}/report`).set(ops).expect(200)).body.totals.reusedTasks).toBe(0);
      const single = await create({ verticals: ['CLINIC'], organizationType: 'SINGLE_BRANCH' });
      expect((await c.http().post(ENT).set(ops).send({ parentApplicationId: single }).expect(400)).body.code).toBe('PARENT_NOT_ENTERPRISE');
    });
  });
});
