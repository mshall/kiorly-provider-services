import { IDLE_CAP_MS, LAUNCH_STEPS, TARGET_MS, currentStep, nextEvents, reportRun, summarizeRuns, type LaunchRun } from './launch-core';

const T0 = Date.parse('2026-12-21T10:00:00Z');
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const run = (over: Partial<LaunchRun> = {}): LaunchRun => ({ runId: 'r1', siteId: 's1', organizationId: 'o1', actorSub: 'u1', product: 'CLINIC', cohort: 'AUTOMATION', state: 'IN_PROGRESS', startedAt: at(0), finishedAt: null, events: [{ at: at(0), step: 'PRESET', kind: 'ENTER' }], version: 1, ...over });
describe('quick launch timing', () => {
  it('steps complete strictly in order and a closed run accepts nothing', () => {
    const r = run(); expect(currentStep(r)).toBe('PRESET');
    expect(() => nextEvents(r, 'BRAND', 'COMPLETE', at(5))).toThrow(/current step is PRESET/);
    expect(() => nextEvents(run({ state: 'PUBLISHED' }), 'PRESET', 'COMPLETE', at(5))).toThrow(/closed/);
  });
  it('reports elapsed and active time, failures and assists; idle gaps beyond the cap are not active time', () => {
    const events = [
      { at: at(0), step: 'PRESET' as const, kind: 'ENTER' as const }, { at: at(10), step: 'PRESET' as const, kind: 'COMPLETE' as const }, { at: at(10), step: 'BRAND' as const, kind: 'ENTER' as const },
      { at: at(20), step: 'BRAND' as const, kind: 'FAIL' as const, code: 'TEMPLATE_NOT_APPROVED' }, { at: at(30), step: 'BRAND' as const, kind: 'ASSIST' as const }, { at: at(40), step: 'BRAND' as const, kind: 'COMPLETE' as const },
      { at: at(40), step: 'OFFERINGS' as const, kind: 'ENTER' as const }, { at: at(400), step: 'OFFERINGS' as const, kind: 'COMPLETE' as const },
    ];
    const rep = reportRun(run({ events, state: 'IN_PROGRESS' }), at(400));
    expect(rep.elapsedMs).toBe(400_000); expect(rep.activeMs).toBe(10_000 + 0 + 10_000 + 10_000 + 10_000 + 0 + IDLE_CAP_MS);
    expect(rep.failures).toBe(1); expect(rep.assists).toBe(1); expect(rep.stepsCompleted).toBe(3); expect(rep.withinTarget).toBeNull();
    expect(rep.steps.find((s) => s.step === 'OFFERINGS')!.elapsedMs).toBe(360_000);
  });
  it('a published run within five minutes meets the target; over five does not; automation is never human evidence', () => {
    const mk = (secs: number, cohort: LaunchRun['cohort']) => reportRun(run({ cohort, state: 'PUBLISHED', startedAt: at(0), finishedAt: at(secs), events: [{ at: at(0), step: 'PRESET', kind: 'ENTER' }, { at: at(secs), step: 'PREVIEW_PUBLISH', kind: 'COMPLETE' }] }), at(secs));
    expect(mk(240, 'AUTOMATION').withinTarget).toBe(true); expect(mk(TARGET_MS / 1000 + 1, 'STAFF_FIRST_TIME').withinTarget).toBe(false);
    const s = summarizeRuns([mk(100, 'AUTOMATION'), mk(200, 'AUTOMATION')]); expect(s).toMatchObject({ runs: 2, published: 2, withinTarget: 2, humanRuns: 0, medianElapsedMs: 150_000 }); expect(s.note).toMatch(/no human usability evidence/);
    expect(summarizeRuns([mk(100, 'STAFF_FIRST_TIME')]).humanRuns).toBe(1);
  });
  it('the report names the measurements that are excluded from the five minutes', () => { expect(reportRun(run(), at(1)).excludedFromTiming).toEqual(['DOMAIN_PROPAGATION', 'EXTERNAL_APPROVAL']); expect(LAUNCH_STEPS).toHaveLength(5); });
});
