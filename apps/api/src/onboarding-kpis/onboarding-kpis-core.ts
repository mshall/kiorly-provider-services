/**
 * OB-19 onboarding funnel KPIs (mandate section 34): pure aggregation over provider applications (the @kiorly/engines onboarding record and its history),
 * the partner connection they are linked to, and the organisation's first booking after activation. No I/O, no clock reads (`now` is passed in).
 * Privacy: organisations, never people; the output carries counts, rates and durations only (no orgRef, name, contact or document), and every segment
 * cell below `minCell` applications is suppressed (null with suppressed = true), as are durations measured on fewer than `minCell` applications.
 */

export interface HistoryEntry { at: string; by: string; kind: string; from?: string; to?: string; taskKey?: string }
export interface TaskLike { key: string; mandatory: boolean; status: string; verifiedBy?: { at: string } }
export interface RecordLike {
  applicationId: string; orgRef: string; countryCode: string; verticals: string[]; organizationType: string; operatingMode: string; workflowVersion: number; verificationMode: string;
  status: string; tasks: Record<string, TaskLike>; facts: { marketplaceEligible?: boolean }; createdAt: string; lastActivityAt: string; history: HistoryEntry[];
}
export interface AppInput { record: RecordLike; partnerConnectionId: string | null; createdBy: string }
export interface ConnectionInput { id: string; status: string; liveAt: Date | null }
export interface KpiOptions { now: Date; from: Date; to: Date; abandonDays: number; minCell: number; connections: Map<string, ConnectionInput>; firstBookingAt: Map<string, Date> }

export const SEGMENTS = ['country', 'vertical', 'organizationType', 'mode', 'channel', 'workflowVersion', 'verificationMode'] as const;
export type Segment = (typeof SEGMENTS)[number];
export const TERMINAL = ['REJECTED', 'WITHDRAWN', 'EXPIRED'];
const ACTIVE_AFTER = ['ACTIVATED', 'RESTRICTED', 'SUSPENDED'];
/** Statuses where the next step is the provider's (a long silence here is abandonment, not a Kiorly backlog). */
export const PROVIDER_ACTION = ['DRAFT', 'AWAITING_SUBMISSION', 'AWAITING_DOCUMENTS', 'AWAITING_PROVIDER_ACTION', 'AWAITING_AGREEMENT', 'AWAITING_PAYMENT'];
const AFTER_PROVISIONING = ['CONFIGURATION_IN_PROGRESS', 'AWAITING_READINESS', 'READY_FOR_ACTIVATION', 'ACTIVATED'];
const FAIL_TASK = ['REJECTED', 'UNVERIFIED', 'INCONCLUSIVE'];
const HOUR = 3600_000;

/** Channel of an application: from a partner product's connection request, self-service (applicant portal, OB-14) or opened by Kiorly ops. */
export const channelOf = (a: AppInput) => (a.createdBy.startsWith('self:') ? 'SELF_SERVICE' : a.partnerConnectionId ? 'PARTNER_CONNECT' : 'OPS_ASSISTED');

export function segmentValues(a: AppInput, s: Segment): string[] {
  const r = a.record;
  switch (s) {
    case 'country': return [r.countryCode];
    case 'vertical': return [...r.verticals]; // a multi-vertical application counts in each of its verticals
    case 'organizationType': return [r.organizationType];
    case 'mode': return [r.operatingMode];
    case 'channel': return [channelOf(a)];
    case 'workflowVersion': return [`v${r.workflowVersion}`];
    case 'verificationMode': return [r.verificationMode];
  }
}

const appTransitions = (r: RecordLike) => r.history.filter((h) => h.kind === 'APPLICATION' && h.to);
const firstAt = (r: RecordLike, to: string) => { const h = appTransitions(r).find((x) => x.to === to); return h ? Date.parse(h.at) : null; };
const ever = (r: RecordLike, to: string) => appTransitions(r).some((x) => x.to === to);

/** Per-application facts the KPIs are built from (exported for tests). */
export function factsOf(a: AppInput, o: Pick<KpiOptions, 'now' | 'abandonDays' | 'connections' | 'firstBookingAt'>) {
  const r = a.record;
  const created = Date.parse(r.createdAt);
  const submitted = firstAt(r, 'SUBMITTED');
  const activated = firstAt(r, 'ACTIVATED');
  const mandatory = Object.values(r.tasks).filter((t) => t.mandatory);
  const verifiedAts = mandatory.map((t) => (t.verifiedBy ? Date.parse(t.verifiedBy.at) : null));
  const verified = mandatory.length && verifiedAts.every((x) => x !== null) ? Math.max(...(verifiedAts as number[])) : null;
  const terminal = TERMINAL.includes(r.status);
  const stale = Date.parse(r.lastActivityAt) < o.now.getTime() - o.abandonDays * 24 * HOUR;
  const abandoned = (r.status === 'WITHDRAWN' || r.status === 'EXPIRED') || (!terminal && activated === null && PROVIDER_ACTION.includes(r.status) && stale);
  // where the abandoned application stopped: its status, or the status it left for WITHDRAWN / EXPIRED
  const lastStep = !abandoned ? null : (r.status === 'WITHDRAWN' || r.status === 'EXPIRED') ? ([...appTransitions(r)].reverse().find((x) => x.to === r.status)?.from ?? r.status) : r.status;
  // time spent in manual review (queue minutes, measured from the history, not a person's effort)
  let manualMs = 0; const tr = appTransitions(r);
  tr.forEach((h, i) => { if (h.to === 'AWAITING_MANUAL_REVIEW') manualMs += (i + 1 < tr.length ? Date.parse(tr[i + 1]!.at) : o.now.getTime()) - Date.parse(h.at); });
  const taskEvents = r.history.filter((h) => h.kind === 'TASK');
  const failures = taskEvents.filter((h) => FAIL_TASK.includes(String(h.to))).map((h) => String(h.taskKey ?? 'unknown'));
  const humanDecisions = taskEvents.filter((h) => ['VERIFIED', 'REJECTED', 'UNVERIFIED'].includes(String(h.to))).length;
  // renewals: a verified credential that lapsed (EXPIRED / REVOKED) and was verified again later
  const lapsed = new Map<string, number>(); let renewed = 0;
  for (const h of taskEvents) {
    const k = String(h.taskKey);
    if (h.to === 'EXPIRED' || h.to === 'REVOKED') lapsed.set(k, Date.parse(h.at));
    else if (h.to === 'VERIFIED' && lapsed.has(k)) { renewed++; lapsed.delete(k); }
  }
  const lapsedCount = renewed + lapsed.size;
  const provisioningEntered = ever(r, 'PROVISIONING');
  const provIdx = tr.findIndex((h) => h.to === 'PROVISIONING');
  const provisioningOk = provisioningEntered && tr.slice(provIdx + 1).some((h) => AFTER_PROVISIONING.includes(String(h.to)));
  const provisioningInFlight = provisioningEntered && !provisioningOk && ['PROVISIONING'].includes(r.status);
  const marketplaceMode = r.operatingMode !== 'KIORLY_STANDALONE';
  const conn = a.partnerConnectionId ? o.connections.get(a.partnerConnectionId) : undefined;
  const converted = activated !== null && marketplaceMode && (conn?.status === 'LIVE' || !!r.facts?.marketplaceEligible);
  const fb = o.firstBookingAt.get(r.orgRef);
  const firstValueMs = activated !== null && fb && fb.getTime() >= activated ? fb.getTime() - activated : null;
  return {
    created, submitted, activated, verified, abandoned, lastStep, terminal,
    rejected: r.status === 'REJECTED', withdrawn: r.status === 'WITHDRAWN' || r.status === 'EXPIRED',
    manualReview: ever(r, 'AWAITING_MANUAL_REVIEW'), manualMs,
    straightThrough: activated !== null && !ever(r, 'AWAITING_MANUAL_REVIEW') && !ever(r, 'AWAITING_PROVIDER_ACTION'),
    failures, humanDecisions, renewed, lapsedCount, provisioningEntered, provisioningOk, provisioningInFlight,
    marketplaceMode, converted, firstValueMs, activeNow: ACTIVE_AFTER.includes(r.status),
  };
}

const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
function dist(ms: number[], minCell: number) {
  if (ms.length < minCell) return { n: ms.length, medianHours: null, p90Hours: null, suppressed: ms.length > 0 };
  const s = [...ms].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))]!;
  const h = (x: number) => Math.round((x / HOUR) * 10) / 10;
  return { n: ms.length, medianHours: h(q(0.5)), p90Hours: h(q(0.9)), suppressed: false };
}

export function kpisOf(apps: AppInput[], o: KpiOptions) {
  const f = apps.map((a) => factsOf(a, o));
  const started = f.length;
  const submitted = f.filter((x) => x.submitted !== null);
  const activated = f.filter((x) => x.activated !== null);
  const failures = f.flatMap((x) => x.failures);
  const prov = f.filter((x) => x.provisioningEntered && !x.provisioningInFlight);
  const mkt = activated.filter((x) => x.marketplaceMode);
  const lapsed = f.reduce((s, x) => s + x.lapsedCount, 0); const renewed = f.reduce((s, x) => s + x.renewed, 0);
  return {
    started,
    completed: submitted.length,
    abandoned: f.filter((x) => x.abandoned).length,
    activated: activated.length,
    rejected: f.filter((x) => x.rejected).length,
    completionRatePct: pct(submitted.length, started),
    abandonmentRatePct: pct(f.filter((x) => x.abandoned).length, started),
    timeToRegister: dist(submitted.map((x) => x.submitted! - x.created), o.minCell),
    timeToVerify: dist(f.filter((x) => x.verified !== null && x.submitted !== null).map((x) => Math.max(0, x.verified! - x.submitted!)), o.minCell),
    timeToActivate: dist(activated.map((x) => x.activated! - x.created), o.minCell),
    straightThroughRatePct: pct(activated.filter((x) => x.straightThrough).length, activated.length),
    manualInterventionRatePct: pct(submitted.filter((x) => x.manualReview).length, submitted.length),
    manualReviewMinutes: { total: Math.round(f.reduce((s, x) => s + x.manualMs, 0) / 60_000), perManualApplication: submitted.filter((x) => x.manualReview).length ? Math.round(f.reduce((s, x) => s + x.manualMs, 0) / 60_000 / submitted.filter((x) => x.manualReview).length) : null, humanDecisions: f.reduce((s, x) => s + x.humanDecisions, 0) },
    verificationFailures: failures.length,
    provisioning: { entered: prov.length, succeeded: prov.filter((x) => x.provisioningOk).length, inFlight: f.filter((x) => x.provisioningInFlight).length, successRatePct: pct(prov.filter((x) => x.provisioningOk).length, prov.length) },
    marketplaceConversion: { eligible: mkt.length, converted: mkt.filter((x) => x.converted).length, ratePct: pct(mkt.filter((x) => x.converted).length, mkt.length) },
    timeToFirstValue: dist(activated.filter((x) => x.firstValueMs !== null).map((x) => x.firstValueMs!), o.minCell),
    renewal: { lapsed, renewed, completionRatePct: pct(renewed, lapsed) },
    /** Staff activation lives in each product (Clinic ON-06 invitations); Kiorly receives no event for it yet. */
    staffActivation: null as null,
  };
}

/** The full report: totals, segment breakdowns with small-cell suppression, drop-off by step and verification failures by requirement. */
export function funnelReport(all: AppInput[], o: KpiOptions, filter: Partial<Record<Segment, string>> = {}) {
  const inWindow = all.filter((a) => { const c = Date.parse(a.record.createdAt); return c >= o.from.getTime() && c < o.to.getTime(); });
  const apps = inWindow.filter((a) => Object.entries(filter).every(([s, v]) => !v || segmentValues(a, s as Segment).includes(v)));
  const totals = kpisOf(apps, o);
  const segments = Object.fromEntries(SEGMENTS.map((s) => {
    const keys = [...new Set(apps.flatMap((a) => segmentValues(a, s)))].sort();
    return [s, keys.map((key) => {
      const part = apps.filter((a) => segmentValues(a, s).includes(key));
      return part.length < o.minCell ? { key, n: null, suppressed: true, kpis: null } : { key, n: part.length, suppressed: false, kpis: kpisOf(part, o) };
    })];
  }));
  const facts = apps.map((a) => factsOf(a, o));
  const dropOff = Object.entries(facts.filter((x) => x.abandoned).reduce<Record<string, number>>((m, x) => { m[x.lastStep!] = (m[x.lastStep!] ?? 0) + 1; return m; }, {}))
    .map(([step, count]) => ({ step, count: count < o.minCell ? null : count, suppressed: count < o.minCell })).sort((a, b) => (b.count ?? 0) - (a.count ?? 0));
  const failuresByRequirement = Object.entries(facts.flatMap((x) => x.failures).reduce<Record<string, number>>((m, k) => { m[k] = (m[k] ?? 0) + 1; return m; }, {}))
    .map(([requirement, count]) => ({ requirement, count })).sort((a, b) => b.count - a.count);
  return {
    window: { from: o.from.toISOString(), to: o.to.toISOString() }, filter, minCell: o.minCell, abandonDays: o.abandonDays,
    totals, segments, dropOff, failuresByRequirement,
    notAvailable: { staffActivation: 'Staff invitations are accepted inside each product (Clinic ON-06); no event reaches Kiorly yet.' },
    generatedAt: o.now.toISOString(),
  };
}

/** Live operational gauges (not windowed) for Prometheus and CloudWatch alarms: queue sizes and ages, stalled applications, recent failures. */
export function liveGauges(all: AppInput[], now: Date, abandonDays: number) {
  const open = all.filter((a) => !TERMINAL.includes(a.record.status) && !ACTIVE_AFTER.includes(a.record.status));
  const manual = open.filter((a) => a.record.status === 'AWAITING_MANUAL_REVIEW');
  const enteredManual = (a: AppInput) => { const h = [...appTransitions(a.record)].reverse().find((x) => x.to === 'AWAITING_MANUAL_REVIEW'); return h ? Date.parse(h.at) : Date.parse(a.record.lastActivityAt); };
  const day = now.getTime() - 24 * HOUR;
  const recent = (pred: (h: HistoryEntry) => boolean) => all.reduce((s, a) => s + a.record.history.filter((h) => Date.parse(h.at) >= day && pred(h)).length, 0);
  const byStatus = open.reduce<Record<string, number>>((m, a) => { m[a.record.status] = (m[a.record.status] ?? 0) + 1; return m; }, {});
  return {
    openByStatus: byStatus,
    stalled: open.filter((a) => PROVIDER_ACTION.includes(a.record.status) && Date.parse(a.record.lastActivityAt) < now.getTime() - abandonDays * 24 * HOUR).length,
    manualReviewQueue: manual.length,
    manualReviewOldestAgeSeconds: manual.length ? Math.round((now.getTime() - Math.min(...manual.map(enteredManual))) / 1000) : 0,
    verificationFailures24h: recent((h) => h.kind === 'TASK' && FAIL_TASK.includes(String(h.to))),
    provisioningFailures24h: recent((h) => h.kind === 'APPLICATION' && h.from === 'PROVISIONING' && h.to === 'AWAITING_MANUAL_REVIEW'),
    activations24h: recent((h) => h.kind === 'APPLICATION' && h.to === 'ACTIVATED'),
    fixtureApplicationsOpen: open.filter((a) => a.record.verificationMode !== 'PRODUCTION').length,
  };
}

/** Alarm definitions: one source for the Prometheus text, the generated CloudWatch alarm file and the tests. Values are PROPOSED_DEFAULT (NEEDS_HUMAN). */
export const ONBOARDING_METRICS = [
  { name: 'kiorly_onboarding_open_applications', help: 'Open provider applications by status', unit: 'Count' },
  { name: 'kiorly_onboarding_stalled_applications', help: 'Open applications waiting on the provider with no activity for abandonDays', unit: 'Count' },
  { name: 'kiorly_onboarding_manual_review_queue', help: 'Applications waiting for manual review', unit: 'Count' },
  { name: 'kiorly_onboarding_manual_review_oldest_age_seconds', help: 'Age of the oldest application in manual review', unit: 'Seconds' },
  { name: 'kiorly_onboarding_verification_failures_24h', help: 'Requirement checks that ended rejected, unverified or inconclusive in the last 24 hours', unit: 'Count' },
  { name: 'kiorly_onboarding_provisioning_failures_24h', help: 'Provisioning runs that fell back to manual review in the last 24 hours', unit: 'Count' },
  { name: 'kiorly_onboarding_activations_24h', help: 'Applications activated in the last 24 hours', unit: 'Count' },
  { name: 'kiorly_onboarding_fixture_applications_open', help: 'Open applications in FIXTURE verification mode (must be 0 in pilot and production)', unit: 'Count' },
] as const;
export const ONBOARDING_ALARMS = [
  { name: 'onboarding-manual-review-stale', metric: 'kiorly_onboarding_manual_review_oldest_age_seconds', comparison: 'GreaterThanThreshold', threshold: 48 * 3600, period: 300, evaluationPeriods: 3, statistic: 'Maximum', missing: 'notBreaching', description: 'An application has waited more than 48 hours for manual review (onboarding SLA).' },
  { name: 'onboarding-verification-failure-spike', metric: 'kiorly_onboarding_verification_failures_24h', comparison: 'GreaterThanThreshold', threshold: 20, period: 300, evaluationPeriods: 1, statistic: 'Maximum', missing: 'notBreaching', description: 'More than 20 requirement checks failed in 24 hours: a document type, registry or policy may be broken.' },
  { name: 'onboarding-provisioning-failures', metric: 'kiorly_onboarding_provisioning_failures_24h', comparison: 'GreaterThanThreshold', threshold: 0, period: 300, evaluationPeriods: 1, statistic: 'Maximum', missing: 'notBreaching', description: 'A provisioning run fell back to manual review: a workspace, subscription or payment step failed.' },
  { name: 'onboarding-stalled-applications', metric: 'kiorly_onboarding_stalled_applications', comparison: 'GreaterThanThreshold', threshold: 25, period: 3600, evaluationPeriods: 1, statistic: 'Maximum', missing: 'notBreaching', description: 'More than 25 applications are stalled on the provider side: check the reminders and the drop-off step.' },
  { name: 'onboarding-metrics-scrape', metric: 'kiorly_onboarding_metrics_scrape_ok', comparison: 'LessThanThreshold', threshold: 1, period: 300, evaluationPeriods: 3, statistic: 'Minimum', missing: 'breaching', description: 'The onboarding metrics scrape failed for 15 minutes: the alarms above are blind.' },
] as const;

export function prometheus(g: ReturnType<typeof liveGauges>): string {
  const out: string[] = [];
  for (const m of ONBOARDING_METRICS) {
    for (const name of [m.name] as string[]) {
      const line = (v: number, labels = '') => out.push(`${name}${labels} ${v}`);
      out.push(`# HELP ${name} ${m.help}`, `# TYPE ${name} gauge`);
      if (m.name === 'kiorly_onboarding_open_applications') { const e = Object.entries(g.openByStatus); if (!e.length) line(0); for (const [s, n] of e) line(n, `{status="${s}"}`); }
      else if (m.name === 'kiorly_onboarding_stalled_applications') line(g.stalled);
      else if (m.name === 'kiorly_onboarding_manual_review_queue') line(g.manualReviewQueue);
      else if (m.name === 'kiorly_onboarding_manual_review_oldest_age_seconds') line(g.manualReviewOldestAgeSeconds);
      else if (m.name === 'kiorly_onboarding_verification_failures_24h') line(g.verificationFailures24h);
      else if (m.name === 'kiorly_onboarding_provisioning_failures_24h') line(g.provisioningFailures24h);
      else if (m.name === 'kiorly_onboarding_activations_24h') line(g.activations24h);
      else if (m.name === 'kiorly_onboarding_fixture_applications_open') line(g.fixtureApplicationsOpen);
    }
  }
  return out.join('\n') + '\n';
}

/** The CloudWatch alarm file the host publisher and the tofu module read (same shape as the Kiorly Pay definitions). */
export const cloudwatchAlarmFile = () => ({
  generatedFrom: 'apps/api/src/onboarding-kpis/onboarding-kpis-core.ts',
  metrics: [...ONBOARDING_METRICS.map((m) => ({ name: m.name, unit: m.unit })), { name: 'kiorly_onboarding_metrics_scrape_ok', unit: 'Count' }],
  alarms: ONBOARDING_ALARMS.map((a) => ({ ...a, alert: a.name })),
});
