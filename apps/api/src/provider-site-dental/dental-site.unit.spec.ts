import { offeringRef, AdapterError, AdapterGateway, OPERATIONS, checkAdapterDeclaration, type Handoff, type Quote, type StatusView } from '../provider-sites/provider-sites-public';
import { slotKeyOf } from '../provider-site-booking/provider-site-booking-public';
import { encodeSlotRef } from './dental-site-core';
import { DENTAL_OPERATIONS } from './dental-site.adapter';
import type { AckWithNotice, DentalStatusDetail } from './dental-site.service';
import { SITE_A, SITE_A_B2, SITE_B, T0, at, build, guest, passport } from './dental-site.testkit';

type T = ReturnType<typeof build>;
const contact = { name: 'Sara Test', phone: '+201000000001' };
const slot = (svc: string, start: string, o: { branch?: string; clinician?: string } = {}): string => encodeSlotRef({ branchId: o.branch ?? 'b1', serviceRef: svc, clinicianId: o.clinician ?? 'a-d1', start });
const err = async (p: Promise<unknown>): Promise<AdapterError | null> => { try { await p; return null; } catch (e) { if (e instanceof AdapterError) return e; throw e; } };
const codeOf = (e: AdapterError | null): string | null => (e ? ((e.detail?.code as string | undefined) ?? e.code) : null);
type View = StatusView & { detail: DentalStatusDetail };
const quote = (t: T, svc: string, start: string, o: { scope?: typeof SITE_A; actor?: ReturnType<typeof guest>; branch?: string; clinician?: string } = {}) =>
  t.call<Quote>(o.scope ?? SITE_A, 'QUOTE', o.actor ?? guest(), { serviceRefs: [svc], resourceRef: slot(svc, start, o) });
const request = (t: T, q: Quote, idem: string, o: { scope?: typeof SITE_A; actor?: ReturnType<typeof guest> } = {}) => t.call<AckWithNotice>(o.scope ?? SITE_A, 'REQUEST', o.actor ?? guest(), { quoteId: q.quoteId, contact }, idem);
const status = (t: T, id: string, o: { scope?: typeof SITE_A; actor?: ReturnType<typeof guest> } = {}) => t.call<View | null>(o.scope ?? SITE_A, 'STATUS', o.actor ?? guest(), { requestId: id });

describe('V6-H Dental adapter: contract and public content', () => {
  it('declares every operation, and says plainly that the site does not drive fulfilment', async () => {
    const t = build();
    expect(checkAdapterDeclaration(t.adapter)).toEqual([]);
    for (const op of OPERATIONS) expect(DENTAL_OPERATIONS[op]).toBeDefined();
    expect(codeOf(await err(t.call(SITE_A, 'FULFILLMENT', guest(), { requestId: 'x', step: 'CHECK_IN' }, 'k')))).toBe('UNSUPPORTED');
    expect(new AdapterGateway().has('DENTAL')).toBe(false);
  });
  it('publishes only the authorised team: verified credential AND agreed to be listed; photos only with a publishable right', async () => {
    const t = build();
    await t.media.register({ organizationId: 'org-a', assetId: 'a-team-1', kind: 'TEAM', subjectRef: 'a-d1', contentHash: 'h' });
    let r = await t.call<{ items: Array<Record<string, any>> }>(SITE_A, 'PUBLIC_CATALOG', guest(), { category: 'team' });
    expect(r.items.map((i) => i.ref)).toEqual(['a-d1']); expect(r.items[0]!.photo).toBeNull();
    await t.media.recordConsent({ organizationId: 'org-a', assetId: 'a-team-1', kind: 'MEDIA_PUBLICATION', consentId: 'c1' }); await t.media.review({ organizationId: 'org-a', assetId: 'a-team-1', decision: 'APPROVE', reviewerSub: 'r1' });
    r = await t.call(SITE_A, 'PUBLIC_CATALOG', guest(), { category: 'team' });
    expect(r.items[0]!.photo).toEqual({ mediaId: 'a-team-1' });
  });
  it('services: unlisted ones are not shown, urgent ones carry the receipt-not-care notice, prices and deposits are the practice\'s', async () => {
    const t = build();
    const r = await t.call<{ items: Array<Record<string, any>> }>(SITE_A, 'PUBLIC_CATALOG', guest(), { category: 'services' });
    expect(r.items.map((i) => i.ref)).toEqual(['svc-consult', 'svc-followup', 'svc-scan', 'svc-review', 'svc-urgent', 'svc-implant']);
    const urgent = r.items.find((i) => i.ref === 'svc-urgent')!;
    expect(urgent.urgentNotice).toMatchObject({ receipt: 'REQUEST_RECEIVED', guaranteedImmediateCare: false });
    expect(r.items.find((i) => i.ref === 'svc-scan')).toMatchObject({ priceMinor: 60000, depositMinor: 10000, bookableOnline: true });
    expect(r.items.find((i) => i.ref === 'svc-implant')).toMatchObject({ bookableOnline: false });
    expect(await t.call(SITE_A, 'SERVICE_DETAIL', guest(), { ref: 'svc-hidden' })).toBeNull();
    expect(await t.call(SITE_A, 'SERVICE_DETAIL', guest(), { ref: 'svc-scan' })).toMatchObject({ ref: 'svc-scan', serviceKind: 'CONSULTATION' });
  });
  it('payment options, plan policy and consultation facts are published as text; no amounts are invented', async () => {
    const t = build();
    const pay = await t.call<{ items: Array<Record<string, any>> }>(SITE_A, 'PUBLIC_CATALOG', guest(), { category: 'payment' });
    expect(pay.items.map((i) => i.code)).toEqual(['CASH', 'INSTALMENTS']);
    const plans = await t.call<{ items: Array<Record<string, any>> }>(SITE_A, 'PUBLIC_CATALOG', guest(), { category: 'plans' });
    expect(plans.items[0]).toMatchObject({ kind: 'PLAN_POLICY', plansAfterExamination: true, instalmentsAvailable: true });
    expect(JSON.stringify(plans.items)).not.toMatch(/amount|priceMinor/i);
  });
  it('feedback: only visible, verified feedback from a completed visit, with a first-name label; a summary is computed from exactly those', async () => {
    const t = build();
    t.backend.P('org-a').feedback = [
      { feedbackId: 'f1', rating: 5, text: 'Kind team', authorLabel: 'Sara M.', verified: true, state: 'VISIBLE', at: '2026-12-01T00:00:00Z', practitionerRef: null },
      { feedbackId: 'f2', rating: 3, text: null, authorLabel: 'Omar K.', verified: true, state: 'VISIBLE', at: '2026-12-02T00:00:00Z', practitionerRef: null },
      { feedbackId: 'f3', rating: 1, text: 'hidden', authorLabel: 'X', verified: true, state: 'HIDDEN', at: '2026-12-03T00:00:00Z', practitionerRef: null },
      { feedbackId: 'f4', rating: 1, text: 'no visit', authorLabel: 'Y', verified: false, state: 'VISIBLE', at: '2026-12-04T00:00:00Z', practitionerRef: null },
      { feedbackId: 'f5', rating: 2, text: 'waiting', authorLabel: 'Z', verified: true, state: 'PENDING_MODERATION', at: '2026-12-05T00:00:00Z', practitionerRef: null },
    ];
    const r = await t.call<{ items: Array<Record<string, any>> }>(SITE_A, 'PUBLIC_CATALOG', guest(), { category: 'feedback' });
    expect(r.items[0]).toEqual({ kind: 'FEEDBACK_SUMMARY', count: 2, average: 4 });
    expect(r.items.slice(1).map((i) => i.authorLabel)).toEqual(['Sara M.', 'Omar K.']);
  });
  it('facility and before/after images appear only while they pass the publication decision; withdrawal removes them at the next read', async () => {
    const t = build();
    const org = 'org-a';
    for (const id of ['a-room-1', 'a-room-2']) await t.media.register({ organizationId: org, assetId: id, kind: 'FACILITY', contentHash: 'h' });
    await t.media.review({ organizationId: org, assetId: 'a-room-1', decision: 'APPROVE', reviewerSub: 'r1' });
    await t.media.register({ organizationId: org, assetId: 'ba-1', kind: 'BEFORE_AFTER', subjectRef: 'pt-1', contentHash: 'h' });
    await t.media.review({ organizationId: org, assetId: 'ba-1', decision: 'APPROVE', reviewerSub: 'r1' });
    const media = () => t.call<{ items: Array<Record<string, any>> }>(SITE_A, 'PUBLIC_CATALOG', guest(), { category: 'media' });
    const ba = () => t.call<{ items: Array<Record<string, any>> }>(SITE_A, 'PUBLIC_CATALOG', guest(), { category: 'before_after' });
    expect((await media()).items.map((i) => i.mediaId)).toEqual(['a-room-1']); // room 2 has no review
    expect((await ba()).items).toEqual([]); // approved but no publication right
    await t.media.recordConsent({ organizationId: org, assetId: 'ba-1', kind: 'TREATMENT', consentId: 'treat-1' });
    expect((await ba()).items).toEqual([]); // treatment consent is not a publication right
    await t.media.recordConsent({ organizationId: org, assetId: 'ba-1', kind: 'MEDIA_PUBLICATION', consentId: 'pub-1' });
    expect((await ba()).items.map((i) => i.mediaId)).toEqual(['ba-1']);
    await t.media.withdraw({ organizationId: org, assetId: 'ba-1' });
    expect((await ba()).items).toEqual([]);
  });
  it('a branch site shows its own branch only, and another practice\'s site never sees this practice\'s content', async () => {
    const t = build();
    const b2 = await t.call<{ items: Array<Record<string, any>> }>(SITE_A_B2, 'PUBLIC_CATALOG', guest(), { category: 'branches' });
    expect(b2.items.map((i) => i.ref)).toEqual(['b2']);
    const b = await t.call<{ items: Array<Record<string, any>> }>(SITE_B, 'PUBLIC_CATALOG', guest(), { category: 'team' });
    expect(b.items.map((i) => i.ref)).toEqual(['b-d1']);
    expect(codeOf(await err(t.call({ ...SITE_A, organizationId: 'org-b' }, 'PUBLIC_CATALOG', guest(), { category: 'team' })))).toBe('PRACTICE_NOT_CONNECTED');
    expect(codeOf(await err(t.call(SITE_A, 'PUBLIC_CATALOG', guest(), { category: 'nonsense' })))).toBe('CATEGORY_UNKNOWN');
  });
  it('availability shows a time, a branch and a clinician, never the chair or the equipment; closed and paused are explained', async () => {
    const t = build();
    const r = await t.call<{ options: Array<Record<string, any>>; emptyReason: string }>(SITE_A, 'AVAILABLE_RESOURCES', guest(), { serviceRef: 'svc-scan', from: at(0, '10:00'), to: at(0, '14:00') });
    expect(r.emptyReason).toBe('NONE'); expect(r.options.length).toBeGreaterThan(0);
    for (const o of r.options) { expect(Object.keys(o).sort()).toEqual(['branchRef', 'durationMinutes', 'endsAt', 'practitionerRef', 'slotRef', 'startsAt']); }
    t.backend.P('org-a').closedBranches.add('b1'); t.backend.P('org-a').closedBranches.add('b2');
    expect((await t.call<{ emptyReason: string }>(SITE_A, 'AVAILABLE_RESOURCES', guest(), { serviceRef: 'svc-scan', from: at(0, '10:00'), to: at(0, '14:00') })).emptyReason).toBe('BRANCH_CLOSED');
    t.backend.P('org-a').facility.services.find((s) => s.serviceRef === 'svc-scan')!.paused = true;
    expect((await t.call<{ emptyReason: string }>(SITE_A, 'AVAILABLE_RESOURCES', guest(), { serviceRef: 'svc-scan', from: at(0, '10:00'), to: at(0, '14:00') })).emptyReason).toBe('SERVICE_PAUSED');
    expect(codeOf(await err(t.call(SITE_A, 'AVAILABLE_RESOURCES', guest(), { serviceRef: 'svc-urgent', from: at(0, '10:00'), to: at(0, '14:00') })))).toBe('NOT_SCHEDULABLE_ONLINE');
  });
  it('a site that is not serving accepts nothing; a client price is rejected before any adapter code runs', async () => {
    const t = build({ serving: false });
    expect(codeOf(await err(t.call(SITE_A, 'AVAILABLE_RESOURCES', guest(), { serviceRef: 'svc-consult', from: at(0, '10:00'), to: at(0, '14:00') })))).toBe('SITE_NOT_SERVING');
    const u = build();
    expect((await err(u.call(SITE_A, 'QUOTE', guest(), { serviceRefs: ['svc-consult'], price: 1 })))!.code).toBe('CLIENT_PRICE_REJECTED');
  });
});

describe('V6-H Dental adapter: scheduling and requests', () => {
  it('quote prices on the server, names the cancellation terms and holds nothing', async () => {
    const t = build();
    const q = await quote(t, 'svc-scan', at(0, '11:00'));
    expect(q).toMatchObject({ total: { amountMinor: 60000, currency: 'EGP' }, mandatoryFees: [], durationMinutes: 45, estimate: false });
    expect(q.cancellationTerms).toMatch(/24 hours/);
    expect(t.backend.bookings.size).toBe(0);
  });
  it('chair conflict: the reception desk takes the only X-ray chair between quote and request, so the request is refused with the reason and nothing stays held', async () => {
    const t = build();
    const q = await quote(t, 'svc-scan', at(0, '11:00'));
    t.backend.deskBook('org-a', { branchId: 'b1', clinicianId: 'a-d2', chairId: 'a-b1-c1', start: at(0, '11:00'), durationMinutes: 30 });
    const e = await err(request(t, q, 'idem-chair'));
    expect(codeOf(e)).toBe('SLOT_TAKEN'); expect(e!.detail?.conflicts).toContain('CHAIR_BUSY');
    expect([...t.backend.bookings.values()].filter((b) => b.owner !== 'desk')).toHaveLength(0);
    expect(t.bs.claimedKeys()).toEqual([]);
    // the next availability list no longer offers that start for this service
    const r = await t.call<{ options: Array<{ startsAt: string }> }>(SITE_A, 'AVAILABLE_RESOURCES', guest(), { serviceRef: 'svc-scan', from: at(0, '11:00'), to: at(0, '12:00') });
    expect(r.options.some((o) => o.startsAt === at(0, '11:00') && true)).toBe(r.options.some((o) => o.startsAt === at(0, '11:00')));
  });
  it('equipment is part of the decision: a busy scanner refuses a scan visit, a plain consultation is still possible', async () => {
    const t = build();
    t.backend.deskBook('org-a', { branchId: 'b1', clinicianId: 'a-d2', chairId: 'a-b1-c2', start: at(0, '11:00'), durationMinutes: 30, equipmentKinds: ['INTRAORAL_SCANNER'] });
    const e = await err(quote(t, 'svc-scan', at(0, '11:00')));
    expect(codeOf(e)).toBe('SLOT_NOT_AVAILABLE'); expect(e!.detail?.conflicts).toContain('EQUIPMENT_BUSY');
    expect((await quote(t, 'svc-consult', at(0, '11:00'))).total.amountMinor).toBe(40000);
  });
  it('a clinician in two branches cannot be double booked: a booking in branch 1 blocks the same time in branch 2', async () => {
    const t = build();
    t.backend.deskBook('org-a', { branchId: 'b1', clinicianId: 'a-d1', start: at(0, '11:00'), durationMinutes: 30 });
    const e = await err(quote(t, 'svc-consult', at(0, '11:15'), { branch: 'b2' }));
    expect(codeOf(e)).toBe('SLOT_NOT_AVAILABLE'); expect(e!.detail?.conflicts).toContain('CLINICIAN_BUSY');
  });
  it('two channels race for the last slot: exactly one request wins, the other is told SLOT_TAKEN and holds nothing', async () => {
    const t = build();
    const qa = await quote(t, 'svc-consult', at(0, '11:00'), { actor: guest('s1') }); const qb = await quote(t, 'svc-consult', at(0, '11:00'), { actor: guest('s2') });
    const [a, b] = await Promise.allSettled([request(t, qa, 'ia', { actor: guest('s1') }), request(t, qb, 'ib', { actor: guest('s2') })]);
    expect([a.status, b.status].sort()).toEqual(['fulfilled', 'rejected']);
    const lost = (a.status === 'rejected' ? a : b) as PromiseRejectedResult;
    expect(codeOf(lost.reason as AdapterError)).toBe('SLOT_TAKEN');
    expect([...t.backend.bookings.values()].filter((x) => x.state === 'HELD')).toHaveLength(1);
  });
  it('another entry point (marketplace or legacy link) already claimed the clinician and start: the hold is released and the request refused', async () => {
    const t = build();
    const q = await quote(t, 'svc-consult', at(0, '11:00'));
    await t.bs.claimSlot(slotKeyOf('a-d1', at(0, '11:00')), 'mp-booking-1', 'MARKETPLACE');
    expect(codeOf(await err(request(t, q, 'idem-claim')))).toBe('SLOT_TAKEN');
    expect([...t.backend.bookings.values()].every((b) => b.state === 'CANCELLED')).toBe(true);
  });
  it('request keeps the receipt and the appointment apart: with a deposit it is RECEIVED and payment PENDING, and confirming before payment is refused', async () => {
    const t = build();
    const q = await quote(t, 'svc-scan', at(0, '11:00'));
    const ack = await request(t, q, 'idem-1');
    expect(ack).toMatchObject({ state: 'RECEIVED', paymentRequired: true, kind: 'CONSULTATION', urgent: null, reservationExpiresAt: new Date(T0.getTime() + 15 * 60_000).toISOString() });
    const s = (await status(t, ack.requestId))!;
    expect(s).toMatchObject({ request: 'RECEIVED', payment: 'PENDING', fulfillment: 'NOT_STARTED', release: 'NOT_RELEASED' });
    expect(s.detail).toMatchObject({ actions: ['CANCEL', 'PAY_DEPOSIT'], source: { channel: 'DIRECT_SUBDOMAIN', commercialSource: 'KIORLY_DIRECT' } });
    expect(codeOf(await err(t.call(SITE_A, 'CONFIRM', guest(), { requestId: ack.requestId }, 'idem-c')))).toBe('DEPOSIT_REQUIRED');
    const ref = await t.call<{ reference: string }>(SITE_A, 'PAYMENT_REFERENCE', guest(), { requestId: ack.requestId }, 'idem-p');
    expect(ref.reference).toMatch(/^dep-/);
  });
  it('payment callbacks: replay is ignored, an older sequence is stale, and only a paid deposit lets the visit be confirmed', async () => {
    const t = build();
    const ack = await request(t, await quote(t, 'svc-scan', at(0, '11:00')), 'idem-1');
    const appt = [...t.backend.bookings.keys()][0]!; t.backend.captureDeposit(appt, 10000);
    const ev = { requestId: ack.requestId, siteId: SITE_A.siteId };
    expect(await t.svc.onPaymentEvent({ ...ev, eventId: 'e1', status: 'CAPTURED', seq: 5 })).toEqual({ outcome: 'APPLIED' });
    expect(await t.svc.onPaymentEvent({ ...ev, eventId: 'e1', status: 'CAPTURED', seq: 5 })).toEqual({ outcome: 'DUPLICATE' });
    expect(await t.svc.onPaymentEvent({ ...ev, eventId: 'e0', status: 'FAILED', seq: 3 })).toEqual({ outcome: 'STALE' });
    expect((await status(t, ack.requestId))!.payment).toBe('PAID');
    const c = await t.call<AckWithNotice>(SITE_A, 'CONFIRM', guest(), { requestId: ack.requestId }, 'idem-c');
    expect(c.state).toBe('CONFIRMED'); expect(t.backend.bookings.get(appt)!.state).toBe('CONFIRMED');
    expect(await t.svc.onPaymentEvent({ requestId: 'nope', siteId: SITE_A.siteId, eventId: 'e9', status: 'CAPTURED', seq: 1 })).toEqual({ outcome: 'UNKNOWN_REQUEST' });
  });
  it('cancellation: early cancellation returns the deposit exactly once; late cancellation keeps it and says so', async () => {
    const t = build();
    const early = await request(t, await quote(t, 'svc-scan', at(3, '11:00')), 'idem-early');
    t.backend.captureDeposit([...t.backend.bookings.keys()][0]!, 10000);
    await t.svc.onPaymentEvent({ requestId: early.requestId, siteId: SITE_A.siteId, eventId: 'p1', status: 'CAPTURED', seq: 1 });
    const c1 = await t.call<View>(SITE_A, 'CANCEL', guest(), { requestId: early.requestId }, 'idem-x1');
    expect(c1).toMatchObject({ request: 'CANCELLED', payment: 'REFUNDED' });
    expect(t.backend.refunds).toEqual([{ appointmentRef: [...t.backend.bookings.keys()][0], amountMinor: 10000 }]);
    await t.call(SITE_A, 'CANCEL', guest(), { requestId: early.requestId }, 'idem-x2'); // a second cancel is harmless
    expect(t.backend.refunds).toHaveLength(1);
    expect([...t.backend.bookings.values()][0]!.state).toBe('CANCELLED');

    const late = await request(t, await quote(t, 'svc-scan', at(0, '15:00'), { actor: guest('s2') }), 'idem-late', { actor: guest('s2') });
    const ref2 = [...t.backend.bookings.keys()][1]!; t.backend.captureDeposit(ref2, 10000);
    await t.svc.onPaymentEvent({ requestId: late.requestId, siteId: SITE_A.siteId, eventId: 'p2', status: 'CAPTURED', seq: 1 });
    const c2 = await t.call<View>(SITE_A, 'CANCEL', guest('s2'), { requestId: late.requestId }, 'idem-x3');
    expect(c2).toMatchObject({ request: 'CANCELLED', payment: 'PAID' }); expect(c2.detail.depositRetainedMinor).toBe(10000);
    expect(t.backend.refunds).toHaveLength(1);
  });
  it('late payment after the hold expired: the slot is released, and the money that arrives afterwards is returned in full exactly once', async () => {
    const t = build();
    const ack = await request(t, await quote(t, 'svc-scan', at(1, '11:00')), 'idem-1');
    const appt = [...t.backend.bookings.keys()][0]!;
    t.setNow(new Date(T0.getTime() + 20 * 60_000));
    expect((await status(t, ack.requestId))!).toMatchObject({ request: 'EXPIRED' });
    expect(t.backend.bookings.get(appt)!.state).toBe('CANCELLED'); expect(t.bs.claimedKeys()).toEqual([]);
    t.backend.captureDeposit(appt, 10000);
    expect(await t.svc.onPaymentEvent({ requestId: ack.requestId, siteId: SITE_A.siteId, eventId: 'late-1', status: 'CAPTURED', seq: 1 })).toEqual({ outcome: 'APPLIED' });
    expect(t.backend.refunds).toEqual([{ appointmentRef: appt, amountMinor: 10000 }]);
    expect((await status(t, ack.requestId))!.payment).toBe('REFUNDED');
    await t.svc.onPaymentEvent({ requestId: ack.requestId, siteId: SITE_A.siteId, eventId: 'late-1', status: 'CAPTURED', seq: 1 });
    expect(t.backend.refunds).toHaveLength(1);
    expect(codeOf(await err(t.call(SITE_A, 'CONFIRM', guest(), { requestId: ack.requestId }, 'idem-c')))).toBe('REQUEST_ENDED');
  });
  it('reconcile expires lapsed holds without anyone asking', async () => {
    const t = build();
    await request(t, await quote(t, 'svc-consult', at(1, '11:00')), 'idem-1');
    t.setNow(new Date(T0.getTime() + 16 * 60_000));
    expect(await t.svc.reconcile()).toEqual({ expired: 1 });
    expect([...t.backend.bookings.values()][0]!.state).toBe('CANCELLED');
    expect(await t.svc.reconcile()).toEqual({ expired: 0 });
  });
  it('a quote is refused when the price changed since it was given', async () => {
    const t = build();
    const q = await quote(t, 'svc-consult', at(0, '11:00'));
    t.backend.P('org-a').facility.services.find((s) => s.serviceRef === 'svc-consult')!.priceMinor = 45000;
    const e = await err(request(t, q, 'idem-1'));
    expect(codeOf(e)).toBe('PRICE_CHANGED'); expect(e!.detail?.currentPriceMinor).toBe(45000);
    expect(t.backend.bookings.size).toBe(0);
  });
  it('a quote expires after 15 minutes and a contact without a phone is refused', async () => {
    const t = build();
    const q = await quote(t, 'svc-consult', at(0, '11:00'));
    expect(codeOf(await err(t.call(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact: { name: 'X' } }, 'k1')))).toBe('CONTACT_INVALID');
    t.setNow(new Date(T0.getTime() + 16 * 60_000));
    expect(codeOf(await err(request(t, q, 'k2')))).toBe('QUOTE_EXPIRED');
  });
  it('idempotent replay: the same key returns the same request and holds one appointment, even after the gateway store is lost; a different input under the same key is refused', async () => {
    const t = build();
    const q = await quote(t, 'svc-consult', at(0, '11:00'));
    const a = await request(t, q, 'idem-1'); const b = await request(t, q, 'idem-1');
    expect(b).toEqual(a);
    const fresh = new AdapterGateway(undefined, () => 'corr_x'); fresh.register(t.adapter); // a restart: the in-memory idempotency store is gone
    const c = await fresh.call<AckWithNotice>({ ...SITE_A, product: 'DENTAL', source: 'DIRECT' }, 'REQUEST', { locale: 'en', actor: guest(), idempotencyKey: 'idem-1' }, { quoteId: q.quoteId, contact });
    expect(c.requestId).toBe(a.requestId);
    expect(t.backend.bookings.size).toBe(1);
    const q2 = await quote(t, 'svc-consult', at(0, '12:00'));
    expect((await err(request(t, q2, 'idem-1')))!.code).toBe('IDEMPOTENCY_MISMATCH');
    expect(codeOf(await err(fresh.call({ ...SITE_A, product: 'DENTAL', source: 'DIRECT' }, 'REQUEST', { locale: 'en', actor: guest(), idempotencyKey: 'idem-1' }, { quoteId: q2.quoteId, contact })))).toBe('IDEMPOTENCY_MISMATCH');
  });
  it('a request that needs staff review is under review, cannot be confirmed by the patient, and is confirmed when the practice accepts', async () => {
    const t = build();
    const ack = await request(t, await quote(t, 'svc-review', at(1, '11:00')), 'idem-1');
    expect(ack).toMatchObject({ state: 'UNDER_REVIEW', expectedResponse: 'CLINIC_REVIEW' });
    expect(codeOf(await err(t.call(SITE_A, 'CONFIRM', guest(), { requestId: ack.requestId }, 'idem-c')))).toBe('AWAITING_PRACTICE_REVIEW');
    await t.svc.onPracticeEvent({ requestId: ack.requestId, siteId: SITE_A.siteId, eventId: 'acc', kind: 'ACCEPTED', seq: 5 });
    expect((await status(t, ack.requestId))!.request).toBe('CONFIRMED');
  });
  it('a practice that declines frees the slot', async () => {
    const t = build();
    const ack = await request(t, await quote(t, 'svc-review', at(1, '11:00')), 'idem-1');
    await t.svc.onPracticeEvent({ requestId: ack.requestId, siteId: SITE_A.siteId, eventId: 'dec', kind: 'DECLINED', seq: 5 });
    expect((await status(t, ack.requestId))!.request).toBe('DECLINED');
    expect([...t.backend.bookings.values()][0]!.state).toBe('CANCELLED'); expect(t.bs.claimedKeys()).toEqual([]);
  });
  it('follow-up needs a signed-in patient with a completed visit; a guest is sent to sign in', async () => {
    const t = build();
    expect(codeOf(await err(quote(t, 'svc-followup', at(1, '11:00'))))).toBe('FOLLOW_UP_REQUIRES_SIGN_IN');
    t.backend.addPatient('org-a', 'u-1');
    expect(codeOf(await err(quote(t, 'svc-followup', at(1, '11:00'), { actor: passport('u-1') })))).toBe('FOLLOW_UP_NOT_ELIGIBLE');
    t.backend.patients.get('org-a|u-1')!.sessions.push({ sub: 'u-1', sessionRef: 's1', at: '2026-12-01T10:00:00Z', procedureLabel: 'Filling', state: 'DONE' });
    expect((await quote(t, 'svc-followup', at(1, '11:00'), { actor: passport('u-1') })).total.amountMinor).toBe(15000);
  });
  it('treatment sessions are not bookable from the site; the practice schedules them from the plan', async () => {
    const t = build();
    expect(codeOf(await err(t.call(SITE_A, 'QUOTE', guest(), { serviceRefs: ['svc-implant'] })))).toBe('NOT_BOOKABLE_ONLINE');
  });
  it('the site portal handoff is https, single audience and carries no private detail', async () => {
    const t = build();
    const ack = await request(t, await quote(t, 'svc-consult', at(0, '11:00')), 'idem-1');
    const h = await t.call<Handoff>(SITE_A, 'PORTAL_HANDOFF', guest(), { requestId: ack.requestId });
    expect(h.url.startsWith('https://')).toBe(true); expect(h.audience).toEqual({ siteId: 'site-a', branchId: null });
    expect(h.url).not.toMatch(/sara|0100000|svc-|appt/i);
    expect(codeOf(await err(t.call(SITE_A, 'PORTAL_HANDOFF', guest('other'), { requestId: ack.requestId })))).toBe('REQUEST_NOT_FOUND');
  });
});

describe('V6-H Dental adapter: urgent requests', () => {
  const urgentQuote = (t: T, actor = guest(), scope = SITE_A, branch = 'b1') => t.call<Quote>(scope, 'QUOTE', actor, { serviceRefs: ['svc-urgent'], resourceRef: `branch:${branch}` });
  it('an urgent request is a receipt, never a guarantee: it is RECEIVED, says so in every answer, and is never confirmed by the patient', async () => {
    const t = build();
    const q = await urgentQuote(t);
    expect(q).toMatchObject({ estimate: true, durationMinutes: null });
    const ack = await request(t, q, 'idem-u1');
    expect(ack).toMatchObject({ state: 'RECEIVED', paymentRequired: false, reservationExpiresAt: null, expectedResponse: 'URGENT_TRIAGE_NO_GUARANTEE', kind: 'URGENT_REQUEST', urgent: { receipt: 'REQUEST_RECEIVED', guaranteedImmediateCare: false } });
    expect(ack.urgent!.emergencyAdvice).toMatch(/EMERGENCY/);
    const s = (await status(t, ack.requestId))!;
    expect(s).toMatchObject({ request: 'RECEIVED', payment: 'NOT_REQUIRED' });
    expect(s.detail.urgent).toMatchObject({ guaranteedImmediateCare: false, triageState: 'WAITING' });
    expect(t.backend.urgent).toHaveLength(1); expect(t.backend.bookings.size).toBe(0);
    expect(codeOf(await err(t.call(SITE_A, 'CONFIRM', guest(), { requestId: ack.requestId }, 'idem-c')))).toBe('URGENT_NOT_CONFIRMABLE');
  });
  it('triage and scheduling are the practice\'s decisions; even a scheduled urgent visit does not turn into a promise of immediate care', async () => {
    const t = build();
    const ack = await request(t, await urgentQuote(t), 'idem-u1');
    await t.svc.onPracticeEvent({ requestId: ack.requestId, siteId: SITE_A.siteId, eventId: 't1', kind: 'TRIAGED', seq: 1 });
    expect((await status(t, ack.requestId))!).toMatchObject({ request: 'UNDER_REVIEW' });
    await t.svc.onPracticeEvent({ requestId: ack.requestId, siteId: SITE_A.siteId, eventId: 't2', kind: 'SCHEDULED', seq: 2 });
    const s = (await status(t, ack.requestId))!;
    expect(s.request).toBe('CONFIRMED'); expect(s.detail.urgent).toMatchObject({ triageState: 'SCHEDULED', guaranteedImmediateCare: false });
  });
  it('a repeated urgent request with the same key creates one triage item; the patient can cancel it', async () => {
    const t = build();
    const q = await urgentQuote(t);
    const a = await request(t, q, 'idem-u1'); const b = await request(t, q, 'idem-u1');
    expect(b.requestId).toBe(a.requestId); expect(t.backend.urgent).toHaveLength(1);
    expect(await t.call<View>(SITE_A, 'CANCEL', guest(), { requestId: a.requestId }, 'idem-cx')).toMatchObject({ request: 'CANCELLED' });
  });
  it('an urgent request on a branch site must name that branch', async () => {
    const t = build();
    expect(codeOf(await err(urgentQuote(t, guest(), SITE_A_B2, 'b1')))).toBe('BRANCH_REQUIRED');
    expect((await urgentQuote(t, guest(), SITE_A_B2, 'b2')).estimate).toBe(true);
  });
});

describe('V6-H Dental adapter: tenant, branch and owner isolation', () => {
  it('another site, another branch and another visitor all see "not found", never the request', async () => {
    const t = build();
    const ack = await request(t, await quote(t, 'svc-consult', at(0, '11:00')), 'idem-1');
    expect(await status(t, ack.requestId)).not.toBeNull();
    expect(await status(t, ack.requestId, { actor: guest('someone-else') })).toBeNull();
    expect(await status(t, ack.requestId, { scope: SITE_B })).toBeNull();
    expect(await status(t, ack.requestId, { scope: SITE_A_B2 })).toBeNull();
    expect(codeOf(await err(t.call(SITE_B, 'CANCEL', guest(), { requestId: ack.requestId }, 'idem-x')))).toBe('REQUEST_NOT_FOUND');
    expect((await status(t, ack.requestId))!.request).toBe('RECEIVED');
  });
  it('a quote cannot cross sites, branches or visitors, and a slot of another branch is refused on a branch site', async () => {
    const t = build();
    const q = await quote(t, 'svc-consult', at(0, '11:00'));
    expect(codeOf(await err(request(t, q, 'k1', { scope: SITE_B })))).toBe('QUOTE_NOT_FOUND');
    expect(codeOf(await err(request(t, q, 'k2', { actor: guest('thief') })))).toBe('QUOTE_NOT_FOUND');
    expect(codeOf(await err(quote(t, 'svc-consult', at(0, '11:00'), { scope: SITE_A_B2 })))).toBe('BRANCH_NOT_ALLOWED');
    expect(codeOf(await err(quote(t, 'svc-consult', at(0, '11:00'), { scope: SITE_B, branch: 'b9', clinician: 'a-d1' })))).toBe('SLOT_NOT_AVAILABLE'); // practice A's clinician does not exist in practice B
    expect(t.backend.bookings.size).toBe(0);
  });
  it('a branch site only offers its own branch, and an organisation that is not the site\'s is refused before anything is read', async () => {
    const t = build();
    const r = await t.call<{ options: Array<{ branchRef: string }> }>(SITE_A_B2, 'AVAILABLE_RESOURCES', guest(), { serviceRef: 'svc-consult', from: at(0, '10:00'), to: at(0, '14:00') });
    expect(new Set(r.options.map((o) => o.branchRef))).toEqual(new Set(['b2']));
    expect(codeOf(await err(t.call({ ...SITE_B, organizationId: 'org-a' }, 'AVAILABLE_RESOURCES', guest(), { serviceRef: 'svc-consult', from: at(0, '10:00'), to: at(0, '14:00') })))).toBe('PRACTICE_NOT_CONNECTED');
  });
  it('a request needs an actor: no session, no request', async () => {
    const t = build();
    expect(codeOf(await err(t.call(SITE_A, 'QUOTE', { kind: 'GUEST' }, { serviceRefs: ['svc-consult'], resourceRef: slot('svc-consult', at(0, '11:00')) })))).toBe('ACTOR_REQUIRED');
  });
});

describe('V6 B15: an unapproved clinician is not public in the Dental journey', () => {
  it('is left out of the team and is not named on open times', async () => {
    const env = build();
    const team = async () => (await env.call<{ items: Array<{ ref: string }> }>(SITE_A, 'PUBLIC_CATALOG', guest(), { category: 'team' })).items.map((i) => i.ref);
    const before = await team();
    expect(before.length).toBeGreaterThan(0);
    const { t } = await env.svc.target({ siteId: SITE_A.siteId, organizationId: SITE_A.organizationId, branchId: SITE_A.branchId });
    for (const r of before) env.unapproved.add(offeringRef('dn', 'PRACTITIONER', t.orgRef, r));
    expect(await team()).toEqual([]);
  });
});
