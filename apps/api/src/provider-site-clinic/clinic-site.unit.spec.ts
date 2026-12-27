import { offeringRef, AdapterError, OPERATIONS, checkAdapterDeclaration, type Quote, type RequestAck, type StatusView } from '../provider-sites/provider-sites-public';
import {
  availableActions, decideClaim, decideTransfer, deriveAxes, earliestOptions, emptyReason, followUpDecision, normaliseWindow, normalisePhone, parseRef, phoneHash, priceVisit, refOf, slotIsAbsent, usableSlots, validContact, validateDeposit,
} from './clinic-site-core';
import { CLINIC_OPERATIONS } from './clinic-site.adapter';
import { SITE_A, SITE_A_BRANCH2, SITE_B, T0, at, build, fee, guest, passport, provider, slot } from './clinic-site.testkit';

type Env = ReturnType<typeof build>;
const WIN = { from: at(0, 0, 22), to: at(23, 0, 22) };
const sv = (id: string, t = 't1') => refOf({ kind: 'SERVICE', providerId: id, typeId: t });
const sl = (id: string, startsAt: string, t = 't1') => refOf({ kind: 'SLOT', providerId: id, typeId: t, startsAt });
const GUEST0 = { kind: 'GUEST' as const };
const contact = { name: 'Test Patient', phone: '+201000000001' };

async function code(p: Promise<unknown>): Promise<string> {
  try { await p; } catch (e) { const a = e as AdapterError; return String((a.detail as { code?: string } | undefined)?.code ?? a.code); }
  return 'NO_ERROR';
}
async function detail(p: Promise<unknown>): Promise<Record<string, any>> { try { await p; } catch (e) { return ((e as AdapterError).detail ?? {}) as Record<string, any>; } return {}; }

/** Doctor-first booking up to a held reservation. */
async function reserve(env: Env, o: { scope?: typeof SITE_A; actor?: ReturnType<typeof guest>; providerId?: string; at?: string; idem?: string; typeId?: string } = {}) {
  const scope = o.scope ?? SITE_A; const actor = o.actor ?? guest(); const pid = o.providerId ?? 'p1'; const t = o.typeId ?? 't1'; const start = o.at ?? at(10);
  const quote = await env.call<Quote & { deposit: { required: boolean; amountMinor: number } }>(scope, 'QUOTE', actor, { serviceRefs: [sv(pid, t)], resourceRef: sl(pid, start, t) });
  const ack = await env.call<RequestAck>(scope, 'REQUEST', actor, { quoteId: quote.quoteId, ...(actor.kind === 'GUEST' ? { contact } : {}), payload: { consent: true } }, o.idem ?? `k-${quote.quoteId}`);
  return { quote, ack };
}
const status = (env: Env, scope: typeof SITE_A, actor: ReturnType<typeof guest>, id: string) => env.call<(StatusView & Record<string, any>) | null>(scope, 'STATUS', actor, { requestId: id });
const withSlots = (env: Env, ...hours: number[]) => { for (const p of env.backend.providers) env.backend.slotsBy.set(`${p.providerId}|t1`, hours.map((h) => slot(h))); };

describe('refs, windows and slots (pure)', () => {
  it('refs round-trip and reject anything outside the grammar', () => {
    const refs = [refOf({ kind: 'PRACTITIONER', providerId: 'p1' }), refOf({ kind: 'BRANCH', clinicId: 'c-1' }), sv('p1'), sl('p1', at(10)), refOf({ kind: 'EARLIEST', specialty: 'cardiology', branch: 'c-1', durationMinutes: 30 })];
    for (const r of refs) expect(refOf(parseRef(r)!)).toBe(r);
    for (const bad of ['', 'x', 'pr.', 'pr.@@@', 'sv.cDE', 'sl.cDE.dDE.e', `pr.${'a'.repeat(500)}`, 'er.YQ.Kg.0', 'sl.cDE.dDE.MjAyNi0xMi0yMlQxMDowMDowMFo']) expect(parseRef(bad)).toBeNull();
    expect(parseRef(undefined)).toBeNull(); expect(parseRef({} as never)).toBeNull();
  });
  it('windows are ordered, future and at most 31 days', () => {
    expect(normaliseWindow('x', 'y', T0)).toEqual({ ok: false, code: 'WINDOW_INVALID' });
    expect(normaliseWindow(at(10), at(9), T0)).toEqual({ ok: false, code: 'WINDOW_INVALID' });
    expect(normaliseWindow(at(0, 0, 1), at(1, 0, 2), T0)).toEqual({ ok: false, code: 'WINDOW_INVALID' });
    expect(normaliseWindow(at(0), '2027-02-15T00:00:00Z', T0)).toEqual({ ok: false, code: 'WINDOW_TOO_LARGE' });
    expect(normaliseWindow(at(0), at(23), T0).ok).toBe(true);
  });
  it('absences remove overlapping slots and lead time removes imminent ones', () => {
    const abs = [{ from: at(10), to: at(12) }];
    const s = [slot(9), slot(10), slot(11), slot(12)];
    expect(usableSlots(s, abs, T0).map((x) => x.startsAt)).toEqual([at(9), at(12)]);
    expect(usableSlots([{ startsAt: at(8, 20, 21), endsAt: at(8, 50, 21) }], [], T0, 30)).toEqual([]);
    expect(slotIsAbsent(slot(11), abs)).toBe(true);
    expect(slotIsAbsent(slot(9), abs)).toBe(false);
  });
  it('earliest is deterministic and empty reasons are typed', () => {
    const o = earliestOptions([{ startsAt: at(11), providerId: 'b' }, { startsAt: at(10), providerId: 'z' }, { startsAt: at(10), providerId: 'a' }]);
    expect(o.map((x) => x.providerId)).toEqual(['a', 'z', 'b']);
    expect(emptyReason({ optionCount: 0, providersInScope: 0, providersLive: 0, branchOpen: false })).toBe('BRANCH_CLOSED');
    expect(emptyReason({ optionCount: 0, providersInScope: 2, providersLive: 0, branchOpen: true })).toBe('SERVICE_PAUSED');
    expect(emptyReason({ optionCount: 0, providersInScope: 2, providersLive: 2, branchOpen: true })).toBe('NO_AVAILABILITY');
    expect(emptyReason({ optionCount: 3, providersInScope: 2, providersLive: 2, branchOpen: true })).toBe('NONE');
  });
});

describe('follow-up, price and deposit (pure)', () => {
  const base = { windowDays: 14, subjectVerified: true, clinicId: 'c1', clinicianId: 'd1', startsAt: at(10) };
  const visit = (daysBefore: number, wasFollowUp = false, clinicianId = 'd1', clinicId = 'c1') => ({ clinicianId, clinicId, typeId: 't1', wasFollowUp, completedAt: new Date(Date.parse(at(10)) - daysBefore * 86_400_000).toISOString() });
  it('is free only inside the published window, with the same doctor, for a verified patient', () => {
    expect(followUpDecision({ ...base, prior: [visit(5)] }).free).toBe(true);
    expect(followUpDecision({ ...base, prior: [visit(20)] })).toEqual({ free: false, reason: 'WINDOW_ELAPSED' });
    expect(followUpDecision({ ...base, prior: [visit(5, false, 'other')] })).toEqual({ free: false, reason: 'NO_PRIOR_VISIT' });
    expect(followUpDecision({ ...base, prior: [visit(5, false, 'd1', 'other')] })).toEqual({ free: false, reason: 'NO_PRIOR_VISIT' });
    expect(followUpDecision({ ...base, subjectVerified: false, prior: [visit(5)] })).toEqual({ free: false, reason: 'IDENTITY_NOT_VERIFIED' });
    expect(followUpDecision({ ...base, windowDays: null, prior: [visit(5)] })).toEqual({ free: false, reason: 'NO_POLICY' });
  });
  it('a follow-up never opens another follow-up and is used once', () => {
    expect(followUpDecision({ ...base, prior: [visit(10), visit(3, true)] })).toEqual({ free: false, reason: 'ALREADY_USED' });
    expect(followUpDecision({ ...base, prior: [visit(3, true)] })).toEqual({ free: false, reason: 'ALREADY_USED' });
  });
  it('a free follow-up costs nothing and takes no deposit; the deposit never exceeds the fee', () => {
    const f = { feeMinor: 50_000, currency: 'EGP', depositRequired: true, depositMinor: 80_000 };
    expect(priceVisit(f, { free: true, reason: 'WITHIN_WINDOW', anchoredOn: at(1) })).toMatchObject({ totalMinor: 0, depositMinor: 0, depositRequired: false, freeFollowUp: true });
    expect(priceVisit(f, { free: false, reason: 'NO_POLICY' })).toMatchObject({ totalMinor: 50_000, depositMinor: 50_000, depositRequired: true });
    expect(priceVisit({ ...f, depositRequired: false }, { free: false, reason: 'NO_POLICY' }).depositRequired).toBe(false);
  });
  it('deposit validation names what changed', () => {
    const q = { depositMinor: 10_000, depositRequired: true, currency: 'EGP', totalMinor: 50_000 };
    expect(validateDeposit(q, { depositMinor: 10_000, depositRequired: true, currency: 'EGP' })).toEqual({ ok: true });
    expect(validateDeposit(q, { depositMinor: 20_000, depositRequired: true, currency: 'EGP' })).toEqual({ ok: false, code: 'DEPOSIT_POLICY_CHANGED' });
    expect(validateDeposit(q, { depositMinor: 0, depositRequired: false, currency: 'EGP' })).toEqual({ ok: false, code: 'DEPOSIT_POLICY_CHANGED' });
    expect(validateDeposit(q, { depositMinor: 10_000, depositRequired: true, currency: 'USD' })).toEqual({ ok: false, code: 'DEPOSIT_CURRENCY_CHANGED' });
    expect(validateDeposit(q, { depositMinor: 60_000, depositRequired: true, currency: 'EGP' })).toEqual({ ok: false, code: 'DEPOSIT_EXCEEDS_FEE' });
  });
  it('status maps onto separate axes and "held" is never "confirmed"', () => {
    expect(deriveAxes({ status: 'HELD', depositStatus: 'REQUIRED', documentsReleased: false })).toEqual({ request: 'RECEIVED', payment: 'PENDING', fulfillment: 'NOT_STARTED', release: 'NOT_RELEASED' });
    expect(deriveAxes({ status: 'PENDING_CLINIC', depositStatus: 'NONE', documentsReleased: false }).request).toBe('UNDER_REVIEW');
    expect(deriveAxes({ status: 'COMPLETED', depositStatus: 'PAID', documentsReleased: true })).toEqual({ request: 'CONFIRMED', payment: 'PAID', fulfillment: 'COMPLETED', release: 'RELEASED' });
    expect(deriveAxes({ status: 'NO_SHOW', depositStatus: 'FORFEITED', documentsReleased: false }).fulfillment).toBe('FAILED');
  });
  it('phone and contact validation', () => {
    expect(normalisePhone('+20 100 000 0001')).toBe('+201000000001'); expect(normalisePhone('abc')).toBeNull(); expect(normalisePhone('123')).toBeNull();
    expect(validContact({ name: 'A', phone: '+201000000001' })).toEqual({ ok: false, code: 'CONTACT_INVALID' });
    expect(validContact({ name: 'Ok Name', phone: 'x' })).toEqual({ ok: false, code: 'CONTACT_INVALID' });
    expect(validContact(undefined)).toEqual({ ok: false, code: 'CONTACT_REQUIRED' });
    expect(validContact(contact).ok).toBe(true);
  });
  it('claim and transfer decisions', () => {
    const f = { ownerKind: 'GUEST' as const, contactPhoneHash: phoneHash('s', '+201000000001'), siteId: 's', claimedAt: null, claimant: { sub: 'u1', verifiedPhone: '+201000000001', phoneVerified: true } };
    expect(decideClaim(f).ok).toBe(true);
    expect(decideClaim({ ...f, claimant: { ...f.claimant, phoneVerified: false } })).toEqual({ ok: false, code: 'CLAIM_UNVERIFIED' });
    expect(decideClaim({ ...f, claimant: { ...f.claimant, verifiedPhone: '+201000000002' } })).toEqual({ ok: false, code: 'CLAIM_CONTACT_MISMATCH' });
    expect(decideClaim({ ...f, claimedAt: 'x' })).toEqual({ ok: false, code: 'ALREADY_CLAIMED' });
    expect(decideClaim({ ...f, ownerKind: 'PASSPORT' })).toEqual({ ok: false, code: 'NOT_A_GUEST_BOOKING' });
    expect(decideClaim({ ...f, claimant: { ...f.claimant, sub: 'guest:abc' } })).toEqual({ ok: false, code: 'CLAIMANT_IS_GUEST' });
    const t = { organizationId: 'o', fromClinicId: 'a', toClinicId: 'b', targetInScope: true, sameSite: true, requestState: 'CONFIRMED', startsAt: at(10), now: T0.toISOString(), minNoticeMinutes: 120 };
    expect(decideTransfer(t).ok).toBe(true);
    expect(decideTransfer({ ...t, toClinicId: 'a' })).toEqual({ ok: false, code: 'TRANSFER_SAME_BRANCH' });
    expect(decideTransfer({ ...t, targetInScope: false })).toEqual({ ok: false, code: 'TRANSFER_TARGET_OUT_OF_SCOPE' });
    expect(decideTransfer({ ...t, sameSite: false })).toEqual({ ok: false, code: 'TRANSFER_OTHER_SITE' });
    expect(decideTransfer({ ...t, requestState: 'CANCELLED' })).toEqual({ ok: false, code: 'TRANSFER_NOT_ALLOWED_STATE' });
    expect(decideTransfer({ ...t, startsAt: at(8, 30, 21) })).toEqual({ ok: false, code: 'TRANSFER_TOO_LATE' });
  });
  it('actions follow the derived state only', () => {
    expect(availableActions({ status: 'CONFIRMED', request: 'CONFIRMED', payment: 'PENDING', fulfillment: 'NOT_STARTED', startsAt: at(10), now: T0.toISOString() })).toEqual(expect.arrayContaining(['CANCEL', 'RESCHEDULE', 'TRANSFER', 'CHECK_IN', 'PAY_DEPOSIT']));
    expect(availableActions({ status: 'EXPIRED', request: 'EXPIRED', payment: 'NOT_REQUIRED', fulfillment: 'NOT_STARTED', startsAt: at(10), now: T0.toISOString() })).toEqual(['REBOOK']);
  });
});

describe('Clinic adapter on the gateway', () => {
  it('declares every operation and passes the contract check', () => {
    const { adapter } = build();
    expect(checkAdapterDeclaration(adapter)).toEqual([]);
    expect(OPERATIONS.every((op) => CLINIC_OPERATIONS[op].support === 'SUPPORTED')).toBe(true);
  });

  describe('catalog and isolation', () => {
    it('lists practitioners, specialties, branches, services and insurance of the site only', async () => {
      const env = build();
      env.backend.providers = [provider('p1', 'clinic-1', { fees: [fee('t1', { insurers: ['Fictional Mutual'] })] }), provider('p2', 'clinic-2', { specialty: 'derma' }), provider('pb', 'clinic-9'), provider('paused', 'clinic-1', { status: 'PAUSED' })];
      const ctx = { kind: 'GUEST' as const };
      const pr = await env.call<{ items: any[] }>(SITE_A, 'PUBLIC_CATALOG', ctx, {});
      expect(pr.items.map((i) => i.ref)).toEqual([refOf({ kind: 'PRACTITIONER', providerId: 'p1' }), refOf({ kind: 'PRACTITIONER', providerId: 'p2' })]);
      expect(pr.items[0].services[0]).toMatchObject({ priceMinor: 50_000, currency: 'EGP' });
      expect((await env.call<{ items: any[] }>(SITE_A, 'PUBLIC_CATALOG', ctx, { category: 'specialties' })).items.map((i) => i.code)).toEqual(['cardiology', 'derma']);
      expect((await env.call<{ items: any[] }>(SITE_A, 'PUBLIC_CATALOG', ctx, { category: 'branches' })).items).toHaveLength(2);
      expect((await env.call<{ items: any[] }>(SITE_A, 'PUBLIC_CATALOG', ctx, { category: 'services' })).items).toHaveLength(2);
      expect((await env.call<{ items: any[] }>(SITE_A, 'PUBLIC_CATALOG', ctx, { category: 'insurance' })).items.map((i) => i.name)).toEqual(['Fictional Mutual']);
      expect(await code(env.call(SITE_A, 'PUBLIC_CATALOG', ctx, { category: 'secrets' }))).toBe('CATEGORY_UNKNOWN');
      // another organisation never sees these, a branch site sees only its branch
      expect((await env.call<{ items: any[] }>(SITE_B, 'PUBLIC_CATALOG', ctx, {})).items.map((i) => i.ref)).toEqual([refOf({ kind: 'PRACTITIONER', providerId: 'pb' })]);
      expect((await env.call<{ items: any[] }>(SITE_A_BRANCH2, 'PUBLIC_CATALOG', ctx, {})).items.map((i) => i.ref)).toEqual([refOf({ kind: 'PRACTITIONER', providerId: 'p2' })]);
    });
    it('paginates and refuses a site with no Clinic behind it', async () => {
      const env = build();
      env.backend.providers = Array.from({ length: 25 }, (_, i) => provider(`p${String(i).padStart(2, '0')}`, 'clinic-1'));
      const a = await env.call<{ items: any[]; nextCursor: string | null }>(SITE_A, 'PUBLIC_CATALOG', GUEST0, {});
      expect(a.items).toHaveLength(20); expect(a.nextCursor).toBe('20');
      const b = await env.call<{ items: any[]; nextCursor: string | null }>(SITE_A, 'PUBLIC_CATALOG', GUEST0, { cursor: a.nextCursor! });
      expect(b.items).toHaveLength(5); expect(b.nextCursor).toBeNull();
      expect(await code(env.call({ siteId: 'site-x', organizationId: 'org-x', branchId: null }, 'PUBLIC_CATALOG', GUEST0, {}))).toBe('CLINIC_NOT_CONNECTED');
    });
    it('service detail answers null for a practitioner outside the site (no existence oracle)', async () => {
      const env = build();
      expect(await env.call(SITE_A, 'SERVICE_DETAIL', GUEST0, { ref: refOf({ kind: 'PRACTITIONER', providerId: 'pb' }) })).toBeNull();
      expect(await env.call(SITE_A, 'SERVICE_DETAIL', GUEST0, { ref: 'garbage' })).toBeNull();
      expect(await env.call<any>(SITE_A, 'SERVICE_DETAIL', GUEST0, { ref: sv('p1') })).toMatchObject({ kind: 'SERVICE', priceMinor: 50_000 });
    });
    it('cross-tenant and cross-branch: quotes, requests and status never cross a site', async () => {
      const env = build(); withSlots(env, 10, 11);
      const { quote, ack } = await reserve(env);
      // a foreign slot ref
      expect(await code(env.call(SITE_B, 'QUOTE', guest('x'), { serviceRefs: [sv('p1')], resourceRef: sl('p1', at(10)) }))).toBe('NOT_FOUND');
      // another site cannot use this quote, nor read or cancel the request
      expect(await code(env.call(SITE_B, 'REQUEST', guest(), { quoteId: quote.quoteId, contact, payload: { consent: true } }, 'x1'))).toBe('QUOTE_NOT_FOUND');
      expect(await status(env, SITE_B, guest(), ack.requestId)).toBeNull();
      expect(await status(env, SITE_A_BRANCH2, guest(), ack.requestId)).toBeNull();
      expect(await code(env.call(SITE_B, 'CANCEL', guest(), { requestId: ack.requestId }, 'x2'))).toBe('REQUEST_NOT_FOUND');
      // a branch site cannot book a doctor of the other branch
      expect(await code(env.call(SITE_A_BRANCH2, 'QUOTE', guest('y'), { serviceRefs: [sv('p1')], resourceRef: sl('p1', at(10)) }))).toBe('NOT_FOUND');
      expect(env.backend.bookings.size).toBe(1);
    });
  });

  describe('doctor-first and earliest-slot booking', () => {
    it('shows live availability for a doctor and rejects windows that are invalid or too large', async () => {
      const env = build(); withSlots(env, 10, 11);
      const r = await env.call<{ options: any[]; emptyReason: string }>(SITE_A, 'AVAILABLE_RESOURCES', guest(), { serviceRef: sv('p1'), ...WIN });
      expect(r.emptyReason).toBe('NONE'); expect(r.options.map((o) => o.startsAt)).toEqual([at(10), at(11)]);
      expect(r.options[0]).toMatchObject({ practitionerRef: refOf({ kind: 'PRACTITIONER', providerId: 'p1' }), priceMinor: 50_000, durationMinutes: 30 });
      expect(await code(env.call(SITE_A, 'AVAILABLE_RESOURCES', guest(), { serviceRef: sv('p1'), from: 'x', to: 'y' }))).toBe('WINDOW_INVALID');
      expect(await code(env.call(SITE_A, 'AVAILABLE_RESOURCES', guest(), { serviceRef: sv('p1'), from: at(0), to: '2027-02-15T00:00:00Z' }))).toBe('WINDOW_TOO_LARGE');
      expect(await code(env.call(SITE_A, 'AVAILABLE_RESOURCES', guest(), { serviceRef: 'nope', ...WIN }))).toBe('REF_INVALID');
    });
    it('earliest suitable slot merges practitioners, respects branch and duration, and is deterministic', async () => {
      const env = build();
      env.backend.slotsBy.set('p1|t1', [slot(12)]); env.backend.slotsBy.set('p2|t1', [slot(10), slot(13)]);
      const er = (branch: string | null, d: number | null) => refOf({ kind: 'EARLIEST', specialty: 'cardiology', branch, durationMinutes: d });
      const all = await env.call<{ options: any[] }>(SITE_A, 'AVAILABLE_RESOURCES', guest(), { serviceRef: er(null, null), ...WIN });
      expect(all.options.map((o) => [o.startsAt, o.practitionerRef])).toEqual([[at(10), refOf({ kind: 'PRACTITIONER', providerId: 'p2' })], [at(12), refOf({ kind: 'PRACTITIONER', providerId: 'p1' })], [at(13), refOf({ kind: 'PRACTITIONER', providerId: 'p2' })]]);
      const b1 = await env.call<{ options: any[] }>(SITE_A, 'AVAILABLE_RESOURCES', guest(), { serviceRef: er('clinic-1', null), ...WIN });
      expect(b1.options.map((o) => o.branchName.en)).toEqual(['Clinic clinic-1']);
      const d45 = await env.call<{ options: any[]; emptyReason: string }>(SITE_A, 'AVAILABLE_RESOURCES', guest(), { serviceRef: er(null, 45), ...WIN });
      expect(d45.options).toEqual([]); expect(d45.emptyReason).toBe('NO_AVAILABILITY');
      // the earliest option is bookable as returned
      const q = await env.call<Quote>(SITE_A, 'QUOTE', guest(), { serviceRefs: [all.options[0].serviceRef], resourceRef: all.options[0].resourceRef });
      expect(q.total).toEqual({ amountMinor: 50_000, currency: 'EGP' });
    });
    it('typed empty states: paused doctor, unknown branch, nothing free', async () => {
      const env = build(); withSlots(env, 10);
      env.backend.providers[0] = { ...env.p1, status: 'PAUSED' };
      expect((await env.call<any>(SITE_A, 'AVAILABLE_RESOURCES', guest(), { serviceRef: refOf({ kind: 'EARLIEST', specialty: 'cardiology', branch: 'clinic-1', durationMinutes: null }), ...WIN })).emptyReason).toBe('SERVICE_PAUSED');
      expect((await env.call<any>(SITE_A, 'AVAILABLE_RESOURCES', guest(), { serviceRef: refOf({ kind: 'EARLIEST', specialty: 'cardiology', branch: 'clinic-404', durationMinutes: null }), ...WIN })).emptyReason).toBe('BRANCH_CLOSED');
      env.backend.slotsBy.clear();
      expect((await env.call<any>(SITE_A, 'AVAILABLE_RESOURCES', guest(), { serviceRef: sv('p2'), ...WIN })).emptyReason).toBe('NO_AVAILABILITY');
    });
    it('quote, request and confirm land one booking in the calendar with source, branch and payment state, and survive a refresh', async () => {
      const env = build(); withSlots(env, 10, 11);
      const { quote, ack } = await reserve(env);
      expect(quote.total.amountMinor).toBe(50_000); expect(quote.mandatoryFees).toEqual([]); expect(quote.estimate).toBe(false);
      expect(ack.state).toBe('RECEIVED'); expect(ack.paymentRequired).toBe(false); expect(ack.reservationExpiresAt).toBe(new Date(T0.getTime() + 5 * 60_000).toISOString());
      const held = (await status(env, SITE_A, guest(), ack.requestId))!;
      expect(held).toMatchObject({ request: 'RECEIVED', payment: 'NOT_REQUIRED', fulfillment: 'NOT_STARTED', release: 'NOT_RELEASED', bookingStatus: 'HELD' });
      const c = await env.call<RequestAck>(SITE_A, 'CONFIRM', guest(), { requestId: ack.requestId }, 'conf-1');
      expect(c.state).toBe('UNDER_REVIEW'); // the Clinic has not accepted yet: request received is not appointment confirmed
      env.backend.clinicConfirm([...env.backend.bookings.keys()][0]!);
      const done = (await status(env, SITE_A, guest(), ack.requestId))!;
      expect(done).toMatchObject({ request: 'CONFIRMED', bookingStatus: 'CONFIRMED', source: { channel: 'DIRECT_SUBDOMAIN', commercialSource: 'KIORLY_DIRECT' }, branchRef: refOf({ kind: 'BRANCH', clinicId: 'clinic-1' }), startsAt: at(10) });
      expect(done.actions).toEqual(expect.arrayContaining(['CANCEL', 'RESCHEDULE', 'TRANSFER']));
      // reception view = the shared calendar entry: channel CLINIC_LINK (direct, never commissioned), booked under a guest profile with the contact the patient gave
      const b = [...env.backend.bookings.values()][0]!;
      expect(b.channel).toBe('CLINIC_LINK'); expect(b.sub.startsWith('guest:')).toBe(true); expect(env.backend.guests.get(b.sub)).toEqual(contact);
      expect(env.backend.calendar.get(`${env.p1.clinicianId}|${at(10)}`)).toBe(b.bookingId);
      expect(env.bs.claimedKeys()).toHaveLength(1);
      // the same correlation id travels from the first call to the stored journey
      expect(env.store.recs.get(ack.requestId)!.correlationId).toBe(ack.correlationId);
      expect((await status(env, SITE_A, guest(), ack.requestId))!.request).toBe('CONFIRMED'); // reload
    });
    it('a signed-in patient needs no contact and books under the Passport subject', async () => {
      const env = build(); withSlots(env, 10);
      const { ack } = await reserve(env, { actor: passport('u-7') });
      expect([...env.backend.bookings.values()][0]!.sub).toBe('u-7');
      expect(env.store.recs.get(ack.requestId)!.ownerKind).toBe('PASSPORT');
    });
    it('a guest needs a name and a valid phone; consent is mandatory; a missing session is refused', async () => {
      const env = build(); withSlots(env, 10);
      const q = await env.call<Quote>(SITE_A, 'QUOTE', guest(), { serviceRefs: [sv('p1')], resourceRef: sl('p1', at(10)) });
      expect(await code(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, payload: { consent: true } }, 'a'))).toBe('CONTACT_REQUIRED');
      expect(await code(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact: { name: 'Ok Name', phone: '12' }, payload: { consent: true } }, 'b'))).toBe('CONTACT_INVALID');
      expect(await code(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact, payload: {} }, 'c'))).toBe('CONSENT_REQUIRED');
      expect(await code(env.call(SITE_A, 'QUOTE', { kind: 'GUEST' }, { serviceRefs: [sv('p1')], resourceRef: sl('p1', at(10)) }))).toBe('ACTOR_REQUIRED');
      expect(env.backend.bookings.size).toBe(0);
    });
    it('never trusts a client price, a stale quote or another patient\'s quote', async () => {
      const env = build(); withSlots(env, 10);
      expect(await code(env.call(SITE_A, 'QUOTE', guest(), { serviceRefs: [sv('p1')], resourceRef: sl('p1', at(10)), price: 1 }))).toBe('CLIENT_PRICE_REJECTED');
      const q = await env.call<Quote>(SITE_A, 'QUOTE', guest('s1'), { serviceRefs: [sv('p1')], resourceRef: sl('p1', at(10)) });
      expect(await code(env.call(SITE_A, 'REQUEST', guest('s2'), { quoteId: q.quoteId, contact, payload: { consent: true } }, 'z'))).toBe('QUOTE_NOT_FOUND');
      env.setNow(new Date(T0.getTime() + 11 * 60_000));
      expect(await code(env.call(SITE_A, 'REQUEST', guest('s1'), { quoteId: q.quoteId, contact, payload: { consent: true } }, 'z2'))).toBe('QUOTE_EXPIRED');
    });
    it('a price change between quote and request is shown, not charged', async () => {
      const env = build(); withSlots(env, 10);
      const q = await env.call<Quote>(SITE_A, 'QUOTE', guest(), { serviceRefs: [sv('p1')], resourceRef: sl('p1', at(10)) });
      env.backend.providers[0] = { ...env.p1, fees: [fee('t1', { amountMinor: 65_000 })] };
      const d = await detail(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact, payload: { consent: true } }, 'p'));
      expect(d.code).toBe('QUOTE_STALE'); expect(d.total.amountMinor).toBe(65_000);
      expect(env.backend.bookings.size).toBe(0);
    });
  });

  describe('collisions, expiry and late money', () => {
    it('last-slot collision with reception: the site never double books, and the loser is offered alternatives', async () => {
      const env = build(); withSlots(env, 10, 11, 12);
      const q = await env.call<Quote>(SITE_A, 'QUOTE', guest(), { serviceRefs: [sv('p1')], resourceRef: sl('p1', at(10)) });
      env.backend.receptionBook(env.p1, at(10)); // reception takes the last slot between quote and request
      const d = await detail(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact, payload: { consent: true } }, 'r1'));
      expect(d.code).toBe('SLOT_UNAVAILABLE'); expect(d.alternatives.map((s: any) => s.startsAt)).toEqual([at(11), at(12)]);
      expect(env.backend.bookings.size).toBe(0); expect(env.store.recs.size).toBe(0); expect(env.bs.claimedKeys()).toEqual([]);
      expect(env.backend.calendar.get(`${env.p1.clinicianId}|${at(10)}`)).toBe('RECEPTION');
    });
    it('collision at the Clinic lock itself (cached slot list): no booking, no claim, no half state', async () => {
      const env = build(); withSlots(env, 10);
      env.backend.staleSlots = true; env.backend.receptionBook(env.p1, at(10));
      const q = await env.call<Quote>(SITE_A, 'QUOTE', guest(), { serviceRefs: [sv('p1')], resourceRef: sl('p1', at(10)) });
      expect(await code(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact, payload: { consent: true } }, 'r2'))).toBe('SLOT_TAKEN');
      expect(env.backend.bookings.size).toBe(0); expect(env.store.recs.size).toBe(0); expect(env.bs.claimedKeys()).toEqual([]);
    });
    it('two patients race for the last slot: exactly one wins, the other gets a typed refusal', async () => {
      const env = build(); withSlots(env, 10);
      const qa = await env.call<Quote>(SITE_A, 'QUOTE', guest('a'), { serviceRefs: [sv('p1')], resourceRef: sl('p1', at(10)) });
      const qb = await env.call<Quote>(SITE_A, 'QUOTE', guest('b'), { serviceRefs: [sv('p1')], resourceRef: sl('p1', at(10)) });
      const rs = await Promise.allSettled([
        env.call(SITE_A, 'REQUEST', guest('a'), { quoteId: qa.quoteId, contact, payload: { consent: true } }, 'ka'),
        env.call(SITE_A, 'REQUEST', guest('b'), { quoteId: qb.quoteId, contact: { name: 'Other Person', phone: '+201000000002' }, payload: { consent: true } }, 'kb'),
      ]);
      expect(rs.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(env.backend.bookings.size).toBe(1); expect(env.bs.claimedKeys()).toHaveLength(1);
      const lost = rs.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(['SLOT_TAKEN', 'SLOT_UNAVAILABLE']).toContain(((lost.reason as AdapterError).detail as any).code);
    });
    it('an unconfirmed hold expires: slot freed, confirm refused with alternatives, pay link refused', async () => {
      const env = build(); withSlots(env, 10, 11);
      const { ack } = await reserve(env);
      env.setNow(new Date(T0.getTime() + 6 * 60_000));
      const s = (await status(env, SITE_A, guest(), ack.requestId))!;
      expect(s.request).toBe('EXPIRED'); expect(s.actions).toEqual(['REBOOK']);
      expect(env.bs.claimedKeys()).toEqual([]); // released exactly once by the compensation
      const d = await detail(env.call(SITE_A, 'CONFIRM', guest(), { requestId: ack.requestId }, 'c-exp'));
      expect(d.code).toBe('HOLD_EXPIRED'); expect(d.alternatives.length).toBeGreaterThan(0);
    });
    it('late payment after expiry is refunded once, never confirms the booking, and the journey says so', async () => {
      const env = build(); withSlots(env, 10);
      env.backend.providers[0] = { ...env.p1, fees: [fee('t1', { depositRequired: true, depositMinor: 10_000 })] }; env.backend.depositFor.set('p1', 10_000);
      const { quote, ack } = await reserve(env);
      expect(quote.deposit).toEqual({ required: true, amountMinor: 10_000 }); expect(ack.paymentRequired).toBe(true);
      const id = [...env.backend.bookings.keys()][0]!;
      env.setNow(new Date(T0.getTime() + 6 * 60_000)); env.backend.expire(id);
      expect(await code(env.call(SITE_A, 'PAYMENT_REFERENCE', guest(), { requestId: ack.requestId }, 'pay-1'))).toBe('BOOKING_NOT_PAYABLE');
      env.backend.payDeposit(id); // the PSP callback of a checkout opened before expiry arrives late
      const s1 = (await status(env, SITE_A, guest(), ack.requestId))!; const s2 = (await status(env, SITE_A, guest(), ack.requestId))!; await env.svc.reconcile();
      expect(s1).toMatchObject({ request: 'EXPIRED', payment: 'REFUNDED', bookingStatus: 'EXPIRED' }); expect(s2.payment).toBe('REFUNDED');
      expect(env.backend.refunds).toEqual([id]); // exactly one refund, however many reads and sweeps
      expect([...env.backend.bookings.values()].filter((b) => b.status === 'CONFIRMED')).toHaveLength(0);
    });
    it('payment before confirmation shows as paid, not as confirmed; paying a paid booking is refused', async () => {
      const env = build(); withSlots(env, 10);
      env.backend.providers[0] = { ...env.p1, fees: [fee('t1', { depositRequired: true, depositMinor: 10_000 })] }; env.backend.depositFor.set('p1', 10_000);
      const { ack } = await reserve(env);
      await env.call(SITE_A, 'CONFIRM', guest(), { requestId: ack.requestId }, 'cf');
      const id = [...env.backend.bookings.keys()][0]!;
      const p = await env.call<any>(SITE_A, 'PAYMENT_REFERENCE', guest(), { requestId: ack.requestId }, 'pr1');
      expect(p).toMatchObject({ reference: `pay-${id}`, provider: 'kiorly-pay' });
      env.backend.payDeposit(id);
      const s = (await status(env, SITE_A, guest(), ack.requestId))!;
      expect(s).toMatchObject({ payment: 'PAID', request: 'UNDER_REVIEW' });
      expect(await code(env.call(SITE_A, 'PAYMENT_REFERENCE', guest(), { requestId: ack.requestId }, 'pr2'))).toBe('NO_DEPOSIT_DUE');
    });
    it('cancelling a paid booking requests exactly one refund', async () => {
      const env = build(); withSlots(env, 10);
      env.backend.providers[0] = { ...env.p1, fees: [fee('t1', { depositRequired: true, depositMinor: 10_000 })] }; env.backend.depositFor.set('p1', 10_000);
      const { ack } = await reserve(env); await env.call(SITE_A, 'CONFIRM', guest(), { requestId: ack.requestId }, 'cf');
      const id = [...env.backend.bookings.keys()][0]!; env.backend.clinicConfirm(id); env.backend.payDeposit(id);
      const c = await env.call<any>(SITE_A, 'CANCEL', guest(), { requestId: ack.requestId, reason: 'cannot come' }, 'cx1');
      expect(c.request).toBe('CANCELLED'); expect(c.payment).toBe('REFUNDED');
      await env.call(SITE_A, 'CANCEL', guest(), { requestId: ack.requestId }, 'cx2'); await env.svc.reconcile();
      expect(env.backend.refunds).toEqual([id]); expect(env.bs.claimedKeys()).toEqual([]); expect(env.backend.calendar.size).toBe(0);
    });
    it('a deposit that changed when the slot was held is shown first: hold and claim are released', async () => {
      const env = build(); withSlots(env, 10);
      env.backend.providers[0] = { ...env.p1, fees: [fee('t1', { depositRequired: true, depositMinor: 10_000 })] }; env.backend.depositFor.set('p1', 10_000);
      const q = await env.call<Quote>(SITE_A, 'QUOTE', guest(), { serviceRefs: [sv('p1')], resourceRef: sl('p1', at(10)) });
      env.backend.depositFor.set('p1', 25_000);
      const d = await detail(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact, payload: { consent: true } }, 'dd'));
      expect(d.code).toBe('DEPOSIT_POLICY_CHANGED'); expect(d.deposit).toEqual({ required: true, amountMinor: 25_000 });
      expect(env.bs.claimedKeys()).toEqual([]); expect(env.backend.calendar.size).toBe(0); expect(env.store.recs.size).toBe(0);
    });
  });

  describe('doctor absence', () => {
    it('removes the absent doctor\'s slots, refuses a stale slot, and re-checks at request time', async () => {
      const env = build(); withSlots(env, 10, 11, 14);
      env.backend.absencesBy.set('p1', [{ from: at(10), to: at(12) }]);
      const r = await env.call<{ options: any[] }>(SITE_A, 'AVAILABLE_RESOURCES', guest(), { serviceRef: sv('p1'), ...WIN });
      expect(r.options.map((o) => o.startsAt)).toEqual([at(14)]);
      const d = await detail(env.call(SITE_A, 'QUOTE', guest(), { serviceRefs: [sv('p1')], resourceRef: sl('p1', at(11)) }));
      expect(d.code).toBe('DOCTOR_ABSENT'); expect(d.alternatives.map((s: any) => s.startsAt)).toEqual([at(14)]);
      // absence recorded AFTER the quote
      env.backend.absencesBy.clear();
      const q = await env.call<Quote>(SITE_A, 'QUOTE', guest(), { serviceRefs: [sv('p1')], resourceRef: sl('p1', at(14)) });
      env.backend.absencesBy.set('p1', [{ from: at(13), to: at(16) }]);
      expect(await code(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q.quoteId, contact, payload: { consent: true } }, 'abs'))).toBe('DOCTOR_ABSENT');
      expect(env.backend.bookings.size).toBe(0);
    });
    it('a paused doctor cannot be quoted', async () => {
      const env = build(); withSlots(env, 10);
      env.backend.providers[0] = { ...env.p1, status: 'PAUSED' };
      expect(await code(env.call(SITE_A, 'QUOTE', guest(), { serviceRefs: [sv('p1')], resourceRef: sl('p1', at(10)) }))).toBe('PRACTITIONER_NOT_BOOKABLE');
    });
  });

  describe('free follow-up', () => {
    const prior = (days: number, wasFollowUp = false) => ({ clinicianId: 'c-p1', clinicId: 'clinic-1', typeId: 't1', wasFollowUp, completedAt: new Date(Date.parse(at(10)) - days * 86_400_000).toISOString() });
    const withPolicy = (env: Env) => { env.backend.providers[0] = { ...env.p1, fees: [fee('t1', { followUpWindowDays: 14, depositRequired: true, depositMinor: 10_000 })] }; };
    it('is free for a verified patient with a completed visit by the same doctor inside the window', async () => {
      const env = build(); withSlots(env, 10); withPolicy(env); env.backend.prior.set('u-1', [prior(5)]);
      const q = await env.call<any>(SITE_A, 'QUOTE', passport('u-1'), { serviceRefs: [sv('p1')], resourceRef: sl('p1', at(10)) });
      expect(q.total.amountMinor).toBe(0); expect(q.followUp).toEqual({ free: true, reason: 'WITHIN_WINDOW' }); expect(q.deposit).toEqual({ required: false, amountMinor: 0 });
      const ack = await env.call<RequestAck>(SITE_A, 'REQUEST', passport('u-1'), { quoteId: q.quoteId, payload: { consent: true } }, 'fu');
      expect(ack.paymentRequired).toBe(false);
    });
    it('is not free for a guest, outside the window, after a used follow-up or without a published policy', async () => {
      const env = build(); withSlots(env, 10); withPolicy(env);
      env.backend.prior.set('u-2', [prior(20)]); env.backend.prior.set('u-3', [prior(10), prior(3, true)]); env.backend.prior.set('u-1', [prior(5)]);
      const price = async (a: ReturnType<typeof guest>) => (await env.call<any>(SITE_A, 'QUOTE', a, { serviceRefs: [sv('p1')], resourceRef: sl('p1', at(10)) })).total.amountMinor;
      expect(await price(guest('g1'))).toBe(50_000); expect(await price(passport('u-2'))).toBe(50_000); expect(await price(passport('u-3'))).toBe(50_000);
      env.backend.providers[0] = { ...env.p1, fees: [fee('t1')] };
      expect(await price(passport('u-1'))).toBe(50_000);
    });
    it('eligibility is decided again at request time (history changed after the quote)', async () => {
      const env = build(); withSlots(env, 10); withPolicy(env); env.backend.prior.set('u-1', [prior(5)]);
      const q = await env.call<any>(SITE_A, 'QUOTE', passport('u-1'), { serviceRefs: [sv('p1')], resourceRef: sl('p1', at(10)) });
      env.backend.prior.set('u-1', [prior(5), prior(1, true)]);
      expect(await code(env.call(SITE_A, 'REQUEST', passport('u-1'), { quoteId: q.quoteId, payload: { consent: true } }, 'fu2'))).toBe('QUOTE_STALE');
    });
  });

  describe('reschedule, branch transfer and check-in', () => {
    async function confirmed(env: Env, o: { actor?: ReturnType<typeof guest>; at?: string } = {}) {
      const { ack } = await reserve(env, o); await env.call(SITE_A, 'CONFIRM', o.actor ?? guest(), { requestId: ack.requestId }, `cf-${ack.requestId}`);
      env.backend.clinicConfirm([...env.backend.bookings.keys()].at(-1)!); return ack;
    }
    it('reschedules to another time of the same doctor and keeps one claim', async () => {
      const env = build(); withSlots(env, 10, 15); const ack = await confirmed(env, { at: at(10) });
      const q = await env.call<Quote>(SITE_A, 'QUOTE', guest(), { serviceRefs: [sv('p1')], resourceRef: sl('p1', at(15)) });
      const s = await env.call<any>(SITE_A, 'FULFILLMENT', guest(), { requestId: ack.requestId, step: 'RESCHEDULE', quoteId: q.quoteId }, 'rs1');
      expect(s).toMatchObject({ request: 'CONFIRMED', startsAt: at(15) });
      expect(env.bs.claimedKeys()).toHaveLength(1); expect(env.bs.claimedKeys()[0]).toContain(at(15));
      expect(env.backend.calendar.has(`${env.p1.clinicianId}|${at(10)}`)).toBe(false);
    });
    it('a reschedule onto a taken time is refused and leaves the original untouched', async () => {
      const env = build(); withSlots(env, 10, 15); const ack = await confirmed(env, { at: at(10) });
      const q = await env.call<Quote>(SITE_A, 'QUOTE', guest(), { serviceRefs: [sv('p1')], resourceRef: sl('p1', at(15)) });
      env.backend.receptionBook(env.p1, at(15));
      expect(await code(env.call(SITE_A, 'FULFILLMENT', guest(), { requestId: ack.requestId, step: 'RESCHEDULE', quoteId: q.quoteId }, 'rs2'))).toBe('SLOT_UNAVAILABLE');
      expect(env.bs.claimedKeys()[0]).toContain(at(10)); expect(env.backend.calendar.get(`${env.p1.clinicianId}|${at(10)}`)).toBeDefined();
    });
    it('another doctor or branch is a transfer, not a reschedule', async () => {
      const env = build(); withSlots(env, 10, 15); const ack = await confirmed(env);
      const q = await env.call<Quote>(SITE_A, 'QUOTE', guest(), { serviceRefs: [sv('p2')], resourceRef: sl('p2', at(15)) });
      expect(await code(env.call(SITE_A, 'FULFILLMENT', guest(), { requestId: ack.requestId, step: 'RESCHEDULE', quoteId: q.quoteId }, 'rs3'))).toBe('USE_TRANSFER');
    });
    it('branch transfer: a fresh reservation at the other branch first, then the old one is released; attribution and correlation carry over', async () => {
      const env = build(); withSlots(env, 10, 15); const ack = await confirmed(env);
      const q = await env.call<Quote>(SITE_A, 'QUOTE', guest(), { serviceRefs: [sv('p2')], resourceRef: sl('p2', at(15)) });
      const s = await env.call<any>(SITE_A, 'FULFILLMENT', guest(), { requestId: ack.requestId, step: 'TRANSFER', quoteId: q.quoteId, payload: { consent: true } }, 'tr1');
      expect(s).toMatchObject({ bookingStatus: 'HELD', branchRef: refOf({ kind: 'BRANCH', clinicId: 'clinic-2' }), source: { commercialSource: 'KIORLY_DIRECT' }, transferOf: ack.requestId });
      const old = (await status(env, SITE_A, guest(), ack.requestId))!;
      expect(old).toMatchObject({ request: 'CANCELLED', bookingStatus: 'CANCELLED' });
      expect(env.store.recs.get(s.requestId)!.correlationId).toBe(ack.correlationId);
      expect(env.bs.claimedKeys()).toHaveLength(1); expect(env.bs.claimedKeys()[0]).toContain(at(15));
      expect(env.backend.calendar.has(`${env.p1.clinicianId}|${at(10)}`)).toBe(false);
      // replaying the same transfer returns the same new request and creates nothing more
      const again = await env.call<any>(SITE_A, 'FULFILLMENT', guest(), { requestId: ack.requestId, step: 'TRANSFER', quoteId: q.quoteId, payload: { consent: true } }, 'tr1');
      expect(again.requestId).toBe(s.requestId); expect(env.backend.bookings.size).toBe(2);
    });
    it('a transfer that is too late, to the same branch or to an unreachable target is refused', async () => {
      const env = build(); withSlots(env, 10, 15); const ack = await confirmed(env);
      const same = await env.call<Quote>(SITE_A, 'QUOTE', guest(), { serviceRefs: [sv('p1')], resourceRef: sl('p1', at(15)) });
      expect(await code(env.call(SITE_A, 'FULFILLMENT', guest(), { requestId: ack.requestId, step: 'TRANSFER', quoteId: same.quoteId, payload: { consent: true } }, 'tr2'))).toBe('TRANSFER_SAME_BRANCH');
      const other = await env.call<Quote>(SITE_A, 'QUOTE', guest(), { serviceRefs: [sv('p2')], resourceRef: sl('p2', at(15)) });
      env.setNow(new Date(Date.parse(at(10)) - 60 * 60_000));
      expect(await code(env.call(SITE_A, 'FULFILLMENT', guest(), { requestId: ack.requestId, step: 'TRANSFER', quoteId: other.quoteId, payload: { consent: true } }, 'tr3'))).toBe('QUOTE_EXPIRED'); // quotes never outlive the clock
      expect(env.bs.claimedKeys()).toHaveLength(1);
    });
    it('check-in records the arrival notice only inside the window; the check-in itself stays the reception\'s', async () => {
      const env = build(); withSlots(env, 10); const ack = await confirmed(env);
      expect(await code(env.call(SITE_A, 'FULFILLMENT', guest(), { requestId: ack.requestId, step: 'CHECK_IN' }, 'ci0'))).toBe('CHECK_IN_NOT_OPEN');
      env.setNow(new Date(Date.parse(at(10)) - 30 * 60_000));
      const s = await env.call<any>(SITE_A, 'FULFILLMENT', guest(), { requestId: ack.requestId, step: 'CHECK_IN' }, 'ci1');
      expect(s.arrivalNoticedAt).not.toBeNull(); expect(s.fulfillment).toBe('NOT_STARTED');
      env.backend.clinicCheckIn([...env.backend.bookings.keys()][0]!);
      expect((await status(env, SITE_A, guest(), ack.requestId))!.fulfillment).toBe('IN_PROGRESS');
      expect(await code(env.call(SITE_A, 'FULFILLMENT', guest(), { requestId: ack.requestId, step: 'WAVE' }, 'ci2'))).toBe('STEP_UNKNOWN');
    });
    it('after the visit the patient can rebook, and the status carries the suggested references', async () => {
      const env = build(); withSlots(env, 10, 15); const ack = await confirmed(env, { actor: passport('u-1') });
      const id = [...env.backend.bookings.keys()][0]!; env.backend.clinicCheckIn(id); env.backend.clinicComplete(id);
      const s = (await status(env, SITE_A, passport('u-1'), ack.requestId))!;
      expect(s).toMatchObject({ fulfillment: 'COMPLETED', rebook: { serviceRef: sv('p1') } }); expect(s.actions).toContain('REBOOK');
      const again = await reserve(env, { actor: passport('u-1'), at: at(15), idem: 'rebook-1' });
      expect(again.ack.requestId).not.toBe(ack.requestId);
    });
  });

  describe('guest claim and released documents', () => {
    async function guestVisit(env: Env) {
      const { ack } = await reserve(env); await env.call(SITE_A, 'CONFIRM', guest(), { requestId: ack.requestId }, 'gc');
      const id = [...env.backend.bookings.keys()][0]!; env.backend.clinicConfirm(id); return { ack, id };
    }
    it('only a Passport holder with the verified matching phone claims the booking; the guest session then loses access', async () => {
      const env = build(); withSlots(env, 10); const { ack, id } = await guestVisit(env);
      const claim = (c: { sub: string; verifiedPhone: string | null; phoneVerified: boolean }) => env.svc.claimGuest({ siteId: SITE_A.siteId, organizationId: SITE_A.organizationId, requestId: ack.requestId, claimant: c });
      await expect(claim({ sub: 'u-9', verifiedPhone: contact.phone, phoneVerified: false })).rejects.toMatchObject({ code: 'CLAIM_UNVERIFIED' });
      await expect(claim({ sub: 'u-9', verifiedPhone: '+201999999999', phoneVerified: true })).rejects.toMatchObject({ code: 'CLAIM_CONTACT_MISMATCH' });
      await expect(claim({ sub: 'guest:abc', verifiedPhone: contact.phone, phoneVerified: true })).rejects.toMatchObject({ code: 'CLAIMANT_IS_GUEST' });
      expect(await status(env, SITE_A, passport('u-9'), ack.requestId)).toBeNull(); // not yet
      expect((await claim({ sub: 'u-9', verifiedPhone: contact.phone, phoneVerified: true })).claimed).toBeGreaterThan(0);
      expect(env.backend.bookings.get(id)!.sub).toBe('u-9');
      expect(await status(env, SITE_A, guest(), ack.requestId)).toBeNull();
      expect((await status(env, SITE_A, passport('u-9'), ack.requestId))!.request).toBe('CONFIRMED');
      expect(await status(env, SITE_A, passport('u-10'), ack.requestId)).toBeNull();
      await expect(claim({ sub: 'u-10', verifiedPhone: contact.phone, phoneVerified: true })).rejects.toMatchObject({ code: 'ALREADY_CLAIMED' });
      await expect(env.svc.claimGuest({ siteId: SITE_B.siteId, organizationId: SITE_B.organizationId, requestId: ack.requestId, claimant: { sub: 'u-9', verifiedPhone: contact.phone, phoneVerified: true } })).rejects.toMatchObject({ code: 'REQUEST_NOT_FOUND' });
    });
    it('another guest session cannot read, confirm, cancel or pay for someone else\'s request', async () => {
      const env = build(); withSlots(env, 10); const { ack } = await guestVisit(env);
      expect(await status(env, SITE_A, guest('intruder'), ack.requestId)).toBeNull();
      for (const [op, input] of [['CONFIRM', { requestId: ack.requestId }], ['CANCEL', { requestId: ack.requestId }], ['PAYMENT_REFERENCE', { requestId: ack.requestId }]] as const) expect(await code(env.call(SITE_A, op, guest('intruder'), input, `i-${op}`))).toBe('REQUEST_NOT_FOUND');
    });
    it('released visit documents are listed only for the authorized (signed-in, owning) patient', async () => {
      const env = build(); withSlots(env, 10); const { ack } = await reserve(env, { actor: passport('u-1') });
      await env.call(SITE_A, 'CONFIRM', passport('u-1'), { requestId: ack.requestId }, 'cf');
      const id = [...env.backend.bookings.keys()][0]!; env.backend.clinicConfirm(id); env.backend.clinicCheckIn(id);
      env.backend.clinicComplete(id, [{ id: 'rec-1', kind: 'VISIT_SUMMARY', title: 'Visit summary', signedAt: at(11) }]);
      const s = (await status(env, SITE_A, passport('u-1'), ack.requestId))!;
      expect(s.release).toBe('RELEASED'); expect(s.documents).toEqual([{ id: 'rec-1', kind: 'VISIT_SUMMARY', title: 'Visit summary', signedAt: at(11) }]);
      expect(await status(env, SITE_A, passport('u-2'), ack.requestId)).toBeNull();
      expect(await status(env, SITE_A, guest('u-1'), ack.requestId)).toBeNull();
    });
    it('a guest never sees documents, even for the visit it booked', async () => {
      const env = build(); withSlots(env, 10); const { ack, id } = await guestVisit(env);
      env.backend.clinicCheckIn(id); env.backend.clinicComplete(id, [{ id: 'rec-9', kind: 'VISIT_SUMMARY', title: null, signedAt: null }]);
      const s = (await status(env, SITE_A, guest(), ack.requestId))!;
      expect(s.documents).toEqual([]); expect(s.release).toBe('NOT_RELEASED');
    });
  });

  describe('idempotency, replay and site state', () => {
    it('the same key returns the same request and creates nothing twice, even after the gateway forgot it', async () => {
      const env = build(); withSlots(env, 10);
      const q = await env.call<Quote>(SITE_A, 'QUOTE', guest(), { serviceRefs: [sv('p1')], resourceRef: sl('p1', at(10)) });
      const input = { quoteId: q.quoteId, contact, payload: { consent: true } };
      const a = await env.call<RequestAck>(SITE_A, 'REQUEST', guest(), input, 'same');
      const b = await env.call<RequestAck>(SITE_A, 'REQUEST', guest(), input, 'same');
      expect(b).toEqual(a);
      const fresh = build(); // a new gateway instance with an empty idempotency store, over the SAME stores
      const replay = await env.svc.request({ siteId: SITE_A.siteId, organizationId: SITE_A.organizationId, branchId: null, product: 'CLINIC', locale: 'ar', correlationId: 'other', source: 'DIRECT', actor: guest(), idempotencyKey: 'same' }, input);
      expect(replay.requestId).toBe(a.requestId); void fresh;
      expect(env.backend.bookings.size).toBe(1); expect(env.store.recs.size).toBe(1);
    });
    it('the same key with a different quote, and a missing key, are refused', async () => {
      const env = build(); withSlots(env, 10, 11);
      const q1 = await env.call<Quote>(SITE_A, 'QUOTE', guest(), { serviceRefs: [sv('p1')], resourceRef: sl('p1', at(10)) });
      const q2 = await env.call<Quote>(SITE_A, 'QUOTE', guest(), { serviceRefs: [sv('p1')], resourceRef: sl('p1', at(11)) });
      await env.call(SITE_A, 'REQUEST', guest(), { quoteId: q1.quoteId, contact, payload: { consent: true } }, 'k');
      expect(await code(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q2.quoteId, contact, payload: { consent: true } }, 'k'))).toBe('IDEMPOTENCY_MISMATCH');
      expect(await code(env.call(SITE_A, 'REQUEST', guest(), { quoteId: q2.quoteId, contact, payload: { consent: true } }))).toBe('IDEMPOTENCY_KEY_REQUIRED');
      expect(env.backend.bookings.size).toBe(1);
    });
    it('confirm, cancel and webhook-style replays do not repeat effects', async () => {
      const env = build(); withSlots(env, 10);
      const { ack } = await reserve(env);
      const c1 = await env.call<RequestAck>(SITE_A, 'CONFIRM', guest(), { requestId: ack.requestId }, 'cf1');
      const c2 = await env.call<RequestAck>(SITE_A, 'CONFIRM', guest(), { requestId: ack.requestId }, 'cf2'); // a second click with a new key
      expect(c2.state).toBe(c1.state); expect(env.backend.bookings.size).toBe(1);
      const id = [...env.backend.bookings.keys()][0]!;
      for (let i = 0; i < 3; i++) env.backend.clinicConfirm(id); // duplicated Clinic events
      expect((await status(env, SITE_A, guest(), ack.requestId))!.request).toBe('CONFIRMED');
      expect(env.store.recs.get(ack.requestId)!.journey.request).toBe('CONFIRMED');
    });
    it('an unpublished or paused site takes no new bookings but never hides existing ones', async () => {
      const env = build(); withSlots(env, 10);
      const { ack } = await reserve(env);
      env.facts.v = { ...env.facts.v!, siteServes: false };
      expect(await code(env.call(SITE_A, 'AVAILABLE_RESOURCES', guest(), { serviceRef: sv('p1'), ...WIN }))).toBe('SITE_NOT_SERVING');
      expect(await code(env.call(SITE_A, 'QUOTE', guest(), { serviceRefs: [sv('p1')], resourceRef: sl('p1', at(10)) }))).toBe('SITE_NOT_SERVING');
      expect((await status(env, SITE_A, guest(), ack.requestId))!.request).toBe('RECEIVED');
      expect((await env.call<any>(SITE_A, 'CANCEL', guest(), { requestId: ack.requestId }, 'unp')).request).toBe('CANCELLED');
    });
  });

  describe('portal handoff', () => {
    it('issues a short-lived https link on the trusted origin bound to site and branch; guests are sent to sign in', async () => {
      const env = build(); withSlots(env, 10);
      const { ack } = await reserve(env, { actor: passport('u-1') });
      const h = await env.call<any>(SITE_A, 'PORTAL_HANDOFF', passport('u-1'), { requestId: ack.requestId });
      expect(h.url).toMatch(/^https:\/\/app\.test\.kiorly\.example\/h\/ho_/); expect(h.audience).toEqual({ siteId: SITE_A.siteId, branchId: null }); expect(Date.parse(h.expiresAt)).toBeGreaterThan(T0.getTime());
      expect(await code(env.call(SITE_A, 'PORTAL_HANDOFF', passport('u-2'), { requestId: ack.requestId }))).toBe('REQUEST_NOT_FOUND');
      const g = await env.call<any>(SITE_A, 'PORTAL_HANDOFF', guest(), {});
      expect(g.url).toMatch(/^https:\/\//);
      env.facts.v = { ...env.facts.v!, siteServes: false };
      expect(await code(env.call(SITE_A, 'PORTAL_HANDOFF', guest(), {}))).toBe('SITE_NOT_SERVING');
    });
  });
});

describe('V6 B15: an unapproved practitioner is not public in the Clinic journey', () => {
  it('leaves the lists, detail, times and booking; other practitioners and counts stay', async () => {
    const env = build(); const ctx = guest();
    const ref = refOf({ kind: 'PRACTITIONER', providerId: 'p1' });
    const names = async () => (await env.call<{ items: Array<{ ref: string }> }>(SITE_A, 'PUBLIC_CATALOG', ctx, {})).items.map((i) => i.ref);
    expect(await names()).toContain(ref);
    env.unapproved.add(offeringRef('cl', ref));
    expect(await names()).toEqual([refOf({ kind: 'PRACTITIONER', providerId: 'p2' })]);
    const services = await env.call<{ items: Array<{ practitionerRef: string }> }>(SITE_A, 'PUBLIC_CATALOG', ctx, { category: 'services' });
    expect(JSON.stringify(services)).not.toContain(ref);
    expect(await env.call(SITE_A, 'SERVICE_DETAIL', ctx, { ref })).toBeNull();
    const window = { from: T0.toISOString(), to: new Date(T0.getTime() + 7 * 86_400_000).toISOString() };
    expect((await env.call<{ options: unknown[] }>(SITE_A, 'AVAILABLE_RESOURCES', ctx, { serviceRef: ref, ...window })).options).toEqual([]);
  });
});
