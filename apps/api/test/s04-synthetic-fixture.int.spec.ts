import { createCtx, TestCtx } from './harness';
import { ProviderApplicationsService } from '../src/provider-applications/provider-applications-public';
import {
  S04_FIXTURE_ORG_REF, ensureS04SyntheticFixture, resetS04SyntheticFixture, s04SyntheticFixtureStatus,
} from '../src/provider-applications/s04-synthetic-fixture';

/**
 * Q-447 (V22.5-D9 S04): the synthetic S04 provider fixture drives the provider application up to, and never through, the privileged
 * person decision. Every row it writes is `SYN-` prefixed; reset closes the fixture through the engine (append-only) and never touches
 * another organisation. Private database, synthetic rows only.
 */
const BASE = '/api/v1/provider-applications';

describe('S04 synthetic provider fixture (Q-447)', () => {
  let c: TestCtx; let ops: { Authorization: string };
  const svc = () => c.get(ProviderApplicationsService);
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); delete process.env.KIORLY_ENV; });
  beforeEach(async () => { await c.reset(); ops = await c.as('ops_s04', { roles: ['ops_admin'] }); delete process.env.KIORLY_ENV; });

  it('ensure stops before the person decision: SYN application in FIXTURE mode, SUBMITTED, every task carries synthetic evidence and waits for a person, no task VERIFIED, every gate closed', async () => {
    const r = await ensureS04SyntheticFixture(svc(), c.prisma);
    expect(r).toMatchObject({ created: true, generation: 1 });
    const app = (await c.http().get(`${BASE}/${r.applicationId}`).set(ops).expect(200)).body;
    expect(app).toMatchObject({ orgRef: S04_FIXTURE_ORG_REF, status: 'SUBMITTED', verificationMode: 'FIXTURE' });
    expect(app.orgRef.startsWith('SYN-')).toBe(true);
    expect(app.tasks.length).toBeGreaterThan(0);
    for (const t of app.tasks) {
      expect(t.status).toBe('SUBMITTED');
      expect(t.evidenceRefs).toEqual([`obj://synthetic/SYN-S04/${t.taskKey}`]);
    }
    expect(r.awaitingPersonDecision.sort()).toEqual(app.tasks.map((t: any) => t.taskKey).sort());
    const gates = (await c.http().get(`${BASE}/${r.applicationId}/activation-gates`).set(ops).expect(200)).body;
    for (const g of gates.gates) { expect(g.open).toBe(false); expect(g.blockedBy).toContain('NOT_PRODUCTION_VERIFIED'); }
    const audits = await c.prisma.auditLog.findMany({ where: { resourceId: r.applicationId } });
    expect(audits.length).toBeGreaterThan(0);
    expect(audits.every((a) => a.actor.startsWith('SYN-'))).toBe(true);
    expect(JSON.stringify(audits)).not.toMatch(/taskTo":"VERIFIED"/);
  });

  it('ensure is idempotent: a second run answers the same application, writes nothing and emits nothing', async () => {
    const a = await ensureS04SyntheticFixture(svc(), c.prisma);
    const rowBefore = await c.prisma.providerApplication.findUniqueOrThrow({ where: { id: a.applicationId } });
    const events = await c.prisma.outboxEvent.count();
    const b = await ensureS04SyntheticFixture(svc(), c.prisma);
    expect(b).toMatchObject({ applicationId: a.applicationId, created: false, generation: 1 });
    const rowAfter = await c.prisma.providerApplication.findUniqueOrThrow({ where: { id: a.applicationId } });
    expect(rowAfter.revision).toBe(rowBefore.revision);
    expect(await c.prisma.outboxEvent.count()).toBe(events);
    expect(await c.prisma.providerApplication.count()).toBe(1);
  });

  it('the privileged step stays human and operator-only: a non-operator is refused on the decision route and the fixture never records a decision', async () => {
    const r = await ensureS04SyntheticFixture(svc(), c.prisma);
    const patient = await c.as('amira');
    const taskKey = r.awaitingPersonDecision[0]!;
    await c.http().post(`${BASE}/${r.applicationId}/tasks/${taskKey}/decision`).set(patient).send({ decision: 'VERIFIED' }).expect(403);
    const app = (await c.http().get(`${BASE}/${r.applicationId}`).set(ops).expect(200)).body;
    expect(app.tasks.every((t: any) => t.status !== 'VERIFIED' && t.verificationSource !== 'HUMAN')).toBe(true);
    const status = await s04SyntheticFixtureStatus(c.prisma);
    expect(status).toMatchObject({ openApplications: 1, verifiedTasks: 0, readyForPersonDecision: true });
  });

  it('reset withdraws the fixture through the engine (no row deleted), and the next ensure starts generation 2', async () => {
    const a = await ensureS04SyntheticFixture(svc(), c.prisma);
    const audits = await c.prisma.auditLog.count(); const events = await c.prisma.outboxEvent.count();
    const out = await resetS04SyntheticFixture(svc(), c.prisma);
    expect(out).toEqual([{ applicationId: a.applicationId, from: 'SUBMITTED', to: 'WITHDRAWN', reset: true }]);
    expect((await c.prisma.providerApplication.findUniqueOrThrow({ where: { id: a.applicationId } })).status).toBe('WITHDRAWN');
    expect(await c.prisma.providerApplication.count()).toBe(1);
    expect(await c.prisma.auditLog.count()).toBeGreaterThan(audits);
    expect(await c.prisma.outboxEvent.count()).toBeGreaterThan(events);
    expect(await resetS04SyntheticFixture(svc(), c.prisma)).toEqual([]); // idempotent: nothing open is left
    const b = await ensureS04SyntheticFixture(svc(), c.prisma);
    expect(b).toMatchObject({ created: true, generation: 2 });
    expect(b.applicationId).not.toBe(a.applicationId);
    expect(await c.prisma.providerApplication.count({ where: { orgRef: S04_FIXTURE_ORG_REF } })).toBe(2);
  });

  it('reset closes a fixture that reached manual review (withdrawal is not a legal transition there) by a public-safe rejection', async () => {
    const a = await ensureS04SyntheticFixture(svc(), c.prisma);
    await c.http().post(`${BASE}/${a.applicationId}/transitions`).set(ops).send({ to: 'AWAITING_MANUAL_REVIEW' }).expect(200);
    const out = await resetS04SyntheticFixture(svc(), c.prisma);
    expect(out).toEqual([{ applicationId: a.applicationId, from: 'AWAITING_MANUAL_REVIEW', to: 'REJECTED', reset: true }]);
    expect((await c.prisma.providerApplication.findUniqueOrThrow({ where: { id: a.applicationId } })).status).toBe('REJECTED');
  });

  it('never touches a non-synthetic application: ensure and reset leave another organisation byte-for-byte unchanged', async () => {
    const other = (await c.http().post(BASE).set(ops).set('Idempotency-Key', 'idem-other-01')
      .send({ orgRef: 'org_other_1', market: 'EG', verticals: ['CLINIC'], organizationType: 'SINGLE_BRANCH', operatingMode: 'KIORLY_MARKETPLACE' }).expect(201)).body.applicationId as string;
    const before = await c.prisma.providerApplication.findUniqueOrThrow({ where: { id: other } });
    await ensureS04SyntheticFixture(svc(), c.prisma);
    await resetS04SyntheticFixture(svc(), c.prisma);
    const after = await c.prisma.providerApplication.findUniqueOrThrow({ where: { id: other } });
    expect(after).toEqual(before);
  });

  it('refuses a production-like deployment (pilot, prod) before writing anything', async () => {
    for (const env of ['pilot', 'prod']) {
      process.env.KIORLY_ENV = env;
      await expect(ensureS04SyntheticFixture(svc(), c.prisma)).rejects.toThrow(/S04_FIXTURE_REFUSED/);
      await expect(resetS04SyntheticFixture(svc(), c.prisma)).rejects.toThrow(/S04_FIXTURE_REFUSED/);
    }
    delete process.env.KIORLY_ENV;
    expect(await c.prisma.providerApplication.count()).toBe(0);
  });
});
