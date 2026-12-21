import type { PlanVersion } from './dental-site-core';
import { PrivateError } from './dental-private.service';
import { SITE_A, SITE_A_B2, SITE_B, T0, at, build } from './dental-site.testkit';

type T = ReturnType<typeof build>;
const ORG = 'org-a';
const plan = (version: number, state: PlanVersion['state'], total: number, o: Partial<PlanVersion> = {}): PlanVersion => ({ planId: 'plan-1', version, state, items: [{ itemId: `i${version}`, label: 'Crown #16', sessions: 2, sessionsDone: 0, priceMinor: total }], totalMinor: total, currency: 'EGP', proposedAt: T0.toISOString(), decidedAt: null, depositRequiredMinor: 10000, ...o });
const codeOf = async (p: Promise<unknown>): Promise<string | null> => { try { await p; return null; } catch (e) { if (e instanceof PrivateError) return (e.detail?.code as string | undefined) ?? e.code; throw e; } };
const patient = (t: T, sub: string, plans: PlanVersion[] = [plan(1, 'PROPOSED', 60000)]) => t.backend.addPatient(ORG, sub, { plans });
const lastPayment = (t: T, sub: string) => t.backend.patients.get(`${ORG}|${sub}`)!.payments.at(-1)!;

describe('V6-H private experience: plan, money and who may see what', () => {
  it('the patient sees authorised plan versions, sessions, the next appointment, consents, approved images, instalments, paid and outstanding totals', async () => {
    const t = build(); const d = patient(t, 'u-1', [plan(1, 'ACCEPTED', 100000)]);
    d.payments.push({ paymentId: 'p1', planId: 'plan-1', kind: 'INSTALMENT', amountMinor: 40000, status: 'CAPTURED', payerSub: 'u-1', atPlanVersion: 1, instalmentNo: 1, dueOn: null, refunds: [], capturedAt: T0.toISOString() });
    d.sessions.push({ sub: 'u-1', sessionRef: 's1', at: at(-3, '10:00'), procedureLabel: 'Crown prep', state: 'DONE' });
    d.consents.push({ consentId: 'c1', kind: 'TREATMENT', planId: 'plan-1', grantedAt: at(-3, '09:00'), withdrawnAt: null });
    d.images.push({ assetId: 'img-1', kind: 'BEFORE_AFTER', takenAt: at(-3, '09:30'), approvedForPatient: true }, { assetId: 'img-2', kind: 'BEFORE_AFTER', takenAt: at(-3, '09:31'), approvedForPatient: false });
    const ref = t.backend.deskBook(ORG, { branchId: 'b1', clinicianId: 'a-d1', start: at(2, '11:00'), durationMinutes: 30 }); t.backend.bookings.get(ref)!.owner = 'p:u-1';
    const o = await t.priv.overview(SITE_A, { sub: 'u-1' });
    expect(o.actor).toBe('SELF'); expect(o.sections.sort()).toEqual(['appointments', 'consents', 'images', 'ledger', 'plan', 'sessions']);
    expect(o.plans![0]!.versions[0]).toMatchObject({ version: 1, state: 'ACCEPTED', totalMinor: 100000, items: [{ label: 'Crown #16' }] });
    expect(o.ledgers![0]).toMatchObject({ totalMinor: 100000, paidMinor: 40000, outstandingMinor: 60000 });
    expect(o.nextAppointment).toMatchObject({ appointmentRef: ref, start: at(2, '11:00') });
    expect(o.sessions).toHaveLength(1); expect(o.consents).toHaveLength(1);
    expect(o.images!.map((i) => i.assetId)).toEqual(['img-1']); // only what the practice approved for the patient
    expect(o.unavailable).toEqual([]);
  });
  it('revised plan after a deposit: the deposit is kept and credited, a second deposit is refused, and the balance follows the accepted version', async () => {
    const t = build(); patient(t, 'u-1');
    const dep = await t.priv.pay(SITE_A, { sub: 'u-1' }, { planId: 'plan-1', amountMinor: 10000, key: 'k-dep' });
    expect(dep.status).toBe('PENDING'); t.backend.capturePayment(ORG, 'u-1', dep.paymentId);
    t.backend.revisePlan(ORG, 'u-1', 'plan-1', [{ itemId: 'n1', label: 'Crown #16', sessions: 2, sessionsDone: 0, priceMinor: 70000 }, { itemId: 'n2', label: 'Filling #17', sessions: 1, sessionsDone: 0, priceMinor: 20000 }], 10000);
    let o = await t.priv.overview(SITE_A, { sub: 'u-1' });
    expect(o.ledgers![0]).toMatchObject({ planState: 'PROPOSED', pendingVersion: 2, paidMinor: 10000, outstandingMinor: 0 });
    expect(await codeOf(t.priv.pay(SITE_A, { sub: 'u-1' }, { planId: 'plan-1', amountMinor: 10000, key: 'k-dep2' }))).toBe('NOTHING_DUE');
    const acc = await t.priv.decidePlan(SITE_A, { sub: 'u-1' }, { planId: 'plan-1', version: 2, decision: 'ACCEPT', key: 'k-acc' });
    expect(acc.ledger).toMatchObject({ effectiveVersion: 2, totalMinor: 90000, paidMinor: 10000, outstandingMinor: 80000, depositCreditMinor: 10000, refundDueMinor: 0 });
    o = await t.priv.overview(SITE_A, { sub: 'u-1' });
    expect(o.plans![0]!.versions.map((v) => [v.version, v.state])).toEqual([[1, 'SUPERSEDED'], [2, 'ACCEPTED']]);
  });
  it('a declined proposal: nothing more can be charged and the deposit already paid shows as owed back', async () => {
    const t = build(); patient(t, 'u-2');
    const dep = await t.priv.pay(SITE_A, { sub: 'u-2' }, { planId: 'plan-1', amountMinor: 10000, key: 'k1' }); t.backend.capturePayment(ORG, 'u-2', dep.paymentId);
    const d = await t.priv.decidePlan(SITE_A, { sub: 'u-2' }, { planId: 'plan-1', version: 1, decision: 'DECLINE', key: 'k2' });
    expect(d.plan.state).toBe('DECLINED'); expect(d.ledger).toMatchObject({ planState: 'DECLINED', outstandingMinor: 0, refundDueMinor: 10000 });
    expect(await codeOf(t.priv.pay(SITE_A, { sub: 'u-2' }, { planId: 'plan-1', amountMinor: 5000, key: 'k3' }))).toBe('PLAN_NOT_ACCEPTED');
    await expect(t.priv.decidePlan(SITE_A, { sub: 'u-2' }, { planId: 'plan-1', version: 1, decision: 'ACCEPT', key: 'k4' })).rejects.toThrow(/only a proposal/); // only a proposal can be decided
  });
  it('partial instalment refund: the paid total drops by the refunded part only, the balance grows back, and the instalment keeps both figures', async () => {
    const t = build(); patient(t, 'u-3', [plan(1, 'ACCEPTED', 100000)]);
    const p1 = await t.priv.pay(SITE_A, { sub: 'u-3' }, { planId: 'plan-1', amountMinor: 40000, key: 'i1' }); t.backend.capturePayment(ORG, 'u-3', p1.paymentId);
    expect(p1.ledger.outstandingMinor).toBe(100000); // not captured yet at the moment of the call: pending money never counts
    t.backend.refundPayment(ORG, 'u-3', p1.paymentId, 15000);
    expect(() => t.backend.refundPayment(ORG, 'u-3', p1.paymentId, 25001)).toThrow(/exceeds/);
    const o = await t.priv.overview(SITE_A, { sub: 'u-3' });
    expect(o.ledgers![0]).toMatchObject({ capturedMinor: 40000, refundedMinor: 15000, paidMinor: 25000, outstandingMinor: 75000 });
    expect(o.ledgers![0]!.instalments[0]).toMatchObject({ amountMinor: 40000, refundedMinor: 15000, netMinor: 25000, instalmentNo: 1 });
    expect(await codeOf(t.priv.pay(SITE_A, { sub: 'u-3' }, { planId: 'plan-1', amountMinor: 75001, key: 'i2' }))).toBe('OVERPAYMENT');
    expect((await t.priv.pay(SITE_A, { sub: 'u-3' }, { planId: 'plan-1', amountMinor: 75000, key: 'i3' })).status).toBe('PENDING');
  });
  it('paying twice with the same key charges once', async () => {
    const t = build(); patient(t, 'u-1', [plan(1, 'ACCEPTED', 100000)]);
    const a = await t.priv.pay(SITE_A, { sub: 'u-1' }, { planId: 'plan-1', amountMinor: 20000, key: 'same' }); const b = await t.priv.pay(SITE_A, { sub: 'u-1' }, { planId: 'plan-1', amountMinor: 20000, key: 'same' });
    expect(b.paymentId).toBe(a.paymentId); expect(t.backend.patients.get(`${ORG}|u-1`)!.payments).toHaveLength(1);
  });
  it('delegated payment: a payer with the PAY scope pays and sees money only; the payer never sees the plan items, images, consents or appointments and never decides the plan', async () => {
    const t = build(); const d = patient(t, 'u-4', [plan(1, 'ACCEPTED', 100000)]);
    d.consents.push({ consentId: 'c1', kind: 'TREATMENT', planId: 'plan-1', grantedAt: at(-3, '09:00'), withdrawnAt: null });
    d.images.push({ assetId: 'img-1', kind: 'BEFORE_AFTER', takenAt: at(-3, '09:30'), approvedForPatient: true });
    d.grants.set('u-payer', { scopes: ['PAY'], expiresAt: at(30, '00:00') });
    const c = { sub: 'u-payer', onBehalfOfSub: 'u-4' };
    const o = await t.priv.overview(SITE_A, c);
    expect(o).toMatchObject({ actor: 'DELEGATE', sections: ['ledger'] });
    expect(o.ledgers![0]).toMatchObject({ outstandingMinor: 100000 });
    for (const k of ['plans', 'images', 'consents', 'appointments', 'sessions', 'nextAppointment'] as const) expect(o[k]).toBeUndefined();
    const paid = await t.priv.pay(SITE_A, c, { planId: 'plan-1', amountMinor: 30000, key: 'dp1' });
    expect(lastPayment(t, 'u-4').payerSub).toBe('u-payer'); expect(paid.paymentId).toBe(lastPayment(t, 'u-4').paymentId);
    expect(await codeOf(t.priv.decidePlan(SITE_A, c, { planId: 'plan-1', version: 1, decision: 'ACCEPT', key: 'x' }))).toBe('SELF_ONLY');
  });
  it('delegation is checked on every call: no grant, a different scope, an expired grant and a revoked one all stop the caller', async () => {
    const t = build(); const d = patient(t, 'u-4', [plan(1, 'ACCEPTED', 100000)]);
    const c = { sub: 'u-friend', onBehalfOfSub: 'u-4' };
    expect(await codeOf(t.priv.overview(SITE_A, c))).toBe('FORBIDDEN');
    d.grants.set('u-friend', { scopes: ['APPOINTMENTS'], expiresAt: null });
    expect(await codeOf(t.priv.pay(SITE_A, c, { planId: 'plan-1', amountMinor: 1000, key: 'k' }))).toBe('FORBIDDEN');
    expect((await t.priv.overview(SITE_A, c)).sections).toEqual(['appointments']);
    d.grants.set('u-friend', { scopes: ['PAY'], expiresAt: at(0, '09:00') });
    expect(await codeOf(t.priv.overview(SITE_A, c))).toBe('GRANT_EXPIRED');
    d.grants.delete('u-friend');
    expect(await codeOf(t.priv.overview(SITE_A, c))).toBe('FORBIDDEN');
    expect(t.backend.patients.get(`${ORG}|u-4`)!.payments).toHaveLength(0);
  });
  it('tenant isolation: a patient of one practice is unknown at another practice\'s site, and branch sites show only their own branch\'s appointments', async () => {
    const t = build(); patient(t, 'u-1', [plan(1, 'ACCEPTED', 100000)]);
    expect(await codeOf(t.priv.overview(SITE_B, { sub: 'u-1' }))).toBe('NOT_LINKED');
    expect(await codeOf(t.priv.pay(SITE_B, { sub: 'u-1' }, { planId: 'plan-1', amountMinor: 1000, key: 'k' }))).toBe('NOT_LINKED');
    expect(await codeOf(t.priv.overview({ ...SITE_B, organizationId: 'org-zzz' }, { sub: 'u-1' }))).toBe('PRACTICE_NOT_CONNECTED');
    const r1 = t.backend.deskBook(ORG, { branchId: 'b1', clinicianId: 'a-d1', start: at(2, '11:00'), durationMinutes: 30 }); t.backend.bookings.get(r1)!.owner = 'p:u-1';
    const r2 = t.backend.deskBook(ORG, { branchId: 'b2', clinicianId: 'a-d1', start: at(3, '11:00'), durationMinutes: 30 }); t.backend.bookings.get(r2)!.owner = 'p:u-1';
    expect((await t.priv.overview(SITE_A, { sub: 'u-1' })).appointments!.map((a) => a.appointmentRef)).toEqual([r1, r2]);
    expect((await t.priv.overview(SITE_A_B2, { sub: 'u-1' })).appointments!.map((a) => a.appointmentRef)).toEqual([r2]);
  });
  it('plan lookups are scoped to the patient: another patient\'s plan id is "not found"', async () => {
    const t = build(); patient(t, 'u-1', [plan(1, 'ACCEPTED', 100000)]); t.backend.addPatient(ORG, 'u-9', { plans: [] });
    expect(await codeOf(t.priv.pay(SITE_A, { sub: 'u-9' }, { planId: 'plan-1', amountMinor: 1000, key: 'k' }))).toBe('PLAN_NOT_FOUND');
    expect(await codeOf(t.priv.decidePlan(SITE_A, { sub: 'u-9' }, { planId: 'plan-1', version: 1, decision: 'ACCEPT', key: 'k' }))).toBe('PLAN_NOT_FOUND');
  });
});
