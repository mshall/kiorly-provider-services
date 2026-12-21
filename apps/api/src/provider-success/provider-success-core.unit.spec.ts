import { cohortOf, decideNudge, DEFAULT_CONFIG, detectSignals, effectiveness, healthScore, SIGNALS, TEMPLATE_OF, TEMPLATE_TEXT } from './provider-success-core';

const NOW = new Date('2027-06-01T00:00:00Z');
const DAY = 86_400_000;
const ago = (d: number) => new Date(NOW.getTime() - d * DAY);
const base = { apps: [], connections: [], listings: [], now: NOW, cfg: DEFAULT_CONFIG };

describe('OB-36 provider success (pure)', () => {
  it('abandoned onboarding: an application waiting on the provider and silent longer than abandonDays; a fresh one is not', () => {
    const s = detectSignals({ ...base, apps: [
      { applicationId: 'pap_1', orgRef: 'o1', verticals: ['DENTAL'], status: 'AWAITING_DOCUMENTS', lastActivityAt: ago(10).toISOString(), restrictedCapabilities: [], facts: {} },
      { applicationId: 'pap_2', orgRef: 'o2', verticals: ['LAB'], status: 'AWAITING_DOCUMENTS', lastActivityAt: ago(2).toISOString(), restrictedCapabilities: [], facts: {} },
      { applicationId: 'pap_3', orgRef: 'o3', verticals: ['LAB'], status: 'AWAITING_MANUAL_REVIEW', lastActivityAt: ago(30).toISOString(), restrictedCapabilities: [], facts: {} }, // Kiorly's turn, not the provider's
    ] });
    expect(s).toEqual([expect.objectContaining({ orgRef: 'o1', product: 'DENTAL', signal: 'ABANDONED_ONBOARDING', detail: { status: 'AWAITING_DOCUMENTS', daysSilent: 10 } })]);
  });
  it('after activation: incomplete setup (restricted capabilities) and subscription issue', () => {
    const s = detectSignals({ ...base, apps: [{ applicationId: 'pap_1', orgRef: 'o1', verticals: ['CLINIC'], status: 'ACTIVATED', lastActivityAt: ago(1).toISOString(), restrictedCapabilities: ['payouts'], facts: { subscriptionReady: false } }] });
    expect(s.map((x) => x.signal).sort()).toEqual(['INCOMPLETE_SETUP', 'SUBSCRIPTION_ISSUE']);
  });
  it('connection readiness steps: missing catalogue, availability, unaccepted invites, plan; paused is an inactive listing', () => {
    const readiness = { counts: { doctors: 2 }, steps: [{ key: 'fees', status: 'todo' }, { key: 'doctor_availability', status: 'todo' }, { key: 'invite_receptionist', status: 'todo' }, { key: 'entitlement', status: 'todo' }, { key: 'clinic_profile', status: 'done' }] };
    const s = detectSignals({ ...base, connections: [{ id: 'pc_1', kind: 'CLINIC', orgRef: 'tn_1', status: 'LIVE', updatedAt: ago(1), readiness }, { id: 'pc_2', kind: 'PHARMACY', orgRef: 'ph_1', status: 'PAUSED', updatedAt: ago(1), readiness: {} }] });
    expect(s.map((x) => `${x.orgRef}:${x.signal}`).sort()).toEqual(['ph_1:INACTIVE_LISTING', 'tn_1:MISSING_AVAILABILITY', 'tn_1:MISSING_CATALOGUE', 'tn_1:SUBSCRIPTION_ISSUE', 'tn_1:UNACCEPTED_INVITES']);
    expect(s.find((x) => x.signal === 'MISSING_CATALOGUE')!.detail).toEqual({ openSteps: 'fees' });
    expect(detectSignals({ ...base, connections: [{ id: 'pc_3', kind: 'LAB', orgRef: 'lab_1', status: 'LIVE', updatedAt: ago(1), readiness: { counts: { invitesPending: 3 } } }] })[0]).toMatchObject({ signal: 'UNACCEPTED_INVITES', detail: { invitesPending: 3 } });
    // a submission still in review is not judged on its setup steps
    expect(detectSignals({ ...base, connections: [{ id: 'pc_4', kind: 'CLINIC', orgRef: 'tn_4', status: 'IN_REVIEW', updatedAt: ago(1), readiness }] })).toEqual([]);
  });
  it('marketplace listing: paused, no services, no open times', () => {
    const s = detectSignals({ ...base, listings: [{ id: 'l1', orgRef: 'tn_1', status: 'LIVE', hasFees: false, nextSlotAt: null, slotIndexedAt: ago(1) }, { id: 'l2', orgRef: 'tn_2', status: 'PAUSED', hasFees: true, nextSlotAt: null, slotIndexedAt: null }] });
    expect(s.map((x) => `${x.orgRef}:${x.signal}`).sort()).toEqual(['tn_1:MISSING_AVAILABILITY', 'tn_1:MISSING_CATALOGUE', 'tn_2:INACTIVE_LISTING']);
  });
  it('the holdout is deterministic and close to the configured share', () => {
    expect(cohortOf('o1', 'MISSING_CATALOGUE', 10)).toBe(cohortOf('o1', 'MISSING_CATALOGUE', 10));
    const n = Array.from({ length: 2000 }, (_, i) => cohortOf(`org_${i}`, 'X', 10)).filter((c) => c === 'HOLDOUT').length;
    expect(n).toBeGreaterThan(140); expect(n).toBeLessThan(260);
    expect(cohortOf('o1', 'X', 0)).toBe('TREATMENT');
  });
  it('health score: 100 minus each open kind once, never below 0', () => {
    expect(healthScore([])).toBe(100);
    expect(healthScore([{ signal: 'MISSING_CATALOGUE' }, { signal: 'MISSING_CATALOGUE' }, { signal: 'UNACCEPTED_INVITES' }])).toBe(75);
    expect(healthScore(SIGNALS.map((signal) => ({ signal })))).toBe(0);
  });
  it('nudge decision: holdout, opt-out, consent, contact, per-signal cooldown, monthly cap', () => {
    const ok = { cohort: 'TREATMENT', consent: true, optedOut: false, hasContact: true, lastForSignal: null, sentLast30Days: 0, now: NOW, cfg: DEFAULT_CONFIG };
    expect(decideNudge(ok)).toEqual({ send: true });
    expect(decideNudge({ ...ok, cohort: 'HOLDOUT' })).toMatchObject({ send: false, status: 'SKIPPED_HOLDOUT' });
    expect(decideNudge({ ...ok, optedOut: true })).toMatchObject({ status: 'SKIPPED_OPTED_OUT' });
    expect(decideNudge({ ...ok, consent: false })).toMatchObject({ status: 'SKIPPED_NO_CONSENT' });
    expect(decideNudge({ ...ok, hasContact: false })).toMatchObject({ status: 'SKIPPED_NO_CONTACT' });
    expect(decideNudge({ ...ok, lastForSignal: ago(3) })).toMatchObject({ status: 'SKIPPED_CAP' });
    expect(decideNudge({ ...ok, lastForSignal: ago(8) })).toEqual({ send: true });
    expect(decideNudge({ ...ok, sentLast30Days: 3 })).toMatchObject({ status: 'SKIPPED_CAP' });
  });
  it('effectiveness: nudged vs holdout resolution within the window, uplift, small cells suppressed, too-recent signals not judged', () => {
    const mk = (cohort: string, sent: number, resolvedDays: number | null, firstDaysAgo = 30) => ({ signal: 'MISSING_CATALOGUE', cohort, sent, firstSeenAt: ago(firstDaysAgo), resolvedAt: resolvedDays === null ? null : new Date(ago(firstDaysAgo).getTime() + resolvedDays * DAY) });
    const rows = [...Array.from({ length: 8 }, () => mk('TREATMENT', 1, 3)), ...Array.from({ length: 2 }, () => mk('TREATMENT', 1, null)), ...Array.from({ length: 5 }, (_, i) => mk('HOLDOUT', 0, i < 2 ? 5 : null)), mk('TREATMENT', 1, null, 3)];
    const e = effectiveness(rows, NOW, DEFAULT_CONFIG);
    expect(e.overall).toEqual({ nudged: { n: 10, resolvedPct: 80, suppressed: false }, holdout: { n: 5, resolvedPct: 40, suppressed: false }, upliftPoints: 40 });
    expect(e.bySignal.find((x) => x.signal === 'UNACCEPTED_INVITES')).toMatchObject({ nudged: { n: 0, resolvedPct: null }, upliftPoints: null });
    expect(effectiveness(rows.slice(10), NOW, DEFAULT_CONFIG).overall.holdout).toMatchObject({ n: 5 });
    expect(effectiveness(rows.slice(0, 3), NOW, DEFAULT_CONFIG).overall.nudged).toEqual({ n: 3, resolvedPct: null, suppressed: true });
  });
  it('every signal has a template text to propose (kiorly.*, purpose MARKETING, AR and EN, only the org name as a variable)', () => {
    for (const k of SIGNALS) {
      expect(TEMPLATE_OF[k]).toMatch(/^kiorly\.provider_success_[a-z]+$/);
      const t = TEMPLATE_TEXT[k];
      expect([k, t.purposes, t.variables]).toEqual([k, ['MARKETING'], { org: 'orgName' }]);
      expect(t.textAr.length).toBeGreaterThan(20); expect(t.textEn).toContain('{org}'); expect(t.textAr).toContain('{org}');
    }
  });
});
