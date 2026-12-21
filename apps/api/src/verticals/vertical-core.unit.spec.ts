import {
  acceptability, adherence, answersSha256, checkSlotRequest, checkTick, estimateSha256, familyMay, holdRefOf, outcomeTrend, parseProviderId, providerIdOf, sessionsLeft, slotsByDay, today, validateAnswers,
  type PlanView, type Programme,
} from './vertical-core';

describe('vertical-core (wc-patient)', () => {
  it('provider ids round-trip and refuse forged or mismatched parts', () => {
    const d = { product: 'DENTAL' as const, registrationId: 'pr_d1', orgRef: 'org-1' };
    expect(parseProviderId(providerIdOf(d))).toEqual(d);
    const n = { product: 'NURSE' as const, registrationId: null, orgRef: 'agency-1' };
    expect(parseProviderId(providerIdOf(n))).toEqual(n);
    expect(parseProviderId('vp1.' + Buffer.from(JSON.stringify(['NURSE', 'pr_x', 'a'])).toString('base64url'))).toBeNull(); // Clinic-hosted products have no registration
    expect(parseProviderId('vp1.' + Buffer.from(JSON.stringify(['DENTAL', '', 'a'])).toString('base64url'))).toBeNull(); // Dental always has one
    expect(parseProviderId('vp1.' + Buffer.from(JSON.stringify(['PHARMACY', '', 'a'])).toString('base64url'))).toBeNull();
    expect(parseProviderId('vp1.' + Buffer.from(JSON.stringify(['DENTAL', 'pr', 'bad ref/../x'])).toString('base64url'))).toBeNull();
    expect(parseProviderId('vp1.not-json')).toBeNull();
    expect(parseProviderId(42)).toBeNull();
  });

  it('hold refs are stable for one request key and differ per patient, dependant, slot and key', () => {
    const b = { sub: 's1', dependantId: null, providerId: 'p', serviceRef: 'x', startsAt: '2027-01-01T08:00:00Z', key: 'k1' };
    expect(holdRefOf(b)).toBe(holdRefOf({ ...b }));
    for (const o of [{ sub: 's2' }, { dependantId: 'd1' }, { startsAt: '2027-01-01T09:00:00Z' }, { key: 'k2' }]) expect(holdRefOf({ ...b, ...o })).not.toBe(holdRefOf(b));
    expect(holdRefOf(b)).toMatch(/^kxh_[A-Za-z0-9_-]{40}$/);
  });

  it('slots group by the provider\'s local day, drop past and duplicate times, keep order', () => {
    const now = Date.parse('2027-03-01T10:00:00Z');
    const days = slotsByDay([
      { startsAt: '2027-03-01T22:30:00Z', endsAt: '2027-03-01T23:00:00Z' }, // 00:30 on 2 March in Cairo
      { startsAt: '2027-03-01T09:00:00Z', endsAt: '2027-03-01T09:30:00Z' }, // past
      { startsAt: '2027-03-01T12:00:00Z', endsAt: '2027-03-01T12:30:00Z' },
      { startsAt: '2027-03-01T12:00:00Z', endsAt: '2027-03-01T12:30:00Z' }, // duplicate
      { startsAt: '2027-03-01T13:00:00Z', endsAt: '2027-03-01T13:00:00Z' }, // empty window
    ], 'Africa/Cairo', now);
    expect(days.map((d) => [d.date, d.slots.length])).toEqual([['2027-03-01', 1], ['2027-03-02', 1]]);
  });

  it('slot requests must be real future windows inside the horizon', () => {
    const now = Date.parse('2027-03-01T10:00:00Z');
    expect(checkSlotRequest('2027-03-02T10:00:00Z', '2027-03-02T10:30:00Z', now)).toBe('OK');
    expect(checkSlotRequest('2027-03-01T09:00:00Z', '2027-03-01T09:30:00Z', now)).toBe('SLOT_IN_PAST');
    expect(checkSlotRequest('2027-09-01T09:00:00Z', '2027-09-01T09:30:00Z', now)).toBe('SLOT_TOO_FAR');
    expect(checkSlotRequest('2027-03-02T10:30:00Z', '2027-03-02T10:00:00Z', now)).toBe('SLOT_INVALID');
    expect(checkSlotRequest('2027-03-02T01:00:00Z', '2027-03-02T10:00:00Z', now)).toBe('SLOT_INVALID'); // over 8 hours
    expect(checkSlotRequest('x', 'y', now)).toBe('SLOT_INVALID');
  });

  const plan = (over: Partial<PlanView> = {}): PlanView => {
    const estimate = { currency: 'EGP', totalMinor: 1000, patientShareMinor: 1000, lines: [{ code: 'A', label: 'A', quantity: 1, unitMinor: 1000 }] };
    return { planRef: 'p', version: 1, kind: 'TREATMENT', title: 't', state: 'PRESENTED', phases: [{ phase: 1, title: 'x', items: [{ ref: 'a', label: 'a', sessionsPlanned: 10, sessionsDone: 4, status: 'IN_PROGRESS' }] }], estimate, estimateSha256: estimateSha256(estimate), acceptanceWording: { status: 'APPROVED', text: 'ok' }, ...over };
  };
  it('plans: the estimate digest is canonical (key order does not matter) and acceptance needs a presented plan, matching digest, valid estimate and approved wording', () => {
    const p = plan();
    expect(estimateSha256({ lines: p.estimate.lines, patientShareMinor: 1000, totalMinor: 1000, currency: 'EGP' })).toBe(p.estimateSha256);
    expect(acceptability(p)).toBe('OK');
    expect(acceptability(plan({ state: 'ACCEPTED' }))).toBe('NOT_PRESENTED');
    expect(acceptability({ ...p, estimate: { ...p.estimate, totalMinor: 999 } })).toBe('ESTIMATE_MISMATCH');
    const old = { ...p.estimate, validUntil: '2020-01-01T00:00:00Z' };
    expect(acceptability({ ...p, estimate: old, estimateSha256: estimateSha256(old) })).toBe('ESTIMATE_EXPIRED');
    expect(acceptability(plan({ acceptanceWording: { status: 'DRAFT', text: 'x' } }))).toBe('WORDING_NOT_APPROVED');
    expect(acceptability(plan({ acceptanceWording: undefined }))).toBe('WORDING_NOT_APPROVED');
    expect(sessionsLeft(p)).toEqual({ done: 4, planned: 10, left: 6 });
    expect(sessionsLeft({ phases: [{ phase: 1, title: '', items: [{ ref: 'a', label: '', sessionsPlanned: 2, sessionsDone: 5, status: '' }] }] })).toEqual({ done: 2, planned: 2, left: 0 });
  });

  it('answers are checked field by field against the template; unknown keys are refused; the digest ignores key order', () => {
    const t = { fields: [
      { key: 'n', kind: 'SCALE' as const, label: 'n', min: 0, max: 10, required: true },
      { key: 'c', kind: 'MULTI' as const, label: 'c', options: [{ value: 'a', label: 'a' }, { value: 'b', label: 'b' }] },
      { key: 'd', kind: 'DATE' as const, label: 'd' },
      { key: 'y', kind: 'BOOLEAN' as const, label: 'y' },
    ] };
    expect(validateAnswers(t, { n: 3, c: ['a'] })).toEqual({ ok: true, answers: { n: 3, c: ['a'] } });
    expect(validateAnswers(t, {})).toMatchObject({ ok: false, field: 'n', reason: 'REQUIRED' });
    expect(validateAnswers(t, { n: 11 })).toMatchObject({ reason: 'RANGE' });
    expect(validateAnswers(t, { n: 2.5 })).toMatchObject({ reason: 'RANGE' });
    expect(validateAnswers(t, { n: '3' })).toMatchObject({ reason: 'TYPE' });
    expect(validateAnswers(t, { n: 3, c: ['z'] })).toMatchObject({ reason: 'OPTION' });
    expect(validateAnswers(t, { n: 3, d: '2027-13-40' })).toMatchObject({ reason: 'TYPE' });
    expect(validateAnswers(t, { n: 3, extra: 1 })).toMatchObject({ field: 'extra', reason: 'UNKNOWN' });
    expect(validateAnswers(t, [])).toMatchObject({ ok: false });
    expect(answersSha256({ a: 1, b: 'x' })).toBe(answersSha256({ b: 'x', a: 1 }));
  });

  it('outcome trend: oldest first, change since the first score, lower is better for pain', () => {
    expect(outcomeTrend([{ at: '2027-02-10', score: 5, max: 20 }, { at: '2027-01-01', score: 14, max: 20 }])).toEqual({ points: [{ at: '2027-01-01', score: 14, max: 20 }, { at: '2027-02-10', score: 5, max: 20 }], change: -9, improved: true });
    expect(outcomeTrend([{ at: '2027-01-01', score: 3, max: 10 }, { at: '2027-01-08', score: 6, max: 10 }], false).improved).toBe(true);
    expect(outcomeTrend([{ at: '2027-01-01', score: 3, max: 10 }]).change).toBeNull();
  });

  const prog = (log: Programme['log'] = []): Programme => ({ programmeRef: 'h', title: 'h', startsOn: '2027-03-01', endsOn: '2027-03-31', timezone: 'Africa/Cairo', log, exercises: [
    { ref: 'a', name: 'A', sets: 2, reps: 10, perDay: 2, days: [0, 1, 2, 3, 4, 5, 6] },
    { ref: 'w', name: 'Walk', sets: 1, perDay: 1, days: [1] }, // Mondays only
  ] });
  it('home exercises: today\'s list, ticks only for today or yesterday, never above the daily rounds, adherence over 7 days', () => {
    // 2027-03-08 is a Monday
    expect(today(prog(), '2027-03-08').map((x) => [x.exercise.ref, x.due, x.done])).toEqual([['a', 2, 0], ['w', 1, 0]]);
    expect(today(prog(), '2027-03-09').map((x) => x.exercise.ref)).toEqual(['a']);
    expect(today(prog(), '2027-02-28')).toEqual([]); // before the programme
    const p = prog([{ date: '2027-03-08', exerciseRef: 'a', done: 1 }]);
    expect(checkTick(p, { date: '2027-03-08', exerciseRef: 'a', done: 1 }, '2027-03-08')).toBe('OK');
    expect(checkTick(p, { date: '2027-03-08', exerciseRef: 'a', done: 2 }, '2027-03-08')).toBe('TOO_MANY');
    expect(checkTick(p, { date: '2027-03-07', exerciseRef: 'a', done: 1 }, '2027-03-08')).toBe('OK'); // yesterday
    expect(checkTick(p, { date: '2027-03-06', exerciseRef: 'a', done: 1 }, '2027-03-08')).toBe('DATE_NOT_ALLOWED');
    expect(checkTick(p, { date: '2027-03-09', exerciseRef: 'w', done: 1 }, '2027-03-09')).toBe('NOT_DUE');
    expect(checkTick(p, { date: '2027-03-08', exerciseRef: 'a', done: 0 }, '2027-03-08')).toBe('TOO_MANY');
    const a = adherence(prog([{ date: '2027-03-08', exerciseRef: 'a', done: 2 }, { date: '2027-03-08', exerciseRef: 'w', done: 1 }, { date: '2027-03-07', exerciseRef: 'a', done: 1 }]), '2027-03-08');
    // 7 days 2-8 March: 'a' due 2 x 7 = 14, 'w' due once (8 March) = 15; done 2 + 1 + 1 = 4
    expect(a).toMatchObject({ due: 15, done: 4, rate: 27 });
    expect(a.byDay).toHaveLength(7);
    expect(adherence(prog(), '2027-02-20').rate).toBeNull(); // nothing due yet
  });

  it('family access only while the owner\'s grant is active, unexpired and for that member; paying needs VIEW_AND_PAY', () => {
    const g = { ownerSub: 'o', memberSub: 'm', scope: 'VIEW' as const, status: 'ACTIVE' as const, expiresAt: new Date(Date.now() + 86_400_000) };
    expect(familyMay(g, 'm', 'VIEW')).toBe(true);
    expect(familyMay(g, 'm', 'PAY')).toBe(false);
    expect(familyMay({ ...g, scope: 'VIEW_AND_PAY' }, 'm', 'PAY')).toBe(true);
    expect(familyMay(g, 'x', 'VIEW')).toBe(false);
    expect(familyMay({ ...g, status: 'PENDING' }, 'm', 'VIEW')).toBe(false);
    expect(familyMay({ ...g, status: 'REVOKED' }, 'm', 'VIEW')).toBe(false);
    expect(familyMay({ ...g, expiresAt: new Date(Date.now() - 1) }, 'm', 'VIEW')).toBe(false);
    expect(familyMay(null, 'm', 'VIEW')).toBe(false);
  });
});
