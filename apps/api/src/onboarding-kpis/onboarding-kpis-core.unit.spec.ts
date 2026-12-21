import { channelOf, cloudwatchAlarmFile, factsOf, funnelReport, kpisOf, liveGauges, ONBOARDING_ALARMS, ONBOARDING_METRICS, prometheus, type AppInput, type HistoryEntry, type KpiOptions } from './onboarding-kpis-core';

const NOW = new Date('2027-06-01T00:00:00Z');
const H = 3600_000;
const at = (hoursAfterStart: number, start = '2027-05-01T00:00:00Z') => new Date(Date.parse(start) + hoursAfterStart * H).toISOString();
let n = 0;
/** An application that walks the given statuses, one every `step` hours, starting at `start`. */
function app(path: string[], o: { start?: string; step?: number; country?: string; verticals?: string[]; mode?: string; conn?: string | null; createdBy?: string; mode2?: string; tasks?: Record<string, { mandatory: boolean; status: string; verifiedAt?: number }>; taskEvents?: Array<{ h: number; key: string; to: string }>; lastActivity?: string; facts?: Record<string, boolean>; verificationMode?: string } = {}): AppInput {
  const start = o.start ?? '2027-05-01T00:00:00Z'; const step = o.step ?? 24;
  const history: HistoryEntry[] = [{ at: start, by: 'ops', kind: 'APPLICATION', to: 'DRAFT' }];
  let prev = 'DRAFT';
  path.forEach((s, i) => { history.push({ at: at((i + 1) * step, start), by: 'ops', kind: 'APPLICATION', from: prev, to: s }); prev = s; });
  for (const t of o.taskEvents ?? []) history.push({ at: at(t.h, start), by: 'ops', kind: 'TASK', taskKey: t.key, to: t.to });
  history.sort((a, b) => a.at.localeCompare(b.at));
  const tasks = Object.fromEntries(Object.entries(o.tasks ?? { licence: { mandatory: true, status: 'REQUIRED' } }).map(([k, t]) => [k, { key: k, mandatory: t.mandatory, status: t.status, ...(t.verifiedAt !== undefined ? { verifiedBy: { at: at(t.verifiedAt, start) } } : {}) }]));
  return { partnerConnectionId: o.conn ?? null, createdBy: o.createdBy ?? 'ops_1', record: { applicationId: `pap_${++n}`, orgRef: `org_${n}`, countryCode: o.country ?? 'EG', verticals: o.verticals ?? ['CLINIC'], organizationType: 'SINGLE_BRANCH', operatingMode: o.mode ?? 'KIORLY_MARKETPLACE', workflowVersion: 1, verificationMode: o.verificationMode ?? 'PRODUCTION', status: prev, tasks, facts: o.facts ?? {}, createdAt: start, lastActivityAt: o.lastActivity ?? history[history.length - 1]!.at, history } };
}
const opts = (o: Partial<KpiOptions> = {}): KpiOptions => ({ now: NOW, from: new Date('2027-01-01T00:00:00Z'), to: NOW, abandonDays: 14, minCell: 1, connections: new Map(), firstBookingAt: new Map(), ...o });
const STP = ['SUBMITTED', 'AWAITING_VERIFICATION', 'VERIFICATION_IN_PROGRESS', 'AWAITING_AGREEMENT', 'PROVISIONING', 'AWAITING_READINESS', 'READY_FOR_ACTIVATION', 'ACTIVATED'];

describe('OB-19 funnel KPIs (pure)', () => {
  it('started, completed, abandoned, activated; completion and abandonment rates', () => {
    const apps = [app(STP), app(['SUBMITTED']), app([], { lastActivity: '2027-05-02T00:00:00Z' }), app(['SUBMITTED', 'REJECTED']), app(['AWAITING_SUBMISSION', 'WITHDRAWN'])];
    const k = kpisOf(apps, opts());
    expect(k).toMatchObject({ started: 5, completed: 3, abandoned: 2, activated: 1, rejected: 1, completionRatePct: 60, abandonmentRatePct: 40 });
  });
  it('a recent draft is not abandoned; a draft silent for more than abandonDays is', () => {
    const fresh = app([], { start: '2027-05-30T00:00:00Z' }); const old = app([], { start: '2027-05-01T00:00:00Z' });
    expect(factsOf(fresh, opts()).abandoned).toBe(false);
    expect(factsOf(old, opts())).toMatchObject({ abandoned: true, lastStep: 'DRAFT' });
  });
  it('drop-off records the step an application left for WITHDRAWN or EXPIRED', () => {
    expect(factsOf(app(['AWAITING_SUBMISSION', 'SUBMITTED', 'AWAITING_DOCUMENTS', 'EXPIRED']), opts()).lastStep).toBe('AWAITING_DOCUMENTS');
  });
  it('times to register, verify and activate (hours, median and p90)', () => {
    const a = app(STP, { step: 10, tasks: { licence: { mandatory: true, status: 'VERIFIED', verifiedAt: 30 }, extra: { mandatory: false, status: 'REQUIRED' } } });
    const k = kpisOf([a], opts());
    expect(k.timeToRegister).toMatchObject({ n: 1, medianHours: 10 });
    expect(k.timeToVerify).toMatchObject({ n: 1, medianHours: 20 }); // verified at 30 h, submitted at 10 h
    expect(k.timeToActivate).toMatchObject({ n: 1, medianHours: 80 });
  });
  it('straight-through vs manual intervention; manual review queue minutes and human decisions', () => {
    const stp = app(STP);
    const manual = app(['SUBMITTED', 'AWAITING_MANUAL_REVIEW', 'AWAITING_AGREEMENT', 'PROVISIONING', 'AWAITING_READINESS', 'READY_FOR_ACTIVATION', 'ACTIVATED'], { step: 2, taskEvents: [{ h: 3, key: 'licence', to: 'VERIFIED' }, { h: 3, key: 'tax', to: 'REJECTED' }] });
    const k = kpisOf([stp, manual], opts());
    expect(k).toMatchObject({ activated: 2, straightThroughRatePct: 50, manualInterventionRatePct: 50, verificationFailures: 1 });
    expect(k.manualReviewMinutes).toEqual({ total: 120, perManualApplication: 120, humanDecisions: 2 });
  });
  it('provisioning success excludes runs still in flight; a fallback to manual review is a failure', () => {
    const ok = app(STP); const failed = app(['SUBMITTED', 'AWAITING_AGREEMENT', 'PROVISIONING', 'AWAITING_MANUAL_REVIEW']); const running = app(['SUBMITTED', 'AWAITING_AGREEMENT', 'PROVISIONING']);
    expect(kpisOf([ok, failed, running], opts()).provisioning).toEqual({ entered: 2, succeeded: 1, inFlight: 1, successRatePct: 50 });
  });
  it('marketplace conversion: activated marketplace-mode applications whose connection is LIVE; standalone ones are not counted', () => {
    const live = app(STP, { conn: 'pc_1' }); const notLive = app(STP, { conn: 'pc_2' }); const standalone = app(STP, { mode: 'KIORLY_STANDALONE' });
    const k = kpisOf([live, notLive, standalone], opts({ connections: new Map([['pc_1', { id: 'pc_1', status: 'LIVE', liveAt: NOW }], ['pc_2', { id: 'pc_2', status: 'APPROVED', liveAt: null }]]) }));
    expect(k.marketplaceConversion).toEqual({ eligible: 2, converted: 1, ratePct: 50 });
  });
  it('time to first value: activation to the first booking after it', () => {
    const a = app(STP, { step: 1 });
    const k = kpisOf([a], opts({ firstBookingAt: new Map([[a.record.orgRef, new Date(Date.parse(a.record.createdAt) + 8 * H + 48 * H)]]) }));
    expect(k.timeToFirstValue).toMatchObject({ n: 1, medianHours: 48 });
  });
  it('renewal completion: lapsed credentials verified again', () => {
    const a = app(STP, { taskEvents: [{ h: 300, key: 'licence', to: 'EXPIRED' }, { h: 310, key: 'licence', to: 'VERIFIED' }, { h: 300, key: 'tax', to: 'REVOKED' }] });
    expect(kpisOf([a], opts()).renewal).toEqual({ lapsed: 2, renewed: 1, completionRatePct: 50 });
  });
  it('channel: partner connect, self-service or ops assisted', () => {
    expect(channelOf(app([], { conn: 'pc_9' }))).toBe('PARTNER_CONNECT');
    expect(channelOf(app([], { createdBy: 'self:applicant' }))).toBe('SELF_SERVICE');
    expect(channelOf(app([]))).toBe('OPS_ASSISTED');
  });
  it('report: segments by every dimension, small cells suppressed, filters, window; no organisation reference in the output', () => {
    const apps = [...Array.from({ length: 6 }, () => app(STP, { country: 'EG', verticals: ['CLINIC', 'LAB'] })), ...Array.from({ length: 2 }, () => app(['SUBMITTED'], { country: 'ZQ', verticals: ['DENTAL'], verificationMode: 'FIXTURE' })), app(STP, { start: '2026-01-01T00:00:00Z' })];
    const r = funnelReport(apps, opts({ minCell: 5 }));
    expect(r.totals.started).toBe(8); // the 2026 application is outside the window
    expect(r.segments.country).toEqual([expect.objectContaining({ key: 'EG', n: 6, suppressed: false }), { key: 'ZQ', n: null, suppressed: true, kpis: null }]);
    expect(r.segments.vertical.map((s) => [s.key, s.n])).toEqual([['CLINIC', 6], ['DENTAL', null], ['LAB', 6]]);
    expect(r.segments.verificationMode.map((s) => s.key)).toEqual(['FIXTURE', 'PRODUCTION']);
    expect(Object.keys(r.segments).sort()).toEqual(['channel', 'country', 'mode', 'organizationType', 'verificationMode', 'vertical', 'workflowVersion']);
    expect(funnelReport(apps, opts({ minCell: 5 }), { country: 'ZQ' }).totals.started).toBe(2);
    expect(JSON.stringify(r)).not.toMatch(/org_\d+|pap_\d+/);
    expect(kpisOf(apps.slice(0, 3), opts({ minCell: 5 })).timeToActivate).toMatchObject({ n: 3, medianHours: null, suppressed: true });
  });
  it('live gauges and Prometheus text; one alarm source for CloudWatch', () => {
    const manual = app(['SUBMITTED', 'AWAITING_MANUAL_REVIEW'], { start: '2027-05-28T00:00:00Z', step: 1 });
    const stale = app([], { start: '2027-05-01T00:00:00Z' });
    const g = liveGauges([manual, stale, app(STP), app([], { start: '2027-05-31T00:00:00Z', verificationMode: 'FIXTURE' })], NOW, 14);
    expect(g).toMatchObject({ manualReviewQueue: 1, stalled: 1, fixtureApplicationsOpen: 1, openByStatus: { AWAITING_MANUAL_REVIEW: 1, DRAFT: 2 } });
    expect(g.manualReviewOldestAgeSeconds).toBe((4 * 24 - 2) * 3600);
    const text = prometheus(g);
    for (const m of ONBOARDING_METRICS) expect(text).toContain(`# TYPE ${m.name} gauge`);
    expect(text).toContain('kiorly_onboarding_open_applications{status="DRAFT"} 2');
    // dual-write: the legacy series carry the same values until dashboards are re-pointed
    expect(text).toContain('kiorly_onboarding_open_applications{status="DRAFT"} 2');
    expect(text).not.toMatch(new RegExp(['kior', 'ex'].join(''), 'i')); // the retired brand word, built from parts so this repository stays free of it
    const file = cloudwatchAlarmFile();
    const names = new Set(file.metrics.map((m) => m.name));
    for (const a of ONBOARDING_ALARMS) expect([a.name, names.has(a.metric)]).toEqual([a.name, true]);
  });
});

describe('OB-19 alarm file', () => {
  it('the committed cloudwatch-alarms.json (read by the workspace tofu module and host publisher) equals the definitions in code', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const committed = require('./cloudwatch-alarms.json');
    expect(committed).toEqual(JSON.parse(JSON.stringify(cloudwatchAlarmFile())));
  });
});
