import { AdapterError, checkAdapterDeclaration } from '../provider-sites/provider-sites-public';
import { LabSiteAdapter, LAB_OPERATIONS } from './lab-site.adapter';
import { mapLine, normaliseText, panelsAt, parseRef, refOf, searchTests, decideHome, deriveAxes, releaseView, syncJourney } from './lab-site-core';
import { newJourney } from '../provider-sites/provider-sites-public';
import { CATALOG, CONTACT, GUEST, PASSPORT, SITE_A, SITE_A_BRANCH2, SITE_B, at, buildWorld, slot, type World } from './lab-site.testkit';
import type { StaffScope } from './lab-site.service';
import type { CollectionType } from './lab-site-core';
import type { SiteScope } from './lab-site.ports';

const code = async (p: Promise<unknown>): Promise<string> => { try { await p; return 'OK'; } catch (e) { return e instanceof AdapterError ? `${e.code}:${String((e.detail as { code?: string } | undefined)?.code ?? '')}` : `ERR:${(e as Error).message}`; } };
const STAFF: StaffScope = { ...SITE_A, reviewerSub: 'staff-1' };
const WIN = { from: at(0, 0, 22), to: at(23, 0, 24) };
const testRef = (labId: string, c: string) => refOf({ kind: 'TEST', labId, code: c });
let n = 0; const key = () => `k-${++n}`;

/** The whole patient path for a catalogue order: choose tests, pick a time, quote, request. Returns the order id. */
async function order(w: World, o: { scope?: SiteScope; actor?: ReturnType<typeof GUEST>; lab?: string; codes?: string[]; type?: CollectionType; address?: Record<string, string>; k?: string } = {}) {
  const scope = o.scope ?? SITE_A; const lab = o.lab ?? 'lab-1'; const actor = o.actor ?? PASSPORT(); const type = o.type ?? 'WALK_IN';
  const refs = (o.codes ?? ['CBC']).map((c) => testRef(lab, c));
  const res = await w.call<{ options: Array<{ resourceRef: string }> }>(scope, 'AVAILABLE_RESOURCES', { serviceRef: refs[0], ...WIN, collectionType: type }, { actor });
  const q = await w.call<{ quoteId: string; total: { amountMinor: number } }>(scope, 'QUOTE', { serviceRefs: refs, resourceRef: res.options[0]!.resourceRef, ...(o.address ? { address: o.address } : {}) }, { actor });
  const ack = await w.call<{ requestId: string; state: string; paymentRequired: boolean }>(scope, 'REQUEST', { quoteId: q.quoteId, ...(actor.kind === 'GUEST' ? { contact: CONTACT } : {}), payload: { consent: true, ...(o.address ? { address: o.address } : {}) } }, { actor, key: o.k ?? key() });
  return { ack, q, orderId: ack.requestId };
}
const status = (w: World, id: string, actor = PASSPORT(), scope = SITE_A) => w.call<Record<string, any>>(scope, 'STATUS', { requestId: id }, { actor });
const bookingOf = (w: World, orderId: string) => w.store.orders.get(orderId)!.bookingId;

describe('V6-G laboratory adapter: declaration and gateway', () => {
  it('conforms to the V6-B contract and declares what the lab does itself', () => {
    const a = new LabSiteAdapter({} as never);
    expect(checkAdapterDeclaration(a)).toEqual([]);
    expect(LAB_OPERATIONS.CONFIRM.support).toBe('UNSUPPORTED');
    expect(LAB_OPERATIONS.FULFILLMENT.support).toBe('UNSUPPORTED');
  });
  it('refuses client prices at any depth and unsupported operations are typed, not faked', async () => {
    const w = buildWorld();
    expect(await code(w.call(SITE_A, 'QUOTE', { serviceRefs: [testRef('lab-1', 'CBC')], resourceRef: 'x', total: 1 }))).toMatch(/^CLIENT_PRICE_REJECTED/);
    expect(await code(w.call(SITE_A, 'CONFIRM', { requestId: 'x' }, { key: key() }))).toMatch(/^UNSUPPORTED/);
    expect(await code(w.call(SITE_A, 'FULFILLMENT', { requestId: 'x', step: 'COLLECT' }, { key: key() }))).toMatch(/^UNSUPPORTED/);
  });
});

describe('V6-G search: multilingual, aliases, panels, availability', () => {
  const rows = CATALOG('lab-1');
  it('finds a test by code, English name, Arabic name with diacritics and variants, French and Spanish aliases', () => {
    for (const q of ['cbc', 'Complete Blood Count', 'صورة دم كاملة', 'صُورَة دَم', 'numération formule sanguine', 'hemograma completo', 'full blood count']) expect(searchTests(rows, q).map((r) => r.code)).toContain('CBC');
    expect(searchTests(rows, 'سكر تراكمي').map((r) => r.code)[0]).toBe('HBA1C');
    expect(searchTests(rows, 'سكر صايم').map((r) => r.code)[0]).toBe('FBS');
    expect(searchTests(rows, 'sgpt').map((r) => r.code)).toContain('ALT');
    expect(searchTests(rows, 'zzz-nothing')).toEqual([]);
    expect(normaliseText('الهِيموجلوبين ١٢')).toBe('الهيموجلوبين 12');
  });
  it('lists branch availability, price, approved preparation and turnaround, and home collection per branch', async () => {
    const w = buildWorld();
    const r = await w.call<{ items: Array<Record<string, any>>; booking: { active: boolean } }>(SITE_A, 'PUBLIC_CATALOG', { search: 'fasting' });
    const fbs = r.items.filter((i) => i.code === 'FBS');
    expect(fbs.map((i) => i.branchRef).sort()).toEqual([refOf({ kind: 'BRANCH', labId: 'lab-1' }), refOf({ kind: 'BRANCH', labId: 'lab-2' })].sort());
    expect(fbs[0]).toMatchObject({ priceMinor: 8000, homeCollection: true, turnaroundHours: 24, preparation: { en: 'Fast for 8 to 10 hours; water is allowed', ar: 'صيام من 8 إلى 10 ساعات' } });
    expect(r.booking.active).toBe(true);
    const tsh = (await w.call<{ items: Array<Record<string, any>> }>(SITE_A, 'PUBLIC_CATALOG', { search: 'tsh' })).items[0]!;
    expect(tsh.homeCollection).toBe(false);
  });
  it('offers an approved panel only where the branch has every member test, priced from member prices', async () => {
    const w = buildWorld();
    w.lab.catalog.set('lab-2', CATALOG('lab-2').filter((t) => t.code !== 'HBA1C'));
    const r = await w.call<{ items: Array<Record<string, any>> }>(SITE_A, 'PUBLIC_CATALOG', { category: 'panels' });
    expect(r.items.filter((i) => i.name.en === 'Diabetes check').map((i) => i.branchRef)).toEqual([refOf({ kind: 'BRANCH', labId: 'lab-1' })]);
    expect(panelsAt(CATALOG('lab-1'), 'lab-1').map((p) => p.def.code)).toEqual(['CHECKUP_BASIC', 'DIABETES_CHECK']);
    const basic = r.items.find((i) => i.name.en === 'Basic health check')!;
    expect(basic.priceMinor).toBe(15000 + 8000 + 9000 + 9500);
  });
  it('reads refs safely: a forged or malformed ref is rejected', () => {
    expect(parseRef('ts.x.y')).toBeNull(); expect(parseRef(refOf({ kind: 'TEST', labId: 'a b', code: 'c' }))).toBeNull(); expect(parseRef({})).toBeNull();
    expect(parseRef(refOf({ kind: 'SLOT', labId: 'lab-1', collectionType: 'HOME', startsAt: at(9), endsAt: at(8) }))).toBeNull();
  });
});

describe('V6-G inactive storefront', () => {
  it('a published page with booking switched off shows inactive and refuses to quote or request', async () => {
    const w = buildWorld(); w.lab.bookingsOn = false;
    const cat = await w.call<{ booking: { active: boolean; reason: string } }>(SITE_A, 'PUBLIC_CATALOG', {});
    expect(cat.booking).toEqual({ active: false, reason: 'BOOKINGS_SWITCHED_OFF' });
    expect(await code(w.call(SITE_A, 'AVAILABLE_RESOURCES', { serviceRef: testRef('lab-1', 'CBC'), ...WIN }))).toBe('ADAPTER_FAILED:BOOKING_INACTIVE');
    expect(await code(w.call(SITE_A, 'QUOTE', { serviceRefs: [testRef('lab-1', 'CBC')], resourceRef: refOf({ kind: 'SLOT', labId: 'lab-1', collectionType: 'WALK_IN', startsAt: at(9), endsAt: at(10) }) }))).toBe('ADAPTER_FAILED:BOOKING_INACTIVE');
    w.lab.bookingsOn = true; w.serves.set('site-a', false);
    expect((await w.call<{ booking: { active: boolean; reason: string } }>(SITE_A, 'PUBLIC_CATALOG', {})).booking).toEqual({ active: false, reason: 'SITE_NOT_SERVING' });
  });
  it('a site with no connected laboratory answers LAB_NOT_CONNECTED', async () => {
    const w = buildWorld(); w.lab.scopes.delete('site-a');
    expect(await code(w.call(SITE_A, 'PUBLIC_CATALOG', {}))).toBe('ADAPTER_FAILED:LAB_NOT_CONNECTED');
  });
});

describe('V6-G order journey: quote, request, payment, collection, release', () => {
  it('prices on the server with an itemised quote; payment pending is not paid, request received is not confirmed', async () => {
    const w = buildWorld();
    const { q, ack, orderId } = await order(w, { codes: ['CBC', 'FBS'] });
    expect(q.total.amountMinor).toBe(23000);
    expect(ack).toMatchObject({ state: 'RECEIVED', paymentRequired: true });
    let s = await status(w, orderId);
    expect(s).toMatchObject({ request: 'RECEIVED', payment: 'PENDING', fulfillment: 'NOT_STARTED', release: 'NOT_RELEASED' });
    expect(s.outstandingTasks).toContain('PAY');
    expect(s.source).toEqual({ channel: 'DIRECT', commercialSource: 'STOREFRONT' });
    const ref = await w.call<{ reference: string; provider: string }>(SITE_A, 'PAYMENT_REFERENCE', { requestId: orderId }, { actor: PASSPORT(), key: key() });
    expect(ref.provider).toBe('kiorly-pay');
    w.lab.labPay(bookingOf(w, orderId));
    s = await status(w, orderId);
    expect(s).toMatchObject({ request: 'CONFIRMED', payment: 'PAID', fulfillment: 'NOT_STARTED' });
    expect(s.outstandingTasks).toEqual(expect.arrayContaining(['VISIT_BRANCH_FOR_COLLECTION', 'FOLLOW_PREPARATION']));
    expect(s.preparation).toEqual(['Fast for 8 to 10 hours; water is allowed']);
    expect(s.estimatedTurnaroundHours).toBe(24);
    expect(w.lab.orders).toHaveLength(1);
  });
  it('home collection includes the lab travel fee in the total and lists it as a mandatory fee', async () => {
    const w = buildWorld();
    const addr = { line1: '12 Fictional Street', governorate: 'Cairo', area: 'Nasr City' };
    const res = await w.call<{ options: Array<{ resourceRef: string }> }>(SITE_A, 'AVAILABLE_RESOURCES', { serviceRef: testRef('lab-1', 'CBC'), ...WIN, collectionType: 'HOME' }, { actor: PASSPORT() });
    const q = await w.call<any>(SITE_A, 'QUOTE', { serviceRefs: [testRef('lab-1', 'CBC')], resourceRef: res.options[0]!.resourceRef, address: addr }, { actor: PASSPORT() });
    expect(q.mandatoryFees).toEqual([{ code: 'HOME_COLLECTION', amount: { amountMinor: 5000, currency: 'EGP' } }]);
    expect(q.total.amountMinor).toBe(20000);
    expect(q.lines).toHaveLength(1);
  });
  it('unsupported home address: outside the declared service area, missing address, or a test the lab cannot collect at home', async () => {
    const w = buildWorld(); w.lab.coverage.set('lab-1', { governorates: ['Cairo', 'Giza'], areas: { Giza: ['Dokki'] } });
    const ask = async (codes: string[], address?: Record<string, string>) => {
      const res = await w.call<{ options: Array<{ resourceRef: string }> }>(SITE_A, 'AVAILABLE_RESOURCES', { serviceRef: testRef('lab-1', codes[0]!), ...WIN, collectionType: 'HOME' }, { actor: PASSPORT() });
      return code(w.call(SITE_A, 'QUOTE', { serviceRefs: codes.map((c) => testRef('lab-1', c)), resourceRef: res.options[0]?.resourceRef, ...(address ? { address } : {}) }, { actor: PASSPORT() }));
    };
    expect(await ask(['CBC'], { line1: '5 Fictional Road', governorate: 'Alexandria' })).toBe('ADAPTER_FAILED:HOME_ADDRESS_UNSUPPORTED');
    expect(await ask(['CBC'], { line1: '5 Fictional Road', governorate: 'Giza', area: 'Haram' })).toBe('ADAPTER_FAILED:HOME_ADDRESS_UNSUPPORTED');
    expect(await ask(['CBC'])).toBe('ADAPTER_FAILED:HOME_ADDRESS_REQUIRED');
    expect(await ask(['CBC'], { line1: '5 Fictional Road', governorate: 'Giza', area: 'Dokki' })).toBe('OK');
    expect(decideHome({ line1: 'x street', governorate: 'Cairo' }, true, null)).toEqual({ ok: true, verifiedBy: 'LAB_AT_ORDER' });
    // TSH cannot be collected at home: the resource list is empty and says so
    const r = await w.call<{ options: unknown[]; homeOffered: boolean }>(SITE_A, 'AVAILABLE_RESOURCES', { serviceRef: testRef('lab-1', 'TSH'), ...WIN, collectionType: 'HOME' }, { actor: PASSPORT() });
    expect(r).toMatchObject({ options: [], homeOffered: false });
  });
  it('the address on the order must be the address that was quoted', async () => {
    const w = buildWorld();
    const res = await w.call<{ options: Array<{ resourceRef: string }> }>(SITE_A, 'AVAILABLE_RESOURCES', { serviceRef: testRef('lab-1', 'CBC'), ...WIN, collectionType: 'HOME' }, { actor: PASSPORT() });
    const q = await w.call<{ quoteId: string }>(SITE_A, 'QUOTE', { serviceRefs: [testRef('lab-1', 'CBC')], resourceRef: res.options[0]!.resourceRef, address: { line1: '1 Quoted Street', governorate: 'Cairo' } }, { actor: PASSPORT() });
    expect(await code(w.call(SITE_A, 'REQUEST', { quoteId: q.quoteId, payload: { consent: true, address: { line1: '99 Other Street', governorate: 'Cairo' } } }, { actor: PASSPORT(), key: key() }))).toBe('ADAPTER_FAILED:ADDRESS_CHANGED');
    expect(w.lab.bookCalls).toBe(0);
  });
  it('a price change at the lab after the quote refuses the order and shows the new total', async () => {
    const w = buildWorld();
    const res = await w.call<{ options: Array<{ resourceRef: string }> }>(SITE_A, 'AVAILABLE_RESOURCES', { serviceRef: testRef('lab-1', 'CBC'), ...WIN }, { actor: PASSPORT() });
    const q = await w.call<{ quoteId: string }>(SITE_A, 'QUOTE', { serviceRefs: [testRef('lab-1', 'CBC')], resourceRef: res.options[0]!.resourceRef }, { actor: PASSPORT() });
    w.lab.catalog.get('lab-1')!.find((t) => t.code === 'CBC')!.priceMinor = 99_000;
    const e = await w.call(SITE_A, 'REQUEST', { quoteId: q.quoteId, payload: { consent: true } }, { actor: PASSPORT(), key: key() }).catch((x) => x as AdapterError);
    expect((e as AdapterError).detail).toMatchObject({ code: 'QUOTE_STALE', total: { amountMinor: 99_000 } });
  });
  it('requires consent, and a guest needs a valid name and phone', async () => {
    const w = buildWorld();
    const res = await w.call<{ options: Array<{ resourceRef: string }> }>(SITE_A, 'AVAILABLE_RESOURCES', { serviceRef: testRef('lab-1', 'CBC'), ...WIN });
    const q = await w.call<{ quoteId: string }>(SITE_A, 'QUOTE', { serviceRefs: [testRef('lab-1', 'CBC')], resourceRef: res.options[0]!.resourceRef });
    expect(await code(w.call(SITE_A, 'REQUEST', { quoteId: q.quoteId, contact: CONTACT, payload: {} }, { key: key() }))).toBe('ADAPTER_FAILED:CONSENT_REQUIRED');
    expect(await code(w.call(SITE_A, 'REQUEST', { quoteId: q.quoteId, payload: { consent: true } }, { key: key() }))).toBe('ADAPTER_FAILED:CONTACT_REQUIRED');
    expect(await code(w.call(SITE_A, 'REQUEST', { quoteId: q.quoteId, contact: { name: 'A', phone: '12' }, payload: { consent: true } }, { key: key() }))).toBe('ADAPTER_FAILED:CONTACT_INVALID');
  });
  it('delegates are not served on this site yet (declared, not faked)', async () => {
    const w = buildWorld();
    expect(await code(w.call(SITE_A, 'QUOTE', { serviceRefs: [testRef('lab-1', 'CBC')], resourceRef: 'x' }, { actor: { kind: 'DELEGATE', subjectId: 'd1' } }))).toBe('ADAPTER_FAILED:DELEGATE_NOT_SUPPORTED');
  });

  it('pending result: collected and in the lab is in progress and never released; staff never see a result before authorisation', async () => {
    const w = buildWorld(); const { orderId } = await order(w); const b = bookingOf(w, orderId);
    w.lab.labPay(b); w.lab.labCollect(b);
    let s = await status(w, orderId);
    expect(s).toMatchObject({ fulfillment: 'IN_PROGRESS', release: 'NOT_RELEASED' });
    expect(s.result).toMatchObject({ state: 'PENDING', current: null });
    expect(s.outstandingTasks).toContain('AWAIT_RESULT');
    await w.svc.applyLabEvent({ eventId: 'e1', bookingId: b, type: 'STATUS', nextStatus: 'IN_LAB' });
    await w.svc.applyLabEvent({ eventId: 'e2', bookingId: b, type: 'STATUS', nextStatus: 'VALIDATED' });
    s = await status(w, orderId);
    expect(s).toMatchObject({ fulfillment: 'PREPARED', release: 'NOT_RELEASED' });
    expect(s.result.state).toBe('PENDING');
  });
  it('completed is not released: results released by the lab complete the order and expose only the authorised version', async () => {
    const w = buildWorld(); const { orderId } = await order(w); const b = bookingOf(w, orderId);
    w.lab.labPay(b); w.lab.labCollect(b);
    w.lab.labRelease(b, 1);
    const s = await status(w, orderId);
    expect(s).toMatchObject({ request: 'CONFIRMED', payment: 'PAID', fulfillment: 'COMPLETED', release: 'RELEASED' });
    expect(s.result).toMatchObject({ state: 'RELEASED', current: { recordId: `rep_${b}_1`, version: 1 }, supersededVersions: [], corrected: false });
    expect(JSON.stringify(s)).not.toMatch(/secureLink|payloadEnc/);
  });
  it('corrected released report: the newest authorised version is current, the older one is listed as superseded', async () => {
    const w = buildWorld(); const { orderId } = await order(w); const b = bookingOf(w, orderId);
    w.lab.labPay(b); w.lab.labCollect(b); w.lab.labRelease(b, 1);
    expect((await status(w, orderId)).result.current.version).toBe(1);
    w.lab.labRelease(b, 2);
    const s = await status(w, orderId);
    expect(s.result).toMatchObject({ state: 'RELEASED', current: { version: 2 }, supersededVersions: [1], corrected: true });
    expect(s.release).toBe('RELEASED');
  });
  it('a withdrawn version is never offered; withdrawal of the only version returns the release axis to withdrawn, a later version restores it', async () => {
    const w = buildWorld(); const { orderId } = await order(w); const b = bookingOf(w, orderId);
    w.lab.labPay(b); w.lab.labCollect(b); w.lab.labRelease(b, 1);
    await status(w, orderId);
    w.lab.labWithdraw(b, 1);
    let s = await status(w, orderId);
    expect(s.release).toBe('WITHDRAWN'); expect(s.result).toMatchObject({ state: 'WITHDRAWN', current: null, withdrawnVersions: [1] });
    w.lab.labRelease(b, 2);
    s = await status(w, orderId);
    expect(s.release).toBe('RELEASED'); expect(s.result.current.version).toBe(2);
  });
  it('return to the referring clinician: a Clinic-issued electronic order reports that the released result also goes back to the clinician', async () => {
    const w = buildWorld(); const sub = 'u-pat-1';
    const rec = w.lab.addRecord(sub, 'LAB_ORDER', [{ code: 'CBC', name: null }], 'clinic-77');
    const ack = await w.call<{ requestId: string }>(SITE_A, 'REQUEST', { payload: { serviceRequest: { channel: 'PASSPORT_IMPORT', consent: true, recordId: rec, branchRef: refOf({ kind: 'BRANCH', labId: 'lab-1' }) } } }, { actor: PASSPORT(sub), key: key() });
    await w.svc.approveRequest(STAFF, { requestId: ack.requestId });
    const res = await w.call<{ options: Array<{ resourceRef: string }> }>(SITE_A, 'AVAILABLE_RESOURCES', { serviceRef: refOf({ kind: 'REQUEST', requestId: ack.requestId }), ...WIN }, { actor: PASSPORT(sub) });
    const q = await w.call<{ quoteId: string; reviewedBy: string }>(SITE_A, 'QUOTE', { serviceRefs: [refOf({ kind: 'REQUEST', requestId: ack.requestId })], resourceRef: res.options[0]!.resourceRef }, { actor: PASSPORT(sub) });
    expect(q.reviewedBy).toBe('STAFF');
    const o = await w.call<{ requestId: string }>(SITE_A, 'REQUEST', { quoteId: q.quoteId, payload: { consent: true } }, { actor: PASSPORT(sub), key: key() });
    const b = bookingOf(w, o.requestId); expect(w.lab.bookings.get(b)!.labOrderId).toBe(`lo_${rec}`);
    w.lab.labPay(b); w.lab.labCollect(b);
    expect((await status(w, o.requestId, PASSPORT(sub))).referrer).toMatchObject({ applies: true, returned: false });
    w.lab.labRelease(b, 1);
    expect((await status(w, o.requestId, PASSPORT(sub))).referrer).toMatchObject({ applies: true, returned: true });
  });
});

describe('V6-G specimen workflow: missed visit, rejection and recollection', () => {
  it('specimen rejection: the order needs a recollection, never shows a result, and recovers when the specimen is recollected', async () => {
    const w = buildWorld(); const { orderId } = await order(w); const b = bookingOf(w, orderId);
    w.lab.labPay(b); w.lab.labCollect(b);
    expect(await w.svc.applyLabEvent({ eventId: 'r1', bookingId: b, type: 'SPECIMEN_REJECTED', reasonCode: 'HAEMOLYSED' })).toBe('APPLIED');
    let s = await status(w, orderId);
    expect(s).toMatchObject({ request: 'CONFIRMED', fulfillment: 'FAILED', release: 'NOT_RELEASED' });
    expect(s.specimen).toEqual({ state: 'REJECTED_RECOLLECTION_REQUIRED', rejections: 1, reasonCode: 'HAEMOLYSED' });
    expect(s.outstandingTasks).toContain('ATTEND_RECOLLECTION');
    expect(await w.svc.applyLabEvent({ eventId: 'r1', bookingId: b, type: 'SPECIMEN_REJECTED', reasonCode: 'HAEMOLYSED' })).toBe('DUPLICATE');
    expect((await status(w, orderId)).specimen.rejections).toBe(1);
    await w.svc.applyLabEvent({ eventId: 'r2', bookingId: b, type: 'RECOLLECTED' });
    s = await status(w, orderId);
    expect(s.fulfillment).toBe('IN_PROGRESS'); expect(s.specimen.state).toBe('COLLECTED'); expect(s.specimen.reasonCode).toBeNull();
    w.lab.labRelease(b, 1);
    expect((await status(w, orderId)).fulfillment).toBe('COMPLETED');
  });
  it('an unknown rejection reason is stored as OTHER (no free text reaches a patient) and a late rejection after release is ignored', async () => {
    const w = buildWorld(); const { orderId } = await order(w); const b = bookingOf(w, orderId);
    w.lab.labPay(b); w.lab.labCollect(b);
    await w.svc.applyLabEvent({ eventId: 'r1', bookingId: b, type: 'SPECIMEN_REJECTED', reasonCode: 'patient John said wrong tube' });
    expect((await status(w, orderId)).specimen.reasonCode).toBe('OTHER');
    await w.svc.applyLabEvent({ eventId: 'r2', bookingId: b, type: 'RECOLLECTED' });
    w.lab.labRelease(b, 1); await status(w, orderId);
    await w.svc.applyLabEvent({ eventId: 's1', bookingId: b, type: 'STATUS', nextStatus: 'RELEASED' });
    expect(await w.svc.applyLabEvent({ eventId: 'r3', bookingId: b, type: 'SPECIMEN_REJECTED', reasonCode: 'CLOTTED' })).toBe('STALE');
    expect((await status(w, orderId)).fulfillment).toBe('COMPLETED');
  });
  it('out-of-order status events never move the order backwards and unknown bookings are ignored', async () => {
    const w = buildWorld(); const { orderId } = await order(w); const b = bookingOf(w, orderId);
    w.lab.labPay(b);
    await w.svc.applyLabEvent({ eventId: 'a', bookingId: b, type: 'STATUS', nextStatus: 'IN_LAB' });
    expect(await w.svc.applyLabEvent({ eventId: 'b', bookingId: b, type: 'STATUS', nextStatus: 'COLLECTED' })).toBe('STALE');
    expect(w.store.orders.get(orderId)!.labStatus).toBe('IN_LAB');
    expect(await w.svc.applyLabEvent({ eventId: 'c', bookingId: 'nope', type: 'STATUS', nextStatus: 'IN_LAB' })).toBe('UNKNOWN_ORDER');
  });
  it('missed visit: after the window and grace the order shows the visit was missed and offers a rebook; a rebook of an active order is refused', async () => {
    const w = buildWorld(); const { orderId } = await order(w); const b = bookingOf(w, orderId);
    w.lab.labPay(b);
    expect((await status(w, orderId)).collection.missed).toBe(false);
    expect(await code(w.call(SITE_A, 'REQUEST', { quoteId: (await quoteAgain(w)).quoteId, payload: { consent: true, rebookOf: orderId } }, { actor: PASSPORT(), key: key() }))).toBe('ADAPTER_FAILED:REBOOK_NOT_ALLOWED');
    w.clock.now = new Date(Date.parse(at(10, 0, 22)) + 2 * 3_600_000);
    const s = await status(w, orderId);
    expect(s).toMatchObject({ fulfillment: 'FAILED', collection: { missed: true }, specimen: { state: 'MISSED' } });
    expect(s.outstandingTasks).toContain('REBOOK_COLLECTION'); expect(s.actions).toContain('REBOOK');
    w.clock.now = T0b();
    const again = await quoteAgain(w, 10);
    w.clock.now = new Date(Date.parse(at(10, 0, 22)) + 2 * 3_600_000);
    const o2 = await w.call<{ requestId: string }>(SITE_A, 'REQUEST', { quoteId: again.quoteId, payload: { consent: true, rebookOf: orderId } }, { actor: PASSPORT(), key: key() }).catch((e) => e as AdapterError);
    // the quote was priced earlier and has expired by now: a fresh quote is needed, never a stale price
    expect((o2 as AdapterError).detail).toMatchObject({ code: 'QUOTE_EXPIRED' });
  });
  it('a booking already collected can no longer be cancelled; one not yet collected is cancelled and refunded once', async () => {
    const w = buildWorld(); const a = await order(w); const bk = bookingOf(w, a.orderId);
    w.lab.labPay(bk); w.lab.labCollect(bk);
    expect(await code(w.call(SITE_A, 'CANCEL', { requestId: a.orderId }, { actor: PASSPORT(), key: key() }))).toBe('ADAPTER_FAILED:LAB_BOOKING_NOT_CANCELLABLE');
    const w2 = buildWorld(); const b = await order(w2); const bk2 = bookingOf(w2, b.orderId); w2.lab.labPay(bk2);
    const s = await w2.call<Record<string, any>>(SITE_A, 'CANCEL', { requestId: b.orderId }, { actor: PASSPORT(), key: key() });
    expect(s).toMatchObject({ request: 'CANCELLED', payment: 'REFUNDED' });
    await w2.call(SITE_A, 'CANCEL', { requestId: b.orderId }, { actor: PASSPORT(), key: key() });
    expect(w2.lab.refunds).toEqual([bk2]);
  });
});
const T0b = () => new Date('2026-12-21T08:00:00Z');
async function quoteAgain(w: World, hour = 11) {
  const res = await w.call<{ options: Array<{ resourceRef: string; startsAt: string }> }>(SITE_A, 'AVAILABLE_RESOURCES', { serviceRef: testRef('lab-1', 'CBC'), ...WIN }, { actor: PASSPORT() });
  const opt = res.options.find((o) => o.startsAt === at(hour, 0, 22)) ?? res.options[0]!;
  return w.call<{ quoteId: string }>(SITE_A, 'QUOTE', { serviceRefs: [testRef('lab-1', 'CBC')], resourceRef: opt.resourceRef }, { actor: PASSPORT() });
}

describe('V6-G idempotency and duplicates', () => {
  it('idempotent replay: the same key and quote answers the same order and creates one booking', async () => {
    const w = buildWorld();
    const res = await w.call<{ options: Array<{ resourceRef: string }> }>(SITE_A, 'AVAILABLE_RESOURCES', { serviceRef: testRef('lab-1', 'CBC'), ...WIN }, { actor: PASSPORT() });
    const q = await w.call<{ quoteId: string }>(SITE_A, 'QUOTE', { serviceRefs: [testRef('lab-1', 'CBC')], resourceRef: res.options[0]!.resourceRef }, { actor: PASSPORT() });
    const a = await w.call<{ requestId: string }>(SITE_A, 'REQUEST', { quoteId: q.quoteId, payload: { consent: true } }, { actor: PASSPORT(), key: 'same' });
    const b = await w.call<{ requestId: string }>(SITE_A, 'REQUEST', { quoteId: q.quoteId, payload: { consent: true } }, { actor: PASSPORT(), key: 'same' });
    expect(b).toEqual(a); expect(w.lab.bookCalls).toBe(1);
    expect(await code(w.call(SITE_A, 'REQUEST', { quoteId: q.quoteId, payload: { consent: true, x: 1 } }, { actor: PASSPORT(), key: 'same' }))).toBe('IDEMPOTENCY_MISMATCH:');
  });
  it('duplicate submission with a NEW key for the same quote returns the first order and creates no second booking', async () => {
    const w = buildWorld();
    const res = await w.call<{ options: Array<{ resourceRef: string }> }>(SITE_A, 'AVAILABLE_RESOURCES', { serviceRef: testRef('lab-1', 'CBC'), ...WIN }, { actor: PASSPORT() });
    const q = await w.call<{ quoteId: string }>(SITE_A, 'QUOTE', { serviceRefs: [testRef('lab-1', 'CBC')], resourceRef: res.options[0]!.resourceRef }, { actor: PASSPORT() });
    const a = await w.call<{ requestId: string }>(SITE_A, 'REQUEST', { quoteId: q.quoteId, payload: { consent: true } }, { actor: PASSPORT(), key: 'k1' });
    const b = await w.call<{ requestId: string }>(SITE_A, 'REQUEST', { quoteId: q.quoteId, payload: { consent: true } }, { actor: PASSPORT(), key: 'k2' });
    expect(b.requestId).toBe(a.requestId); expect(w.lab.bookCalls).toBe(1); expect(w.store.orders.size).toBe(1);
  });
  it('a slot taken by someone else at the lab answers SLOT_UNAVAILABLE with alternatives', async () => {
    const w = buildWorld();
    const res = await w.call<{ options: Array<{ resourceRef: string; startsAt: string }> }>(SITE_A, 'AVAILABLE_RESOURCES', { serviceRef: testRef('lab-1', 'CBC'), ...WIN }, { actor: PASSPORT() });
    const q = await w.call<{ quoteId: string }>(SITE_A, 'QUOTE', { serviceRefs: [testRef('lab-1', 'CBC')], resourceRef: res.options[0]!.resourceRef }, { actor: PASSPORT() });
    w.lab.bookings.set('walkin', { bookingId: 'walkin', sub: 'x', labId: 'lab-1', status: 'SUBMITTED', collectionType: 'WALK_IN', slotStartsAt: res.options[0]!.startsAt, slotEndsAt: at(10, 0, 22), tests: [], subtotalMinor: 0, collectionFeeMinor: 0, totalMinor: 0, currency: 'EGP', payment: { paymentId: null, status: null, checkoutUrl: null }, rejectionReason: null, labOrderId: null, partnerOrderId: null, origin: 'STANDALONE' });
    const e = await w.call(SITE_A, 'REQUEST', { quoteId: q.quoteId, payload: { consent: true } }, { actor: PASSPORT(), key: key() }).catch((x) => x as AdapterError);
    expect((e as AdapterError).detail).toMatchObject({ code: 'SLOT_UNAVAILABLE' });
    expect(((e as AdapterError).detail as { alternatives: unknown[] }).alternatives.length).toBeGreaterThan(0);
  });
});

describe('V6-G service request: upload or Passport import, partial sharing, staff review', () => {
  const branch = refOf({ kind: 'BRANCH', labId: 'lab-1' });
  const upload = (lines: Array<{ text?: string; code?: string }>) => ({ serviceRequest: { channel: 'UPLOAD', consent: true, branchRef: branch, document: { fileName: 'request.pdf', mimeType: 'application/pdf', contentBase64: 'JVBERi0xLjQK' }, lines } });
  it('upload preserves the original document and source and routes only unambiguous lines automatically', async () => {
    const w = buildWorld();
    const ack = await w.call<{ requestId: string; state: string }>(SITE_A, 'REQUEST', { contact: CONTACT, payload: upload([{ text: 'Complete Blood Count' }, { code: 'FBS' }, { text: 'full blood count' }, { text: 'thyroid' }, { text: '???' }]) }, { key: key() });
    expect(ack.state).toBe('UNDER_REVIEW');
    const r = [...w.store.requests.values()][0]!;
    expect(r.original).toMatchObject({ kind: 'UPLOAD', fileName: 'request.pdf', mimeType: 'application/pdf' }); expect(r.original.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(r.source.channel).toBe('UPLOAD');
    const by = Object.fromEntries(r.lines.map((l) => [l.text ?? l.code, l]));
    expect(by['Complete Blood Count']).toMatchObject({ status: 'MAPPED', mappedCode: 'CBC', basis: 'EXACT_NAME' });
    expect(by['FBS']).toMatchObject({ status: 'MAPPED', mappedCode: 'FBS', basis: 'EXACT_CODE' });
    expect(by['full blood count']).toMatchObject({ status: 'NEEDS_STAFF', reason: 'ALIAS_ONLY', mappedCode: null, candidates: ['CBC'] });
    expect(by['thyroid']).toMatchObject({ status: 'NEEDS_STAFF', mappedCode: null });
    expect(by['???']).toMatchObject({ status: 'NEEDS_STAFF', reason: 'EMPTY_LINE' });
    expect(r.state).toBe('NEEDS_STAFF');
  });
  it('an ambiguous name (two tests, one name) goes to staff, never an automatic pick', () => {
    const rows = [...CATALOG('lab-1'), { ...CATALOG('lab-1')[0]!, code: 'CBC2', name: 'Complete Blood Count' }];
    expect(mapLine({ text: 'complete blood count' }, rows)).toMatchObject({ status: 'NEEDS_STAFF', reason: 'AMBIGUOUS', candidates: ['CBC', 'CBC2'] });
    expect(mapLine({}, rows)).toMatchObject({ reason: 'EMPTY_LINE' });
  });
  it('a quote is refused until staff approved the request; staff resolve ambiguous lines and the quote lists only approved tests', async () => {
    const w = buildWorld();
    const ack = await w.call<{ requestId: string }>(SITE_A, 'REQUEST', { contact: CONTACT, payload: upload([{ text: 'Complete Blood Count' }, { text: 'full blood count' }, { text: 'unreadable' }]) }, { key: key() });
    const rq = refOf({ kind: 'REQUEST', requestId: ack.requestId });
    const ask = () => w.call(SITE_A, 'AVAILABLE_RESOURCES', { serviceRef: rq, ...WIN }, { actor: GUEST() });
    expect(await code(ask())).toBe('ADAPTER_FAILED:REQUEST_NOT_REVIEWED');
    await expect(w.svc.approveRequest(STAFF, { requestId: ack.requestId })).rejects.toMatchObject({ code: 'LINES_UNRESOLVED' });
    await w.svc.resolveLine(STAFF, { requestId: ack.requestId, lineId: 'l2', decision: { kind: 'MAP', code: 'CBC' } });
    await w.svc.resolveLine(STAFF, { requestId: ack.requestId, lineId: 'l3', decision: { kind: 'DECLINE' } });
    await w.svc.approveRequest(STAFF, { requestId: ack.requestId });
    const res = await w.call<{ options: Array<{ resourceRef: string }> }>(SITE_A, 'AVAILABLE_RESOURCES', { serviceRef: rq, ...WIN }, { actor: GUEST() });
    const q = await w.call<{ lines: Array<{ code: string }>; total: { amountMinor: number }; reviewedBy: string }>(SITE_A, 'QUOTE', { serviceRefs: [rq], resourceRef: res.options[0]!.resourceRef }, { actor: GUEST() });
    expect(q.lines.map((l) => l.code)).toEqual(['CBC']); expect(q.total.amountMinor).toBe(15000); expect(q.reviewedBy).toBe('STAFF');
    expect([...w.store.requests.values()][0]!.lines.find((l) => l.lineId === 'l2')).toMatchObject({ status: 'STAFF_MAPPED', decidedBy: 'staff-1' });
  });
  it('staff cannot map to a test the branch does not offer, and a change after approval returns the request to review', async () => {
    const w = buildWorld();
    const ack = await w.call<{ requestId: string }>(SITE_A, 'REQUEST', { contact: CONTACT, payload: upload([{ text: 'Complete Blood Count' }, { text: 'x-ray' }]) }, { key: key() });
    await expect(w.svc.resolveLine(STAFF, { requestId: ack.requestId, lineId: 'l2', decision: { kind: 'MAP', code: 'NOPE' } })).rejects.toMatchObject({ code: 'CODE_NOT_OFFERED' });
    await w.svc.resolveLine(STAFF, { requestId: ack.requestId, lineId: 'l2', decision: { kind: 'DECLINE' } });
    const ok = await w.svc.approveRequest(STAFF, { requestId: ack.requestId }); expect(ok.state).toBe('APPROVED');
    const back = await w.svc.resolveLine(STAFF, { requestId: ack.requestId, lineId: 'l1', decision: { kind: 'MAP', code: 'FBS' } });
    expect(back.state).toBe('RECEIVED'); expect(back.reviewedBy).toBeNull();
  });
  it('partial sharing: a Passport import shares only the lines the patient selected and records how many were withheld', async () => {
    const w = buildWorld(); const sub = 'u-pat-1';
    const rec = w.lab.addRecord(sub, 'LAB_ORDER', [{ code: 'CBC', name: null }, { code: 'HBA1C', name: null }, { code: 'TSH', name: null }]);
    const ack = await w.call<{ requestId: string }>(SITE_A, 'REQUEST', { payload: { serviceRequest: { channel: 'PASSPORT_IMPORT', consent: true, recordId: rec, selectedIndexes: [0, 2], branchRef: branch } } }, { actor: PASSPORT(sub), key: key() });
    const r = w.store.requests.get(ack.requestId)!;
    expect(r.lines.map((l) => l.mappedCode)).toEqual(['CBC', 'TSH']); expect(r.withheldCount).toBe(1);
    expect(JSON.stringify(r)).not.toContain('HBA1C');
    expect(r.source).toMatchObject({ channel: 'PASSPORT_IMPORT', sourceRef: rec }); expect(r.original.recordId).toBe(rec);
    expect(await code(w.call(SITE_A, 'REQUEST', { payload: { serviceRequest: { channel: 'PASSPORT_IMPORT', consent: true, recordId: rec, selectedIndexes: [], branchRef: branch } } }, { actor: PASSPORT(sub), key: key() }))).toBe('ADAPTER_FAILED:NOTHING_SHARED');
  });
  it('Passport import needs a Passport, the patient\'s own record, a live order, and consent', async () => {
    const w = buildWorld(); const rec = w.lab.addRecord('u-pat-1', 'LAB_ORDER', [{ code: 'CBC', name: null }]);
    const imp = (actor: ReturnType<typeof GUEST>, recordId: string, extra = {}) => w.call(SITE_A, 'REQUEST', { contact: CONTACT, payload: { serviceRequest: { channel: 'PASSPORT_IMPORT', consent: true, recordId, branchRef: branch, ...extra } } }, { actor, key: key() });
    expect(await code(imp(GUEST(), rec))).toBe('ADAPTER_FAILED:PASSPORT_REQUIRED');
    expect(await code(imp(PASSPORT('u-other'), rec))).toBe('ADAPTER_FAILED:SOURCE_NOT_FOUND');
    expect(await code(imp(PASSPORT('u-pat-1'), rec, { consent: false }))).toBe('ADAPTER_FAILED:CONSENT_REQUIRED');
    w.lab.records.get(rec)!.status = 'CANCELLED';
    expect(await code(imp(PASSPORT('u-pat-1'), rec))).toBe('ADAPTER_FAILED:SOURCE_NOT_ACTIVE');
  });
  it('revoked request: staff lose access, a quote or order from it is refused, and the original and source stay unchanged', async () => {
    const w = buildWorld();
    const ack = await w.call<{ requestId: string }>(SITE_A, 'REQUEST', { contact: CONTACT, payload: upload([{ text: 'Complete Blood Count' }]) }, { key: key() });
    await w.svc.approveRequest(STAFF, { requestId: ack.requestId });
    const before = JSON.stringify([...w.store.requests.values()][0]!.original);
    const s = await w.call<Record<string, any>>(SITE_A, 'CANCEL', { requestId: ack.requestId }, { actor: GUEST(), key: key() });
    expect(s).toMatchObject({ request: 'CANCELLED', serviceRequest: { state: 'REVOKED', staffAccess: false } });
    expect(s.lines[0].text).toBeNull();
    expect(JSON.stringify([...w.store.requests.values()][0]!.original)).toBe(before);
    const rq = refOf({ kind: 'REQUEST', requestId: ack.requestId });
    expect(await code(w.call(SITE_A, 'AVAILABLE_RESOURCES', { serviceRef: rq, ...WIN }, { actor: GUEST() }))).toBe('ADAPTER_FAILED:REQUEST_REVOKED');
    await expect(w.svc.approveRequest(STAFF, { requestId: ack.requestId })).rejects.toMatchObject({ code: 'REQUEST_REVOKED' });
    await expect(w.svc.resolveLine(STAFF, { requestId: ack.requestId, lineId: 'l1', decision: { kind: 'DECLINE' } })).rejects.toMatchObject({ code: 'REQUEST_REVOKED' });
    expect(await w.svc.reviewQueue(STAFF)).toEqual([]);
  });
  it('revoking after a quote was taken refuses the order and creates no booking', async () => {
    const w = buildWorld();
    const ack = await w.call<{ requestId: string }>(SITE_A, 'REQUEST', { contact: CONTACT, payload: upload([{ text: 'Complete Blood Count' }]) }, { key: key() });
    await w.svc.approveRequest(STAFF, { requestId: ack.requestId });
    const rq = refOf({ kind: 'REQUEST', requestId: ack.requestId });
    const res = await w.call<{ options: Array<{ resourceRef: string }> }>(SITE_A, 'AVAILABLE_RESOURCES', { serviceRef: rq, ...WIN }, { actor: GUEST() });
    const q = await w.call<{ quoteId: string }>(SITE_A, 'QUOTE', { serviceRefs: [rq], resourceRef: res.options[0]!.resourceRef }, { actor: GUEST() });
    await w.call(SITE_A, 'CANCEL', { requestId: ack.requestId }, { actor: GUEST(), key: key() });
    expect(await code(w.call(SITE_A, 'REQUEST', { quoteId: q.quoteId, contact: CONTACT, payload: { consent: true } }, { actor: GUEST(), key: key() }))).toBe('ADAPTER_FAILED:REQUEST_REVOKED');
    expect(w.lab.bookCalls).toBe(0);
  });
  it('one order per authorised request: a second quote and order from the same request returns the first order', async () => {
    const w = buildWorld();
    const ack = await w.call<{ requestId: string }>(SITE_A, 'REQUEST', { contact: CONTACT, payload: upload([{ text: 'Complete Blood Count' }]) }, { key: key() });
    await w.svc.approveRequest(STAFF, { requestId: ack.requestId });
    const rq = refOf({ kind: 'REQUEST', requestId: ack.requestId });
    const mk = async () => { const res = await w.call<{ options: Array<{ resourceRef: string }> }>(SITE_A, 'AVAILABLE_RESOURCES', { serviceRef: rq, ...WIN }, { actor: GUEST() }); return w.call<{ quoteId: string }>(SITE_A, 'QUOTE', { serviceRefs: [rq], resourceRef: res.options[0]!.resourceRef }, { actor: GUEST() }); };
    const q1 = await mk(); const q2 = await mk();
    const a = await w.call<{ requestId: string }>(SITE_A, 'REQUEST', { quoteId: q1.quoteId, contact: CONTACT, payload: { consent: true } }, { actor: GUEST(), key: key() });
    expect(await code(w.call(SITE_A, 'REQUEST', { quoteId: q2.quoteId, contact: CONTACT, payload: { consent: true } }, { actor: GUEST(), key: key() }))).toBe('OK');
    expect(w.lab.bookCalls).toBe(1); expect(w.store.orders.size).toBe(1);
    expect(w.store.requests.get(ack.requestId)!.state).toBe('ORDERED');
    expect(a.requestId).toBe([...w.store.orders.keys()][0]);
  });
  it('a request that nobody reviewed in time expires', async () => {
    const w = buildWorld();
    const ack = await w.call<{ requestId: string }>(SITE_A, 'REQUEST', { contact: CONTACT, payload: upload([{ text: 'Complete Blood Count' }]) }, { key: key() });
    w.clock.now = new Date(T0b().getTime() + 15 * 86_400_000);
    expect(await w.call<Record<string, any>>(SITE_A, 'STATUS', { requestId: ack.requestId }, { actor: GUEST() })).toMatchObject({ request: 'EXPIRED' });
    await expect(w.svc.approveRequest(STAFF, { requestId: ack.requestId })).rejects.toMatchObject({ code: 'REQUEST_NOT_ACTIVE' });
  });
  it('a document of another type or without content is refused before anything is stored', async () => {
    const w = buildWorld();
    expect(await code(w.call(SITE_A, 'REQUEST', { contact: CONTACT, payload: { serviceRequest: { channel: 'UPLOAD', consent: true, branchRef: branch, lines: [{ text: 'CBC' }] } } }, { key: key() }))).toBe('ADAPTER_FAILED:DOCUMENT_REQUIRED');
    expect(w.store.requests.size).toBe(0);
  });
  it('a multi-branch site must name the receiving branch', async () => {
    const w = buildWorld();
    const p = upload([{ code: 'CBC' }]); delete (p.serviceRequest as { branchRef?: string }).branchRef;
    expect(await code(w.call(SITE_A, 'REQUEST', { contact: CONTACT, payload: p }, { key: key() }))).toBe('ADAPTER_FAILED:BRANCH_REQUIRED');
  });
});

describe('V6-G isolation: tenant, branch, patient and guest session', () => {
  it('another site, organisation or branch never sees or reaches this lab', async () => {
    const w = buildWorld();
    const labs = (await w.call<{ items: Array<{ ref: string }> }>(SITE_B, 'PUBLIC_CATALOG', { category: 'branches' })).items.map((i) => i.ref);
    expect(labs).toEqual([refOf({ kind: 'BRANCH', labId: 'lab-9' })]);
    expect(await w.call(SITE_B, 'SERVICE_DETAIL', { ref: testRef('lab-1', 'CBC') })).toBeNull();
    expect(await code(w.call(SITE_B, 'AVAILABLE_RESOURCES', { serviceRef: testRef('lab-1', 'CBC'), ...WIN }))).toBe('ADAPTER_FAILED:NOT_FOUND');
    const branch2 = (await w.call<{ items: Array<{ ref: string }> }>(SITE_A_BRANCH2, 'PUBLIC_CATALOG', { category: 'branches' })).items.map((i) => i.ref);
    expect(branch2).toEqual([refOf({ kind: 'BRANCH', labId: 'lab-2' })]);
    expect(await code(w.call(SITE_A_BRANCH2, 'AVAILABLE_RESOURCES', { serviceRef: testRef('lab-1', 'CBC'), ...WIN }))).toBe('ADAPTER_FAILED:NOT_FOUND');
    const slotOf1 = refOf({ kind: 'SLOT', labId: 'lab-1', collectionType: 'WALK_IN', startsAt: at(9), endsAt: at(10) });
    expect(await code(w.call(SITE_A_BRANCH2, 'QUOTE', { serviceRefs: [testRef('lab-2', 'CBC')], resourceRef: slotOf1 }))).toBe('ADAPTER_FAILED:SERVICE_SLOT_MISMATCH');
  });
  it('orders, quotes and service requests are visible only to their owner; unknown and foreign ids look the same', async () => {
    const w = buildWorld(); const mine = await order(w, { actor: PASSPORT('u-1') });
    expect(await status(w, mine.orderId, PASSPORT('u-2'))).toBeNull();
    expect(await status(w, mine.orderId, GUEST('s-9'))).toBeNull();
    expect(await status(w, mine.orderId, PASSPORT('u-1'), SITE_B)).toBeNull();
    expect(await status(w, 'lso_999', PASSPORT('u-1'))).toBeNull();
    expect(await code(w.call(SITE_A, 'CANCEL', { requestId: mine.orderId }, { actor: PASSPORT('u-2'), key: key() }))).toBe('ADAPTER_FAILED:REQUEST_NOT_FOUND');
    expect(await code(w.call(SITE_A, 'REQUEST', { quoteId: mine.q.quoteId, payload: { consent: true } }, { actor: PASSPORT('u-2'), key: key() }))).toBe('ADAPTER_FAILED:QUOTE_NOT_FOUND');
    expect(await code(w.call(SITE_B, 'REQUEST', { quoteId: mine.q.quoteId, payload: { consent: true } }, { actor: PASSPORT('u-1'), key: key() }))).toBe('ADAPTER_FAILED:QUOTE_NOT_FOUND');
    expect(await code(w.call(SITE_A, 'PAYMENT_REFERENCE', { requestId: mine.orderId }, { actor: PASSPORT('u-2'), key: key() }))).toBe('ADAPTER_FAILED:REQUEST_NOT_FOUND');
  });
  it('staff of another site or branch cannot review a request, and the queue lists only their own site', async () => {
    const w = buildWorld(); const branch = refOf({ kind: 'BRANCH', labId: 'lab-1' });
    const ack = await w.call<{ requestId: string }>(SITE_A, 'REQUEST', { contact: CONTACT, payload: { serviceRequest: { channel: 'UPLOAD', consent: true, branchRef: branch, document: { fileName: 'a.pdf', mimeType: 'application/pdf', contentBase64: 'JVBERi0=' }, lines: [{ code: 'CBC' }] } } }, { key: key() });
    const other: StaffScope = { ...SITE_B, reviewerSub: 'staff-b' };
    await expect(w.svc.approveRequest(other, { requestId: ack.requestId })).rejects.toMatchObject({ code: 'REQUEST_NOT_FOUND' });
    await expect(w.svc.approveRequest({ ...SITE_A_BRANCH2, reviewerSub: 's' }, { requestId: ack.requestId })).rejects.toMatchObject({ code: 'REQUEST_NOT_FOUND' });
    expect(await w.svc.reviewQueue(other)).toEqual([]); expect((await w.svc.reviewQueue(STAFF))).toHaveLength(1);
  });
  it('a lab outside the target can never be booked even if the backend were asked', async () => {
    const w = buildWorld();
    await expect(w.lab.book({ sub: 'u', t: await w.lab.scope(SITE_B), labId: 'lab-1', codes: ['CBC'], collectionType: 'WALK_IN', slot: slot(9) })).rejects.toThrow('OUT_OF_SCOPE');
  });
});

describe('V6-G guests, claim and handoff', () => {
  it('a guest order is claimed only by a Passport whose verified phone matches; an unverified or different claimant gets nothing', async () => {
    const w = buildWorld(); const o = await order(w, { actor: GUEST('s-1') });
    const base = { siteId: 'site-a', organizationId: 'org-a', orderId: o.orderId };
    await expect(w.svc.claimGuest({ ...base, claimant: { sub: 'u-9', verifiedPhone: CONTACT.phone, phoneVerified: false } })).rejects.toMatchObject({ code: 'CLAIM_UNVERIFIED' });
    await expect(w.svc.claimGuest({ ...base, claimant: { sub: 'u-9', verifiedPhone: '+201999999999', phoneVerified: true } })).rejects.toMatchObject({ code: 'CLAIM_CONTACT_MISMATCH' });
    await expect(w.svc.claimGuest({ siteId: 'site-b', organizationId: 'org-b', orderId: o.orderId, claimant: { sub: 'u-9', verifiedPhone: CONTACT.phone, phoneVerified: true } })).rejects.toMatchObject({ code: 'REQUEST_NOT_FOUND' });
    expect(await w.svc.claimGuest({ ...base, claimant: { sub: 'u-9', verifiedPhone: CONTACT.phone, phoneVerified: true } })).toEqual({ claimed: 1 });
    expect(await status(w, o.orderId, GUEST('s-1'))).toBeNull();
    expect((await status(w, o.orderId, PASSPORT('u-9')))!.requestId).toBe(o.orderId);
  });
  it('portal handoff is bound to the site and to the order, and refused while the site is not serving', async () => {
    const w = buildWorld(); const o = await order(w);
    const h = await w.call<{ url: string; audience: { siteId: string } }>(SITE_A, 'PORTAL_HANDOFF', { requestId: o.orderId }, { actor: PASSPORT() });
    expect(h.url.startsWith('https://')).toBe(true); expect(h.audience.siteId).toBe('site-a');
    expect(await code(w.call(SITE_A, 'PORTAL_HANDOFF', { requestId: o.orderId }, { actor: PASSPORT('u-2') }))).toBe('ADAPTER_FAILED:REQUEST_NOT_FOUND');
    w.serves.set('site-a', false);
    expect(await code(w.call(SITE_A, 'PORTAL_HANDOFF', {}, { actor: PASSPORT() }))).toBe('ADAPTER_FAILED:SITE_NOT_SERVING');
  });
  it('the sweeper finishes what reads did not: a payment that arrives later and a release are applied exactly once', async () => {
    const w = buildWorld(); const o = await order(w); const b = bookingOf(w, o.orderId);
    w.lab.labPay(b); w.lab.labCollect(b); w.lab.labRelease(b, 1);
    expect(await w.svc.reconcile()).toMatchObject({ checked: 1, changed: 1, failed: 0 });
    expect(await w.svc.reconcile()).toMatchObject({ checked: 0 });
    expect(w.store.orders.get(o.orderId)!.journey).toMatchObject({ request: 'CONFIRMED', payment: 'PAID', fulfillment: 'COMPLETED', release: 'RELEASED' });
  });
});

describe('V6-G pure journey mapping', () => {
  const j = () => newJourney({ journeyId: 'j', correlationId: 'c', siteId: 's', product: 'LAB', paymentRequired: true });
  const base = { status: 'PENDING_PAYMENT', paymentStatus: 'CREATED', slotEndsAt: at(10), collectionType: 'WALK_IN' as const, rejectionReason: null, hasAuthorisedRelease: false, hadRelease: false, labStatus: null, specimen: { rejections: 0, recollectionPending: false } };
  it('maps booking and lab facts onto independent axes and walks forward-only', () => {
    const now = T0b();
    expect(deriveAxes(base, now)).toEqual({ request: 'RECEIVED', payment: 'PENDING', fulfillment: 'NOT_STARTED', release: 'NOT_RELEASED' });
    expect(deriveAxes({ ...base, status: 'REJECTED', paymentStatus: 'REFUNDED' }, now)).toMatchObject({ request: 'DECLINED', payment: 'REFUNDED' });
    const done = deriveAxes({ ...base, status: 'RESULT_RELEASED', paymentStatus: 'CAPTURED', hasAuthorisedRelease: true }, now);
    expect(done).toEqual({ request: 'CONFIRMED', payment: 'PAID', fulfillment: 'COMPLETED', release: 'RELEASED' });
    const r = syncJourney(j(), done, at(12), 't1');
    expect(r.state).toMatchObject(done); expect(r.changed).toBe(true);
    expect(syncJourney(r.state, deriveAxes({ ...base, status: 'SUBMITTED', paymentStatus: 'CAPTURED' }, now), at(13), 't2').state).toMatchObject(done); // a regression is never applied
  });
  it('late payment after cancellation names exactly one refund compensation', () => {
    const cancelled = syncJourney(j(), { request: 'CANCELLED', payment: 'PAID', fulfillment: 'NOT_STARTED', release: 'NOT_RELEASED' }, at(9), 'x');
    expect(cancelled.compensations.map((c) => c.kind)).toEqual(['REFUND_REQUIRED']);
    expect(syncJourney(cancelled.state, { request: 'CANCELLED', payment: 'PAID', fulfillment: 'NOT_STARTED', release: 'NOT_RELEASED' }, at(10), 'y').compensations).toEqual([]);
  });
  it('release view keeps only authorised versions', () => {
    const v = releaseView([{ recordId: 'a', reportId: 'r1', version: 1, verifyStatus: 'VERIFIED', active: true, signedAt: null }, { recordId: 'b', reportId: 'r2', version: 2, verifyStatus: 'UNVERIFIED', active: true, signedAt: null }, { recordId: 'c', reportId: 'r3', version: 3, verifyStatus: 'WITHDRAWN', active: true, signedAt: null }]);
    expect(v.current?.version).toBe(1); expect(v.withdrawn).toEqual([3]);
  });
});
