import { createCtx, TestCtx } from './harness';

/**
 * OB-19 onboarding funnel KPIs (mandate section 34) on a private database: real OB-09 applications created through the API plus synthetic engine records with
 * a known history; segments with small-cell suppression; aggregates only (no organisation reference); flag; ops only; token-scoped Prometheus scrape for alarms.
 */
const H = 3600_000;
const START = Date.now() - 40 * 24 * H;
let n = 0;
function record(path: string[], o: { country?: string; verticals?: string[]; mode?: string; verificationMode?: string; stepH?: number } = {}) {
  const id = `pap_kpi_${++n}`; const at = (h: number) => new Date(START + h * H).toISOString();
  const history = [{ at: at(0), by: 'ops', kind: 'APPLICATION', to: 'DRAFT', idempotencyKey: `c:${id}` }];
  let prev = 'DRAFT'; path.forEach((s, i) => { history.push({ at: at((i + 1) * (o.stepH ?? 6)), by: 'ops', kind: 'APPLICATION', from: prev, to: s, idempotencyKey: `${id}:${i}` } as never); prev = s; });
  return { applicationId: id, orgRef: `org_kpi_${n}`, countryCode: o.country ?? 'EG', verticals: o.verticals ?? ['CLINIC'], organizationType: 'SINGLE_BRANCH', operatingMode: o.mode ?? 'KIOREX_MARKETPLACE', workflowVersion: 1, policyVersion: 'eg-2026.12',
    verificationMode: o.verificationMode ?? 'PRODUCTION', status: prev, tasks: { licence: { key: 'licence', kind: 'DOCUMENT', mandatory: true, dependsOn: [], status: prev === 'ACTIVATED' ? 'VERIFIED' : 'REQUIRED', evidenceRefs: [], capabilities: [], ...(prev === 'ACTIVATED' ? { verifiedBy: { kind: 'PERSON', ref: 'ops', at: at(12) } } : {}) } },
    facts: { agreementsSigned: false, subscriptionReady: false, payReady: false, workspaceProvisioned: false, marketplaceEligible: false }, riskSignals: [], restrictedCapabilities: [], pendingCompensations: [],
    createdAt: at(0), lastActivityAt: history[history.length - 1]!.at, expiresAt: at(60 * 24), revision: path.length, appliedKeys: [], history };
}
const STP = ['SUBMITTED', 'AWAITING_VERIFICATION', 'VERIFICATION_IN_PROGRESS', 'AWAITING_AGREEMENT', 'PROVISIONING', 'AWAITING_READINESS', 'READY_FOR_ACTIVATION', 'ACTIVATED'];

describe('OB-19 onboarding funnel KPIs', () => {
  let c: TestCtx; let ops: { Authorization: string };
  const seed = async (r: ReturnType<typeof record>, partnerConnectionId: string | null = null) => c.prisma.providerApplication.create({ data: { id: r.applicationId, orgRef: r.orgRef, countryCode: r.countryCode, verticalsKey: [...r.verticals].sort().join(','), status: r.status, verificationMode: r.verificationMode, revision: r.revision, record: r as object, partnerConnectionId, createdBy: 'ops_seed' } });
  const report = (q = '') => c.http().get(`/api/v1/admin/onboarding-kpis${q}`).set(ops);
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); delete process.env.ONBOARDING_KPI_MIN_CELL; delete process.env.ONBOARDING_METRICS_TOKEN; });
  beforeEach(async () => { await c.reset(); ops = await c.as('ops_kpi', { roles: ['ops_admin'] }); process.env.ONBOARDING_KPI_MIN_CELL = '1'; delete process.env.ONBOARDING_METRICS_TOKEN; });

  it('reads real OB-09 applications created through the API (FIXTURE mode in tests): started, completed, the drop-off step', async () => {
    for (const [i, org] of ['org_real_1', 'org_real_2'].entries()) await c.http().post('/api/v1/provider-applications').set(ops).set('Idempotency-Key', `kpi-real-${i}0000`).send({ orgRef: org, market: 'EG', verticals: ['PHARMACY'], organizationType: 'SINGLE_BRANCH', operatingMode: 'KIORLY_MARKETPLACE' }).expect(201);
    const id = (await c.prisma.providerApplication.findFirstOrThrow({ where: { orgRef: 'org_real_1' } })).id;
    await c.http().post(`/api/v1/provider-applications/${id}/submit`).set(ops).expect(200);
    const r = (await report().expect(200)).body;
    expect(r.totals).toMatchObject({ started: 2, completed: 1, activated: 0 });
    expect(r.segments.verificationMode).toEqual([expect.objectContaining({ key: 'FIXTURE', n: 2 })]);
    expect(r.segments.channel).toEqual([expect.objectContaining({ key: 'OPS_ASSISTED', n: 2 })]);
  });

  it('funnel on known histories: rates, times, straight-through, manual review, provisioning, marketplace conversion, time to first value; segments and filters', async () => {
    await c.prisma.partnerConnection.create({ data: { id: 'pc_kpi_live', kind: 'CLINIC', orgRef: 'org_kpi_conn', name: 'Synthetic Clinic', statusTokenHash: 'x'.repeat(64), status: 'LIVE', liveAt: new Date() } });
    const stp = record(STP); await seed(stp, 'pc_kpi_live');
    await seed(record(['SUBMITTED', 'AWAITING_MANUAL_REVIEW', 'AWAITING_AGREEMENT', 'PROVISIONING', 'AWAITING_READINESS', 'READY_FOR_ACTIVATION', 'ACTIVATED'], { country: 'EG', verticals: ['LAB'] }));
    await seed(record(['SUBMITTED', 'AWAITING_AGREEMENT', 'PROVISIONING', 'AWAITING_MANUAL_REVIEW'], { verticals: ['DENTAL'] }));
    await seed(record([], {})); // a draft silent for 40 days: abandoned at DRAFT
    await seed(record(['AWAITING_SUBMISSION', 'WITHDRAWN'], { country: 'ZQ', verificationMode: 'FIXTURE' }));
    // the first booking at the straight-through organisation, 2 days after activation
    await c.prisma.bookingIntent.create({ data: { id: 'kx_bk_kpi_1', sub: 'sub_x', providerId: 'p', clinicId: 'cl', clinicianId: 'dr', tenantId: stp.orgRef, typeId: 't', startsAt: new Date(), endsAt: new Date(), status: 'CONFIRMED', createdAt: new Date(START + (8 * 6 + 48) * H) } });
    const r = (await report().expect(200)).body;
    expect(r.totals).toMatchObject({ started: 5, completed: 3, abandoned: 2, activated: 2, completionRatePct: 60, abandonmentRatePct: 40, straightThroughRatePct: 50, manualInterventionRatePct: 66.7 });
    expect(r.totals.provisioning).toMatchObject({ entered: 3, succeeded: 2 });
    expect(r.totals.marketplaceConversion).toEqual({ eligible: 2, converted: 1, ratePct: 50 });
    expect(r.totals.timeToRegister).toMatchObject({ n: 3, medianHours: 6 });
    expect(r.totals.timeToFirstValue).toMatchObject({ n: 1, medianHours: 48 });
    expect(r.totals.manualReviewMinutes.total).toBeGreaterThan(0);
    expect(r.dropOff.map((d: { step: string }) => d.step).sort()).toEqual(['AWAITING_SUBMISSION', 'DRAFT']);
    expect(r.notAvailable.staffActivation).toMatch(/Clinic ON-06/);
    expect(r.segments.vertical.map((s: { key: string }) => s.key)).toEqual(['CLINIC', 'DENTAL', 'LAB']);
    expect((await report('?country=ZQ').expect(200)).body.totals.started).toBe(1);
    expect((await report('?verificationMode=PRODUCTION').expect(200)).body.totals.started).toBe(4);
    // aggregates only: no organisation, application or connection reference anywhere
    expect(JSON.stringify(r)).not.toMatch(/org_kpi|pap_kpi|pc_kpi|Synthetic Clinic/);
    // small cells: with the default minimum of 5 every segment here is suppressed and durations measured on fewer than 5 are hidden
    process.env.ONBOARDING_KPI_MIN_CELL = '5';
    const s = (await report().expect(200)).body;
    expect(s.segments.country.every((x: { suppressed: boolean; kpis: unknown }) => x.suppressed && x.kpis === null)).toBe(true);
    expect(s.totals.timeToActivate).toMatchObject({ n: 2, medianHours: null, suppressed: true });
    expect(s.dropOff.every((d: { count: number | null }) => d.count === null)).toBe(true);
  });

  it('window and validation; ops only; flag OFF is 403 while the alarm scrape keeps working', async () => {
    await seed(record(STP));
    expect((await report(`?from=${new Date(Date.now() - H).toISOString()}`).expect(200)).body.totals.started).toBe(0);
    expect((await report('?from=2027-02-01&to=2027-01-01').expect(400)).body.code).toBe('INVALID_WINDOW');
    await c.http().get('/api/v1/admin/onboarding-kpis').set(await c.as('sub_patient')).expect(403);
    await c.http().get('/api/v1/admin/onboarding-kpis').expect(401);
    expect((await c.http().get('/api/v1/admin/onboarding-kpis/live').set(ops).expect(200)).body).toMatchObject({ manualReviewQueue: 0, activations24h: 0 });
    await c.http().put('/api/v1/admin/flags/kiorly.onboarding_kpis/values').set(await c.as('adm', { roles: ['super_admin', 'ops_admin'] })).send({ scope: 'GLOBAL', value: 'OFF', reason: 'test', ticket: 'T-1', emergency: true }).expect(200);
    expect((await report().expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED', key: 'kiorly.onboarding_kpis' });
    process.env.ONBOARDING_METRICS_TOKEN = 'm'.repeat(40);
    await c.http().get('/api/v1/onboarding/metrics.prom').set('authorization', `Bearer ${'m'.repeat(40)}`).expect(200);
  });

  it('Prometheus scrape: 404 without a token configured, 401 on a wrong token, gauges with a right one (aggregates only)', async () => {
    await seed(record(['SUBMITTED', 'AWAITING_MANUAL_REVIEW']));
    await seed(record([]));
    await c.http().get('/api/v1/onboarding/metrics.prom').set('authorization', 'Bearer whatever').expect(404);
    process.env.ONBOARDING_METRICS_TOKEN = 't'.repeat(40);
    await c.http().get('/api/v1/onboarding/metrics.prom').set('authorization', 'Bearer wrong').expect(401);
    await c.http().get('/api/v1/onboarding/metrics.prom').expect(401);
    const ok = await c.http().get('/api/v1/onboarding/metrics.prom').set('authorization', `Bearer ${'t'.repeat(40)}`).expect(200);
    expect(ok.headers['content-type']).toMatch(/text\/plain/);
    expect(ok.text).toContain('kiorly_onboarding_manual_review_queue 1');
    expect(ok.text).toContain('kiorly_onboarding_stalled_applications 1');
    expect(ok.text).toMatch(/kiorly_onboarding_manual_review_oldest_age_seconds \d+/);
    expect(ok.text).not.toMatch(/org_kpi|pap_kpi/);
  });
});
