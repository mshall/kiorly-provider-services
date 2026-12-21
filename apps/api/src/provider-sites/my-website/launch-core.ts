/**
 * V6-C five-step quick launch: choose a preset, review brand, select eligible offerings, confirm the included URL, preview and publish. Pure, no I/O.
 * Timing capture is honest by construction: the SERVER stamps every event, active time never counts an idle gap longer than IDLE_CAP_MS, and the report says who the
 * participant was (automation, first-time staff, other staff) so an automated run is never presented as human usability evidence.
 */
export const LAUNCH_STEPS = ['PRESET', 'BRAND', 'OFFERINGS', 'URL', 'PREVIEW_PUBLISH'] as const;
export type LaunchStep = (typeof LAUNCH_STEPS)[number];
export const COHORTS = ['AUTOMATION', 'STAFF_FIRST_TIME', 'STAFF'] as const;
export type Cohort = (typeof COHORTS)[number];
export const TARGET_MS = 5 * 60_000;
export const IDLE_CAP_MS = 60_000;

export type LaunchEventKind = 'ENTER' | 'COMPLETE' | 'FAIL' | 'ASSIST';
export interface LaunchEvent { at: string; step: LaunchStep; kind: LaunchEventKind; code?: string }
export interface LaunchRun {
  runId: string; siteId: string; organizationId: string; actorSub: string; product: string; cohort: Cohort;
  state: 'IN_PROGRESS' | 'PUBLISHED' | 'ABANDONED';
  startedAt: string; finishedAt: string | null; events: LaunchEvent[]; version: number;
}
export class LaunchError extends Error { constructor(public readonly code: 'WRONG_STEP' | 'RUN_CLOSED' | 'BAD_COHORT', message: string) { super(message); } }

export const currentStep = (run: Pick<LaunchRun, 'events'>): LaunchStep | null => {
  const done = new Set(run.events.filter((e) => e.kind === 'COMPLETE').map((e) => e.step));
  return LAUNCH_STEPS.find((s) => !done.has(s)) ?? null;
};
/** Appends an event if it is legal: steps complete strictly in order; FAIL and ASSIST are allowed on the current step only. Returns the new events list. */
export function nextEvents(run: LaunchRun, step: LaunchStep, kind: LaunchEventKind, at: string, code?: string): LaunchEvent[] {
  if (run.state !== 'IN_PROGRESS') throw new LaunchError('RUN_CLOSED', 'launch run is closed');
  if (currentStep(run) !== step) throw new LaunchError('WRONG_STEP', `current step is ${currentStep(run)}`);
  return [...run.events, { at, step, kind, ...(code ? { code: code.slice(0, 60) } : {}) }];
}

export interface StepReport { step: LaunchStep; activeMs: number; elapsedMs: number; failures: number; assists: number; completed: boolean }
export interface LaunchReport {
  runId: string; cohort: Cohort; state: LaunchRun['state'];
  stepsCompleted: number; steps: StepReport[];
  elapsedMs: number; activeMs: number; failures: number; assists: number;
  targetMs: number; withinTarget: boolean | null;
  /** Domain propagation and external approval are never part of the included-domain quick launch and are measured separately. */
  excludedFromTiming: readonly ['DOMAIN_PROPAGATION', 'EXTERNAL_APPROVAL'];
  humanEvidence: boolean;
}
/** Active time = sum of gaps between consecutive events, each capped at IDLE_CAP_MS. Elapsed = wall time from start to finish (or `now` while open). */
export function reportRun(run: LaunchRun, now: string): LaunchReport {
  const t = (s: string) => Date.parse(s);
  const end = t(run.finishedAt ?? now);
  const pts = [{ at: run.startedAt, step: null as LaunchStep | null }, ...run.events.map((e) => ({ at: e.at, step: e.step }))];
  const perStep = new Map<LaunchStep, StepReport>(LAUNCH_STEPS.map((s) => [s, { step: s, activeMs: 0, elapsedMs: 0, failures: 0, assists: 0, completed: false }]));
  let active = 0;
  for (let i = 1; i < pts.length; i++) {
    const gap = Math.max(0, t(pts[i].at) - t(pts[i - 1].at)); const capped = Math.min(gap, IDLE_CAP_MS); active += capped;
    const st = perStep.get(pts[i].step!)!; st.activeMs += capped; st.elapsedMs += gap;
  }
  for (const e of run.events) { const st = perStep.get(e.step)!; if (e.kind === 'FAIL') st.failures++; if (e.kind === 'ASSIST') st.assists++; if (e.kind === 'COMPLETE') st.completed = true; }
  const steps = [...perStep.values()];
  const elapsed = Math.max(0, end - t(run.startedAt));
  const completed = run.state === 'PUBLISHED';
  return {
    runId: run.runId, cohort: run.cohort, state: run.state, stepsCompleted: steps.filter((s) => s.completed).length, steps, elapsedMs: elapsed, activeMs: active,
    failures: steps.reduce((n, s) => n + s.failures, 0), assists: steps.reduce((n, s) => n + s.assists, 0), targetMs: TARGET_MS, withinTarget: completed ? elapsed <= TARGET_MS : null,
    excludedFromTiming: ['DOMAIN_PROPAGATION', 'EXTERNAL_APPROVAL'], humanEvidence: run.cohort !== 'AUTOMATION',
  };
}
export interface LaunchSummary { runs: number; published: number; withinTarget: number; medianElapsedMs: number | null; medianActiveMs: number | null; humanRuns: number; note: string }
const median = (xs: number[]): number | null => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };
export function summarizeRuns(reports: LaunchReport[]): LaunchSummary {
  const pub = reports.filter((r) => r.state === 'PUBLISHED'); const human = reports.filter((r) => r.humanEvidence);
  return { runs: reports.length, published: pub.length, withinTarget: pub.filter((r) => r.withinTarget).length, medianElapsedMs: median(pub.map((r) => r.elapsedMs)), medianActiveMs: median(pub.map((r) => r.activeMs)), humanRuns: human.length, note: human.length === 0 ? 'automation only: no human usability evidence yet' : 'includes staff runs' };
}
