import {
  allowedSections, canRefund, canStartPayment, checkSchedule, decodeSlotRef, depositOnCancel, encodeSlotRef, findSlots, ledgerOf, mediaDecision, withdrawalPlan,
  type DBooking, type DChair, type DClinician, type DEquipment, type DentalResources, type MediaAsset, type PaymentRow, type PlanVersion,
} from './dental-site-core';

const NOW = new Date('2026-12-21T10:00:00Z');
const iso = (hhmm: string, day = 0): string => { const [h, m] = hhmm.split(':').map(Number); return new Date(Date.UTC(2026, 11, 21 + day, h, m)).toISOString(); };
const open = [{ start: iso('09:00'), end: iso('17:00') }];
const clin = (id: string, o: Partial<DClinician> = {}): DClinician => ({ id, branchIds: ['b1'], specialties: ['GENERAL'], working: open, absences: [], ...o });
const chair = (id: string, caps: string[] = [], o: Partial<DChair> = {}): DChair => ({ id, branchId: 'b1', capabilities: caps, downtime: [], ...o });
const equip = (id: string, kind = 'SCANNER', o: Partial<DEquipment> = {}): DEquipment => ({ id, branchId: 'b1', kind, downtime: [], ...o });
const bk = (ref: string, o: Partial<DBooking> & { start: string; end: string }): DBooking => ({ appointmentRef: ref, branchId: 'b1', clinicianId: 'd1', chairId: 'c1', equipmentIds: [], ...o });
const world = (o: Partial<DentalResources> = {}): DentalResources => ({ branchId: 'b1', branchOpen: open, clinicians: [clin('d1')], chairs: [chair('c1'), chair('c2')], equipment: [], bookings: [], turnoverMinutes: 10, ...o });
const need = (o: Partial<{ durationMinutes: number; specialty: string | null; chairCapabilities: string[]; equipmentKinds: string[] }> = {}) => ({ durationMinutes: 30, specialty: null, chairCapabilities: [], equipmentKinds: [], ...o });
const q = (start: string, n = need(), o: Record<string, unknown> = {}) => ({ start, need: n, now: NOW, leadMinutes: 30, ...o });
const conflicts = (d: ReturnType<typeof checkSchedule>): string[] => (d.ok ? [] : d.conflicts);

describe('V6-H scheduling: clinician, chair, equipment, duration and branch are one decision', () => {
  it('assigns a clinician, a chair and the equipment together', () => {
    const d = checkSchedule(world({ equipment: [equip('s1')] }), q(iso('11:00'), need({ equipmentKinds: ['SCANNER'] })));
    expect(d).toMatchObject({ ok: true, assignment: { clinicianId: 'd1', chairId: 'c1', equipmentIds: ['s1'] }, end: iso('11:30') });
  });
  it('chair conflict: a busy chair moves the visit to the other chair; with no other chair the slot is refused with CHAIR_BUSY', () => {
    const b = [bk('x1', { start: iso('11:00'), end: iso('11:30'), clinicianId: 'other' })];
    expect(checkSchedule(world({ bookings: b }), q(iso('11:00')))).toMatchObject({ ok: true, assignment: { chairId: 'c2' } });
    expect(conflicts(checkSchedule(world({ bookings: b, chairs: [chair('c1')] }), q(iso('11:00'))))).toContain('CHAIR_BUSY');
  });
  it('the chair needs its turnover time after the previous patient and before the next one', () => {
    const w = world({ chairs: [chair('c1')], bookings: [bk('x1', { start: iso('10:30'), end: iso('11:00'), clinicianId: 'other' })] });
    expect(conflicts(checkSchedule(w, q(iso('11:00'))))).toContain('CHAIR_BUSY');
    expect(checkSchedule(w, q(iso('11:15'))).ok).toBe(true);
    const next = world({ chairs: [chair('c1')], bookings: [bk('x2', { start: iso('11:35'), end: iso('12:00'), clinicianId: 'other' })] });
    expect(conflicts(checkSchedule(next, q(iso('11:00'))))).toContain('CHAIR_BUSY'); // 11:30 + 10 minutes cleaning runs into 11:35
  });
  it('a clinician listed in two branches cannot be double booked across branches', () => {
    const w = world({ clinicians: [clin('d1', { branchIds: ['b1', 'b2'] })], bookings: [bk('x1', { start: iso('11:00'), end: iso('11:30'), branchId: 'b2', chairId: 'b2-c1' })] });
    expect(conflicts(checkSchedule(w, q(iso('11:15'))))).toContain('CLINICIAN_BUSY');
  });
  it('absence, wrong branch, wrong specialty and hours outside the working window each refuse the slot with their own reason', () => {
    expect(conflicts(checkSchedule(world({ clinicians: [clin('d1', { absences: [{ start: iso('11:00'), end: iso('12:00') }] })] }), q(iso('11:15'))))).toContain('CLINICIAN_ABSENT');
    expect(conflicts(checkSchedule(world({ clinicians: [clin('d1', { branchIds: ['b2'] })] }), q(iso('11:00'))))).toContain('CLINICIAN_WRONG_BRANCH');
    expect(conflicts(checkSchedule(world(), q(iso('11:00'), need({ specialty: 'ORTHO' }))))).toContain('CLINICIAN_WRONG_SPECIALTY');
    expect(conflicts(checkSchedule(world({ clinicians: [clin('d1', { working: [{ start: iso('09:00'), end: iso('11:00') }] })] }), q(iso('10:45'))))).toContain('CLINICIAN_NOT_AVAILABLE');
  });
  it('equipment: missing, busy and down are different answers; a free unit is picked by id', () => {
    expect(conflicts(checkSchedule(world(), q(iso('11:00'), need({ equipmentKinds: ['SCANNER'] }))))).toContain('NO_EQUIPMENT');
    const busy = world({ equipment: [equip('s1')], bookings: [bk('x1', { start: iso('11:00'), end: iso('11:30'), clinicianId: 'other', chairId: 'c2', equipmentIds: ['s1'] })] });
    expect(conflicts(checkSchedule(busy, q(iso('11:00'), need({ equipmentKinds: ['SCANNER'] }))))).toContain('EQUIPMENT_BUSY');
    expect(conflicts(checkSchedule(world({ equipment: [equip('s1', 'SCANNER', { downtime: [{ start: iso('10:00'), end: iso('18:00') }] })] }), q(iso('11:00'), need({ equipmentKinds: ['SCANNER'] }))))).toContain('EQUIPMENT_DOWN');
    expect(checkSchedule(world({ equipment: [equip('s1'), equip('s2')], bookings: busy.bookings }), q(iso('11:00'), need({ equipmentKinds: ['SCANNER'] })))).toMatchObject({ ok: true, assignment: { equipmentIds: ['s2'] } });
  });
  it('a chair must have the capability the service needs and must not be in maintenance', () => {
    expect(conflicts(checkSchedule(world({ chairs: [chair('c1')] }), q(iso('11:00'), need({ chairCapabilities: ['XRAY'] }))))).toContain('CHAIR_LACKS_CAPABILITY');
    expect(conflicts(checkSchedule(world({ chairs: [chair('c1', [], { downtime: [{ start: iso('10:00'), end: iso('12:00') }] })] }), q(iso('11:00'))))).toContain('CHAIR_DOWN');
  });
  it('duration decides: a visit that would end after closing, a closed branch and a start inside the lead time are refused', () => {
    expect(conflicts(checkSchedule(world(), q(iso('16:45'))))).toContain('BRANCH_CLOSED');
    expect(conflicts(checkSchedule(world({ branchOpen: [] }), q(iso('11:00'))))).toContain('BRANCH_CLOSED');
    expect(conflicts(checkSchedule(world(), q(iso('10:15'))))).toContain('BELOW_LEAD_TIME');
    expect(checkSchedule(world(), q(iso('16:30'))).ok).toBe(true);
  });
  it('the same booking can be moved onto itself when it is ignored (reschedule)', () => {
    const w = world({ chairs: [chair('c1')], bookings: [bk('mine', { start: iso('11:00'), end: iso('11:30') })] });
    expect(checkSchedule(w, q(iso('11:00'))).ok).toBe(false);
    expect(checkSchedule(w, q(iso('11:00'), need(), { ignoreBookingRef: 'mine' })).ok).toBe(true);
  });
  it('findSlots lists the earliest starts in order, respects the limit and says why nothing is left', () => {
    const r = findSlots(world(), need(), new Date(iso('10:00')), new Date(iso('17:00')), NOW, 30, {}, 4);
    expect(r.options.map((o) => o.start)).toEqual([iso('10:30'), iso('10:45'), iso('11:00'), iso('11:15')]);
    expect(findSlots(world({ branchOpen: [] }), need(), new Date(iso('10:00')), new Date(iso('17:00')), NOW, 30)).toMatchObject({ options: [], emptyReason: 'BRANCH_CLOSED' });
    const full = world({ chairs: [chair('c1')], bookings: [bk('all', { start: iso('09:00'), end: iso('17:00') })] });
    expect(findSlots(full, need(), new Date(iso('10:00')), new Date(iso('12:00')), NOW, 30)).toMatchObject({ options: [], emptyReason: 'NO_AVAILABILITY' });
  });
  it('slot references round-trip and refuse tampering', () => {
    const r = { branchId: 'b1', serviceRef: 'svc-consult', clinicianId: 'd1', start: iso('11:00') };
    expect(decodeSlotRef(encodeSlotRef(r))).toEqual(r);
    expect(decodeSlotRef('ds1.' + Buffer.from('[1,2]').toString('base64url'))).toBeNull();
    expect(decodeSlotRef('nonsense')).toBeNull(); expect(decodeSlotRef(undefined)).toBeNull();
    expect(decodeSlotRef('ds1.' + Buffer.from(JSON.stringify(['b', 's', 'c', 'not-a-date'])).toString('base64url'))).toBeNull();
  });
});

const ver = (version: number, state: PlanVersion['state'], total: number, o: Partial<PlanVersion> = {}): PlanVersion => ({ planId: 'p1', version, state, items: [{ itemId: 'i', label: 'Crown', sessions: 2, sessionsDone: 0, priceMinor: total }], totalMinor: total, currency: 'EGP', proposedAt: iso('09:00'), decidedAt: null, depositRequiredMinor: 10000, ...o });
const pay = (id: string, kind: PaymentRow['kind'], amount: number, o: Partial<PaymentRow> = {}): PaymentRow => ({ paymentId: id, planId: 'p1', kind, amountMinor: amount, status: 'CAPTURED', payerSub: 'u-1', atPlanVersion: 1, instalmentNo: null, dueOn: null, refunds: [], capturedAt: iso('09:00'), ...o });

describe('V6-H plans and money', () => {
  it('a proposal with a deposit: nothing is outstanding yet and the deposit counts as paid', () => {
    const l = ledgerOf('p1', [ver(1, 'PROPOSED', 60000)], [pay('d', 'DEPOSIT', 10000)]);
    expect(l).toMatchObject({ planState: 'PROPOSED', effectiveVersion: null, pendingVersion: 1, paidMinor: 10000, outstandingMinor: 0, refundDueMinor: 0 });
  });
  it('revised plan after deposit: the deposit is credited to the new version, never charged twice, and the balance is recomputed', () => {
    const versions = [ver(1, 'SUPERSEDED', 60000), ver(2, 'ACCEPTED', 90000)];
    const l = ledgerOf('p1', versions, [pay('d', 'DEPOSIT', 10000)]);
    expect(l).toMatchObject({ effectiveVersion: 2, totalMinor: 90000, paidMinor: 10000, outstandingMinor: 80000, depositCreditMinor: 10000, refundDueMinor: 0 });
    // while v2 is only proposed, the deposit stays and a second deposit has no room
    const proposed = [ver(1, 'SUPERSEDED', 60000), ver(2, 'PROPOSED', 90000)];
    const l2 = ledgerOf('p1', proposed, [pay('d', 'DEPOSIT', 10000)]);
    expect(canStartPayment(l2, proposed[1]!, 1)).toEqual({ ok: false, code: 'NOTHING_DUE' });
  });
  it('a revision that costs less than what was paid shows the difference as owed back, not as a negative balance', () => {
    const l = ledgerOf('p1', [ver(1, 'SUPERSEDED', 60000), ver(2, 'ACCEPTED', 5000)], [pay('d', 'DEPOSIT', 10000)]);
    expect(l).toMatchObject({ outstandingMinor: 0, refundDueMinor: 5000 });
  });
  it('a declined proposal owes the deposit back and accepts no further payment', () => {
    const vs = [ver(1, 'DECLINED', 60000)];
    const l = ledgerOf('p1', vs, [pay('d', 'DEPOSIT', 10000)]);
    expect(l).toMatchObject({ planState: 'DECLINED', outstandingMinor: 0, refundDueMinor: 10000 });
    expect(canStartPayment(l, null, 5000)).toEqual({ ok: false, code: 'PLAN_NOT_ACCEPTED' });
  });
  it('an earlier accepted version stays in force while a revision is only proposed', () => {
    const l = ledgerOf('p1', [ver(1, 'ACCEPTED', 60000), ver(2, 'PROPOSED', 90000)], [pay('i1', 'INSTALMENT', 20000, { instalmentNo: 1 })]);
    expect(l).toMatchObject({ planState: 'REVISION_PROPOSED', effectiveVersion: 1, pendingVersion: 2, totalMinor: 60000, outstandingMinor: 40000 });
  });
  it('partial instalment refund: only the refunded part leaves the paid total, the balance grows back, and a refund can never exceed what the payment still holds', () => {
    const p = pay('i1', 'INSTALMENT', 40000, { instalmentNo: 1, refunds: [{ refundId: 'r1', amountMinor: 15000, at: iso('12:00'), reason: 'PARTIAL' }] });
    const l = ledgerOf('p1', [ver(1, 'ACCEPTED', 100000)], [p]);
    expect(l).toMatchObject({ capturedMinor: 40000, refundedMinor: 15000, paidMinor: 25000, outstandingMinor: 75000 });
    expect(l.instalments[0]).toMatchObject({ amountMinor: 40000, refundedMinor: 15000, netMinor: 25000 });
    expect(canRefund(p, 25000)).toEqual({ ok: true });
    expect(canRefund(p, 25001)).toEqual({ ok: false, code: 'REFUND_EXCEEDS_PAID' });
    expect(canRefund(pay('x', 'INSTALMENT', 100, { status: 'PENDING' }), 50)).toEqual({ ok: false, code: 'PAYMENT_NOT_CAPTURED' });
    expect(canRefund(p, 0)).toEqual({ ok: false, code: 'AMOUNT_INVALID' });
  });
  it('pending and failed payments never count as paid; the next due instalment is the earliest pending one', () => {
    const ps = [pay('a', 'INSTALMENT', 30000, { status: 'PENDING', instalmentNo: 2, dueOn: '2027-02-01' }), pay('b', 'INSTALMENT', 30000, { status: 'FAILED', instalmentNo: 1 }), pay('c', 'INSTALMENT', 10000, { instalmentNo: 3, status: 'PENDING', dueOn: '2027-01-01' })];
    const l = ledgerOf('p1', [ver(1, 'ACCEPTED', 100000)], ps);
    expect(l).toMatchObject({ paidMinor: 0, outstandingMinor: 100000, nextDue: { paymentId: 'c', dueOn: '2027-01-01' } });
  });
  it('the amount is bounded by the server figure: no overpayment, no zero, no fractions', () => {
    const l = ledgerOf('p1', [ver(1, 'ACCEPTED', 100000)], [pay('a', 'INSTALMENT', 70000)]);
    expect(canStartPayment(l, null, 30000)).toEqual({ ok: true });
    expect(canStartPayment(l, null, 30001)).toEqual({ ok: false, code: 'OVERPAYMENT' });
    expect(canStartPayment(l, null, 0)).toEqual({ ok: false, code: 'AMOUNT_INVALID' });
    expect(canStartPayment(l, null, 10.5)).toEqual({ ok: false, code: 'AMOUNT_INVALID' });
    const paidUp = ledgerOf('p1', [ver(1, 'ACCEPTED', 100000)], [pay('a', 'INSTALMENT', 100000)]);
    expect(canStartPayment(paidUp, null, 1)).toEqual({ ok: false, code: 'NOTHING_DUE' });
  });
  it('a payer sees money, not clinical content; only the patient sees everything', () => {
    expect([...allowedSections({ kind: 'SELF' })].sort()).toEqual(['appointments', 'consents', 'images', 'ledger', 'plan', 'sessions']);
    expect([...allowedSections({ kind: 'DELEGATE', scopes: ['PAY'] })]).toEqual(['ledger']);
    expect([...allowedSections({ kind: 'DELEGATE', scopes: ['APPOINTMENTS', 'IMAGES'] })].sort()).toEqual(['appointments', 'images']);
    expect(allowedSections({ kind: 'DELEGATE', scopes: [] }).size).toBe(0);
  });
  it('cancellation: the deposit is returned before the cut-off and kept after it', () => {
    const base = { depositPaidMinor: 10000, startsAt: iso('11:00', 3), cutoffHours: 24 };
    expect(depositOnCancel({ ...base, cancelAt: NOW })).toEqual({ refundMinor: 10000, retainedMinor: 0 });
    expect(depositOnCancel({ ...base, cancelAt: new Date(iso('12:00', 2)) })).toEqual({ refundMinor: 0, retainedMinor: 10000 });
    expect(depositOnCancel({ ...base, depositPaidMinor: 0, cancelAt: NOW })).toEqual({ refundMinor: 0, retainedMinor: 0 });
  });
});

const asset = (o: Partial<MediaAsset> = {}): MediaAsset => ({
  assetId: 'm1', organizationId: 'orgA', branchId: null, kind: 'BEFORE_AFTER', subjectRef: 'pt-1', contentHash: 'h1', reviewState: 'APPROVED', reviewedHash: 'h1', reviewedBy: 'rev-1', reviewedAt: iso('09:00'),
  rights: { consentKind: 'MEDIA_PUBLICATION', consentId: 'c-1', grantedAt: iso('08:00'), expiresAt: null, withdrawnAt: null }, derivatives: [], version: 1, ...o,
});
describe('V6-H media publication rights', () => {
  it('a before/after image needs an explicit, current publication right AND an approved review', () => {
    expect(mediaDecision(asset(), NOW)).toEqual({ publishable: true, reasons: [] });
    expect(mediaDecision(asset({ rights: { consentKind: 'NONE', consentId: null, grantedAt: null, expiresAt: null, withdrawnAt: null } }), NOW).reasons).toEqual(['NO_PUBLICATION_RIGHT']);
    expect(mediaDecision(asset({ reviewState: 'PENDING', reviewedHash: null, reviewedBy: null }), NOW).reasons).toContain('REVIEW_NOT_APPROVED');
    expect(mediaDecision(asset({ reviewedBy: null }), NOW).reasons).toContain('REVIEWER_MISSING');
  });
  it('treatment consent is never read as permission to publish', () => {
    const a = asset({ rights: { consentKind: 'TREATMENT', consentId: 'treat-1', grantedAt: iso('08:00'), expiresAt: null, withdrawnAt: null } });
    expect(mediaDecision(a, NOW)).toEqual({ publishable: false, reasons: ['TREATMENT_CONSENT_IS_NOT_PUBLICATION_RIGHT'] });
  });
  it('withdrawn, expired and not-yet-valid rights each block publication; a replaced file needs a fresh review', () => {
    const r = (o: Partial<MediaAsset['rights']>) => asset({ rights: { ...asset().rights, ...o } });
    expect(mediaDecision(r({ withdrawnAt: iso('09:30') }), NOW).reasons).toEqual(['RIGHT_WITHDRAWN']);
    expect(mediaDecision(r({ expiresAt: iso('09:59') }), NOW).reasons).toEqual(['RIGHT_EXPIRED']);
    expect(mediaDecision(r({ grantedAt: iso('11:00') }), NOW).reasons).toEqual(['RIGHT_NOT_YET_VALID']);
    expect(mediaDecision(asset({ contentHash: 'h2' }), NOW).reasons).toEqual(['REVIEW_STALE']);
  });
  it('a room or a piece of equipment shows nobody: it needs only the review; a team photo needs the person\'s own right', () => {
    const room = asset({ kind: 'FACILITY', subjectRef: null, rights: { consentKind: 'NONE', consentId: null, grantedAt: null, expiresAt: null, withdrawnAt: null } });
    expect(mediaDecision(room, NOW).publishable).toBe(true);
    expect(mediaDecision({ ...room, reviewState: 'PENDING', reviewedHash: null }, NOW).publishable).toBe(false);
    expect(mediaDecision(asset({ kind: 'TEAM', rights: room.rights }), NOW).reasons).toEqual(['NO_PUBLICATION_RIGHT']);
  });
  it('withdrawal names the image, every derivative and every cache tag exactly once, in a stable order', () => {
    const a = asset({ derivatives: [{ derivativeId: 'd2', kind: 'WEBP', cacheTags: ['cdn:b', 'cdn:a'] }, { derivativeId: 'd1', kind: 'THUMBNAIL', cacheTags: ['cdn:a'] }] });
    expect(withdrawalPlan(a)).toEqual({ tags: ['cdn:a', 'cdn:b', 'dental-media:m1'], derivativeIds: ['d1', 'd2'] });
  });
});
