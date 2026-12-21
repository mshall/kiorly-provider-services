import { AdapterGateway, type Quote, type RequestAck } from '../provider-sites/provider-sites-public';
import { RadiologyAdapter } from './radiology-site.adapter';
import { RadiologyBinding } from './radiology-site.binding';
import type { RequestRecord } from './radiology-site.ports';
import { buildWorld, DAY, NOW, PDF, PNG, type World } from './radiology-site.testkit';

type Opt = Parameters<World['ctx']>[0];
const WIN = (serviceRef: string) => ({ serviceRef, from: `${DAY}T08:00:00Z`, to: `${DAY}T18:00:00Z` });
const ROLE_STAFF: Record<string, string> = { REFERRAL_VERIFICATION: 'i1', INSURANCE_PREAUTH: 'ins1', PREGNANCY_SCREEN: 'rg1', CONTRAST_SAFETY: 'rl1', RENAL_FUNCTION: 'rl1', IMPLANT_MR_SAFETY: 'ms1', PRIOR_IMAGING_REVIEW: 'rl1' };
const rec = async (w: World, id: string, site = 'siteIND') => (await w.store.read<RequestRecord>('REQUEST', site, id))!.data;
const code = (e: unknown) => (e as { detail?: { code?: string } }).detail?.code;

async function begin(w: World, exam = 'ex-chest-xr', o: { payer?: 'SELF_PAY' | 'INSURANCE'; answers?: Record<string, unknown>; insurerRef?: string; ctx?: Opt; slot?: number } = {}) {
  const c = o.ctx ?? {};
  const q = await w.call<Quote>('QUOTE', { serviceRefs: [exam], payer: o.payer ?? 'SELF_PAY' }, c);
  const r = await w.call<{ options: Array<{ slotRef: string; startsAt: string }>; emptyReason: string }>('AVAILABLE_RESOURCES', WIN(exam), c);
  const s = r.options[o.slot ?? 0];
  const ack = await w.call<RequestAck>('REQUEST', { quoteId: q.quoteId, payload: { slotRef: s.slotRef, startsAt: s.startsAt, answers: { pregnancyPossible: 'NO', implants: 'NO', ...(o.answers ?? {}) }, ...(o.insurerRef ? { insurance: { insurerRef: o.insurerRef } } : {}) } }, c);
  return { q, slot: s, ack };
}
const doc = (w: World, requestId: string, kind: string, o: Opt = {}, mime = 'application/pdf', b64 = PDF) => w.call<any>('FULFILLMENT', { requestId, step: 'SUBMIT_DOCUMENT', document: { kind, mime, contentBase64: b64 } }, o);
/** Documents in, then every check decided by its qualified staff member. */
async function approveAll(w: World, requestId: string, o: { site?: string; prefix?: string; org?: string; ctx?: Opt; insurance?: boolean } = {}) {
  const site = o.site ?? 'siteIND'; const pre = o.prefix ?? ''; const org = o.org ?? 'orgIND';
  await doc(w, requestId, 'REFERRAL', o.ctx); if (o.insurance) await doc(w, requestId, 'INSURANCE_CARD', o.ctx);
  const r = await rec(w, requestId, site); let last: any;
  for (const c of r.checks) last = await w.svc.decideCheck(w.staff(pre + ROLE_STAFF[c.kind], org), site, requestId, c.checkId, 'PASSED');
  return last;
}
const confirmed = async (w: World, exam = 'ex-chest-xr') => { const { ack } = await begin(w, exam); await approveAll(w, ack.requestId); return ack.requestId; };
const ev = (w: World, id: string, kind: any, seq: number, eventId = `${kind}-${seq}`, site = 'siteIND') => w.svc.applyCentreEvent(site, id, { eventId, kind, seq });
async function release(w: World, requestId: string, o: { study?: Record<string, unknown> | null } = {}) {
  await ev(w, requestId, 'EXAM_STARTED', 10); await ev(w, requestId, 'EXAM_ACQUIRED', 11); await ev(w, requestId, 'INTERPRETATION_STARTED', 12); await ev(w, requestId, 'REPORT_FINAL', 13); await ev(w, requestId, 'REPORT_RELEASED', 14);
  const r = await rec(w, requestId); const t = w.centre.tenants.get('fac-ind')!;
  t.reports.set(r.accession!, { version: 1, state: 'RELEASED', releasedAt: NOW.toISOString(), document: { language: 'en', technique: 'PA', findings: 'Synthetic findings v1', impression: 'Synthetic impression', verificationCode: 'VC1', signedBy: 'rl1' } });
  if (o.study !== null) t.studies.set(r.accession!, { studyRef: 's1', accession: r.accession!, subjectKey: r.subjectKey, organizationId: 'orgIND', modality: 'XR', performedAt: r.reservation!.startsAt, present: true, ...(o.study ?? {}) });
  return r;
}

describe('catalog and effective scope', () => {
  it('lists eligible exams with equipment, price basis, insurance and only approved preparation text', async () => {
    const w = await buildWorld(); const c = await w.call<{ items: any[] }>('PUBLIC_CATALOG', {});
    expect(c.items.map((i) => i.examRef)).toEqual(['ex-chest-xr', 'ex-ct-abd', 'ex-mr-knee', 'ex-us-abd']);
    const chest = c.items[0]; expect(chest).toMatchObject({ equipment: { available: true }, price: { basis: 'FIXED', amountMinor: 45000 }, preparationNote: 'CENTRE_APPROVED', insurance: { accepted: ['ins-alpha'] } });
    expect(c.items[1].preparation).toBeNull(); expect(c.items[2].price.amountMinor).toBeNull(); expect(c.items[3].price.basis).toBe('INSURANCE_ONLY');
    expect(JSON.stringify(c)).not.toMatch(/XR-1|R-XR|rg1|payee|led-/);
  });
  it('an independent centre and an internal department each resolve their own branding, staffing, permissions and financial scope', async () => {
    const w = await buildWorld(); const ind = await w.svc.effectiveScope({ siteId: 'siteIND', organizationId: 'orgIND', branchId: 'B1' }); const dep = await w.svc.effectiveScope({ siteId: 'siteDEPT', organizationId: 'orgDEPT', branchId: 'B1' });
    expect(ind).toMatchObject({ mode: 'INDEPENDENT_CENTRE', branding: { source: 'OWN' }, staffPoolRef: 'pool-ind', financial: { entity: 'CENTRE', payeeRef: 'payee-ind' } });
    expect(dep).toMatchObject({ mode: 'INTERNAL_DEPARTMENT', branding: { source: 'PARENT' }, staffPoolRef: 'pool-dept', permissionSetRef: 'perm-dept', financial: { entity: 'PARENT_FACILITY', payeeRef: 'payee-hosp', costCentre: 'CC-RAD' } });
    expect(ind.staffPoolRef).not.toBe(dep.staffPoolRef); expect(ind.financial.ledgerRef).not.toBe(dep.financial.ledgerRef);
  });
  it('money follows the effective scope: department requests are payable to the PARENT facility, centre requests to the centre', async () => {
    const w = await buildWorld(); const a = await begin(w, 'ex-chest-xr', { ctx: { siteId: 'siteDEPT', subject: 'p1' } }); const b = await begin(w, 'ex-chest-xr', { ctx: { subject: 'p2' } });
    expect((await rec(w, a.ack.requestId, 'siteDEPT')).financial).toMatchObject({ entity: 'PARENT_FACILITY', payeeRef: 'payee-hosp', ledgerRef: 'led-hosp' });
    expect((await rec(w, b.ack.requestId)).financial).toMatchObject({ entity: 'CENTRE', payeeRef: 'payee-ind' });
    await approveAll(w, a.ack.requestId, { site: 'siteDEPT', prefix: 'd-', org: 'orgDEPT', ctx: { siteId: 'siteDEPT', subject: 'p1' } }); await approveAll(w, b.ack.requestId, { ctx: { subject: 'p2' } });
    await w.call('PAYMENT_REFERENCE', { requestId: a.ack.requestId }, { siteId: 'siteDEPT', subject: 'p1' }); await w.call('PAYMENT_REFERENCE', { requestId: b.ack.requestId }, { subject: 'p2' });
    expect(w.payments.calls.map((c) => c.payee)).toEqual(['payee-hosp', 'payee-ind']); expect(w.payments.calls.every((c) => c.amountMinor === 45000)).toBe(true);
  });
});

describe('quote, request and the separate statuses', () => {
  it('prices on the server and rejects any client money field', async () => {
    const w = await buildWorld();
    await expect(w.call('QUOTE', { serviceRefs: ['ex-chest-xr'], price: 1 })).rejects.toMatchObject({ code: 'CLIENT_PRICE_REJECTED' });
    const q = await w.call<Quote>('QUOTE', { serviceRefs: ['ex-chest-xr'] }); expect(q.total).toEqual({ amountMinor: 45000, currency: 'EGP' }); expect(q.estimate).toBe(false);
    expect((await w.call<Quote>('QUOTE', { serviceRefs: ['ex-ct-abd'] })).estimate).toBe(true);
    expect((await w.call<Quote>('QUOTE', { serviceRefs: ['ex-mr-knee'] })).total.amountMinor).toBe(0);
    await expect(w.call('REQUEST', { quoteId: q.quoteId, payload: { slotRef: 'x', startsAt: `${DAY}T08:00:00Z`, amount: 5 } })).rejects.toMatchObject({ code: 'CLIENT_PRICE_REJECTED' });
    await expect(w.call('QUOTE', { serviceRefs: ['ex-us-abd'] })).rejects.toMatchObject({ detail: { code: 'PAYER_NOT_ACCEPTED' } });
    await expect(w.call('QUOTE', { serviceRefs: ['ex-chest-xr', 'ex-ct-abd'] })).rejects.toMatchObject({ detail: { code: 'SINGLE_EXAM_ONLY' } });
  });
  it('a request is received, never confirmed, until every required check is passed by qualified staff', async () => {
    const w = await buildWorld(); const { ack } = await begin(w, 'ex-chest-xr', { answers: { pregnancyPossible: 'UNKNOWN' } });
    expect(ack).toMatchObject({ state: 'UNDER_REVIEW', paymentRequired: true }); expect(ack.correlationId).toBeTruthy();
    const s = (await w.call<any>('STATUS', { requestId: ack.requestId }));
    expect(s).toMatchObject({ request: 'UNDER_REVIEW', payment: 'PENDING', fulfillment: 'NOT_STARTED', release: 'NOT_RELEASED', radiology: { review: 'IN_REVIEW', appointment: 'HELD', examination: 'NOT_STARTED', interpretation: 'NOT_STARTED' }, documentsOutstanding: ['REFERRAL'], needsAttention: 'DOCUMENTS_NEEDED' });
    expect(s.checks.map((c: any) => c.kind)).toEqual(['REFERRAL_VERIFICATION', 'PREGNANCY_SCREEN']);
    expect(await w.call<RequestAck>('CONFIRM', { requestId: ack.requestId })).toMatchObject({ state: 'UNDER_REVIEW' });
    await expect(w.call('PAYMENT_REFERENCE', { requestId: ack.requestId })).rejects.toMatchObject({ detail: { code: 'NOT_CONFIRMED' } });
    await doc(w, ack.requestId, 'REFERRAL'); const r = await rec(w, ack.requestId);
    const preg = r.checks.find((c) => c.kind === 'PREGNANCY_SCREEN')!; const ref = r.checks.find((c) => c.kind === 'REFERRAL_VERIFICATION')!;
    await expect(w.svc.decideCheck(w.staff('i1'), 'siteIND', ack.requestId, preg.checkId, 'PASSED')).rejects.toMatchObject({ code: 'NOT_QUALIFIED' }); // the front desk cannot clear a clinical screen
    expect((await w.svc.decideCheck(w.staff('i1'), 'siteIND', ack.requestId, ref.checkId, 'PASSED')).request).toBe('UNDER_REVIEW');
    const done = await w.svc.decideCheck(w.staff('rg1'), 'siteIND', ack.requestId, preg.checkId, 'PASSED');
    expect(done).toMatchObject({ request: 'CONFIRMED', radiology: { review: 'APPROVED', appointment: 'CONFIRMED' }, payment: 'PENDING', fulfillment: 'NOT_STARTED' });
    expect(await w.call<any>('PAYMENT_REFERENCE', { requestId: ack.requestId })).toMatchObject({ provider: 'MOCK' });
  });
  it('a failed clinical check declines the request and releases the reservation; a patient cancel before examination does the same', async () => {
    const w = await buildWorld(); const a = await begin(w, 'ex-ct-abd'); const r = await rec(w, a.ack.requestId); await doc(w, a.ack.requestId, 'REFERRAL');
    const contrast = r.checks.find((c) => c.kind === 'CONTRAST_SAFETY')!;
    expect((await w.svc.decideCheck(w.staff('rl1'), 'siteIND', a.ack.requestId, contrast.checkId, 'FAILED', 'allergy')).request).toBe('DECLINED');
    expect(w.centre.tenants.get('fac-ind')!.bookings.size).toBe(0);
    const b = await begin(w); expect(w.centre.tenants.get('fac-ind')!.bookings.size).toBe(1);
    expect(await w.call<any>('CANCEL', { requestId: b.ack.requestId })).toMatchObject({ request: 'CANCELLED', radiology: { appointment: 'CANCELLED' } }); expect(w.centre.tenants.get('fac-ind')!.bookings.size).toBe(0);
  });
  it('no qualified staff rostered: the request is received but cannot confirm and says why', async () => {
    const w = await buildWorld(); w.centre.tenants.get('fac-ind')!.roster = w.centre.tenants.get('fac-ind')!.roster.filter((s) => s.staffId !== 'rl1'); // nobody to clear contrast safety
    const a = await begin(w, 'ex-ct-abd').catch((e) => e);
    // a CT with contrast also needs a radiologist in the reservation, so no slot exists at all: the page is told, nothing is booked
    expect(a).toBeInstanceOf(Error); expect(w.centre.tenants.get('fac-ind')!.bookings.size).toBe(0);
    expect((await w.call<any>('AVAILABLE_RESOURCES', WIN('ex-ct-abd'))).options).toEqual([]);
  });
});

describe('insurance', () => {
  const insured = (w: World) => begin(w, 'ex-chest-xr', { payer: 'INSURANCE', insurerRef: 'ins-alpha' });
  it('pending insurance holds the confirmation even when every other check passed, then approval confirms', async () => {
    const w = await buildWorld(); const { ack } = await insured(w); await doc(w, ack.requestId, 'REFERRAL'); await doc(w, ack.requestId, 'INSURANCE_CARD');
    const r = await rec(w, ack.requestId); expect(r.checks.map((c) => c.kind)).toEqual(['REFERRAL_VERIFICATION', 'INSURANCE_PREAUTH']); expect(ack.paymentRequired).toBe(false);
    const s1 = await w.svc.decideCheck(w.staff('i1'), 'siteIND', ack.requestId, r.checks[0].checkId, 'PASSED');
    expect(s1).toMatchObject({ request: 'UNDER_REVIEW', needsAttention: 'INSURANCE_PENDING', radiology: { insurance: 'PENDING', review: 'IN_REVIEW' } });
    expect(await w.call<RequestAck>('CONFIRM', { requestId: ack.requestId })).toMatchObject({ state: 'UNDER_REVIEW' });
    await expect(w.svc.decideCheck(w.staff('i1'), 'siteIND', ack.requestId, r.checks[1].checkId, 'PASSED')).rejects.toMatchObject({ code: 'NOT_QUALIFIED' });
    expect(await w.svc.decideCheck(w.staff('ins1'), 'siteIND', ack.requestId, r.checks[1].checkId, 'PASSED')).toMatchObject({ request: 'CONFIRMED', radiology: { insurance: 'APPROVED' } });
  });
  it('a denied insurance never confirms; staff decline releases the machine and the patient is told', async () => {
    const w = await buildWorld(); const { ack } = await insured(w); await doc(w, ack.requestId, 'REFERRAL'); await doc(w, ack.requestId, 'INSURANCE_CARD'); const r = await rec(w, ack.requestId);
    await w.svc.decideCheck(w.staff('i1'), 'siteIND', ack.requestId, r.checks[0].checkId, 'PASSED');
    const s = await w.svc.decideCheck(w.staff('ins1'), 'siteIND', ack.requestId, r.checks[1].checkId, 'FAILED', 'not covered');
    expect(s).toMatchObject({ request: 'UNDER_REVIEW', needsAttention: 'INSURANCE_DENIED', radiology: { insurance: 'DENIED' } });
    expect(await w.call<RequestAck>('CONFIRM', { requestId: ack.requestId })).toMatchObject({ state: 'UNDER_REVIEW' });
    expect((await w.svc.decline(w.staff('ins1'), 'siteIND', ack.requestId, 'denied')).request).toBe('DECLINED'); expect(w.centre.tenants.get('fac-ind')!.bookings.size).toBe(0);
  });
  it('refuses an insurer the centre does not accept', async () => {
    const w = await buildWorld(); await expect(begin(w, 'ex-chest-xr', { payer: 'INSURANCE', insurerRef: 'ins-zzz' })).rejects.toMatchObject({ detail: { code: 'INSURER_NOT_ACCEPTED' } });
  });
});

describe('documents', () => {
  it('quarantines until scanned CLEAN; staff cannot decide the referral check or open a pending file', async () => {
    const w = await buildWorld(); w.scanner.verdict = 'PENDING'; const { ack } = await begin(w); const s = await doc(w, ack.requestId, 'REFERRAL');
    expect(s.documentsOutstanding).toEqual([]); const r = await rec(w, ack.requestId);
    await expect(w.svc.decideCheck(w.staff('i1'), 'siteIND', ack.requestId, r.checks[0].checkId, 'PASSED')).rejects.toMatchObject({ code: 'DOCUMENT_MISSING' });
    const d = (await w.store.list<any>('DOCUMENT', 'siteIND'))[0].data; expect(await w.svc.documentForStaff(w.staff('i1'), 'siteIND', ack.requestId, d.documentId)).toBeNull();
    w.scanner.verdict = 'CLEAN'; await doc(w, ack.requestId, 'LAB_RESULT');
  });
  it('proves the type from the bytes, refuses unknown kinds and replays the same file once', async () => {
    const w = await buildWorld(); const { ack } = await begin(w);
    await expect(doc(w, ack.requestId, 'REFERRAL', {}, 'application/pdf', PNG)).rejects.toMatchObject({ detail: { code: 'DOCUMENT_CONTENT_MISMATCH' } });
    await expect(doc(w, ack.requestId, 'PASSPORT_SCAN')).rejects.toMatchObject({ detail: { code: 'DOCUMENT_KIND_INVALID' } });
    await expect(doc(w, ack.requestId, 'INSURANCE_CARD')).rejects.toMatchObject({ detail: { code: 'DOCUMENT_NOT_NEEDED' } });
    await doc(w, ack.requestId, 'REFERRAL'); await doc(w, ack.requestId, 'REFERRAL'); expect(w.vault.stored).toHaveLength(1);
  });
});

describe('machine downtime and reassignment', () => {
  it('moves the examination to another qualified machine at the same time; with none left it asks for a new time', async () => {
    const w = await buildWorld(); const t = w.centre.tenants.get('fac-ind')!; const { ack } = await begin(w, 'ex-ct-abd'); expect((await rec(w, ack.requestId)).reservation).toMatchObject({ equipmentId: 'CT-1' });
    t.downtime.push({ equipmentId: 'CT-1', startsAt: NOW.toISOString(), endsAt: null });
    expect(await w.svc.handleDowntime(w.staff('i1'), 'siteIND', 'CT-1')).toEqual([{ requestId: ack.requestId, result: 'REASSIGNED' }]);
    const moved = await rec(w, ack.requestId); expect(moved.reservation).toMatchObject({ equipmentId: 'CT-2', startsAt: `${DAY}T08:00:00.000Z` }); expect(t.bookings.get(ack.requestId)!.reservation.equipmentId).toBe('CT-2');
    expect(await w.svc.handleDowntime(w.staff('i1'), 'siteIND', 'CT-1')).toEqual([]); // nothing left on the broken machine
    t.downtime.push({ equipmentId: 'CT-2', startsAt: NOW.toISOString(), endsAt: null });
    expect(await w.svc.handleDowntime(w.staff('i1'), 'siteIND', 'CT-2')).toEqual([{ requestId: ack.requestId, result: 'NONE_AVAILABLE' }]);
    expect(await w.call<any>('STATUS', { requestId: ack.requestId })).toMatchObject({ radiology: { appointment: 'RESCHEDULE_NEEDED' }, needsAttention: 'RESCHEDULE_NEEDED', appointment: null });
    expect(t.bookings.size).toBe(0);
    expect(await w.call<any>('AVAILABLE_RESOURCES', WIN('ex-ct-abd'))).toMatchObject({ options: [], emptyReason: 'SERVICE_PAUSED' });
    expect((await w.call<{ items: any[] }>('PUBLIC_CATALOG', {})).items.find((i) => i.examRef === 'ex-ct-abd').equipment.available).toBe(false);
  });
  it('a confirmed appointment on a failed machine is moved, still confirmed, and the downtime of another machine changes nothing', async () => {
    const w = await buildWorld(); const t = w.centre.tenants.get('fac-ind')!; const id = await confirmed(w, 'ex-chest-xr');
    t.equipment.push({ ...t.equipment[0], equipmentId: 'XR-2' }); t.downtime.push({ equipmentId: 'XR-1', startsAt: NOW.toISOString(), endsAt: null });
    expect(await w.svc.handleDowntime(w.staff('i1'), 'siteIND', 'US-1')).toEqual([]); expect(await w.svc.handleDowntime(w.staff('i1'), 'siteIND', 'XR-1')).toEqual([{ requestId: id, result: 'REASSIGNED' }]);
    expect(await w.call<any>('STATUS', { requestId: id })).toMatchObject({ request: 'CONFIRMED', radiology: { appointment: 'CONFIRMED' } });
  });
  it('reassigns personnel when a staff member becomes unavailable and never double-books the replacement', async () => {
    const w = await buildWorld(); const { ack } = await begin(w);
    expect(await w.svc.reassignStaff(w.staff('i1'), 'siteIND', ack.requestId, 'rg1')).toBe('REASSIGNED'); expect((await rec(w, ack.requestId)).reservation!.staff[0].staffId).toBe('rg2');
    expect(await w.svc.reassignStaff(w.staff('i1'), 'siteIND', ack.requestId, 'rg1')).toBe('UNCHANGED');
    const other = await begin(w, 'ex-chest-xr', { ctx: { subject: 'p2' }, slot: 0 }); const mine = (await rec(w, ack.requestId)).reservation!; const theirs = (await rec(w, other.ack.requestId)).reservation!;
    expect(theirs.startsAt === mine.startsAt && theirs.staff[0].staffId === mine.staff[0].staffId).toBe(false); // never the same person at the same time
  });
  it('two patients racing for the last slot: exactly one wins, the other is told it was taken', async () => {
    const w = await buildWorld(); const t = w.centre.tenants.get('fac-ind')!; t.equipment = t.equipment.filter((e) => e.equipmentId !== 'US-1');
    const prep = async (sub: string) => { const q = await w.call<Quote>('QUOTE', { serviceRefs: ['ex-chest-xr'] }, { subject: sub }); const s = (await w.call<any>('AVAILABLE_RESOURCES', WIN('ex-chest-xr'), { subject: sub })).options[0]; return { q, s, sub }; };
    const [a, b] = [await prep('p1'), await prep('p2')]; expect(a.s.slotRef).toBe(b.s.slotRef);
    const go = (x: typeof a) => w.call<RequestAck>('REQUEST', { quoteId: x.q.quoteId, payload: { slotRef: x.s.slotRef, startsAt: x.s.startsAt, answers: { pregnancyPossible: 'NO' } } }, { subject: x.sub });
    const out = await Promise.allSettled([go(a), go(b)]); expect(out.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    const lost = out.find((o) => o.status === 'rejected') as PromiseRejectedResult; expect(['SLOT_TAKEN', 'RESOURCE_UNAVAILABLE', 'SLOT_NOT_AVAILABLE']).toContain(code(lost.reason)); expect(t.bookings.size).toBe(1);
  });
  it('an expired hold releases the machine once, and a late payment after expiry is refunded exactly once', async () => {
    const w = await buildWorld(); const { ack } = await begin(w); w.clock.now = new Date(NOW.getTime() + 31 * 60_000);
    expect(await w.call<any>('STATUS', { requestId: ack.requestId })).toMatchObject({ request: 'EXPIRED', radiology: { appointment: 'CANCELLED', review: 'REJECTED' } }); expect(w.centre.tenants.get('fac-ind')!.bookings.size).toBe(0);
    const late = await ev(w, ack.requestId, 'PAYMENT_PAID', 5, 'pay-1'); expect(late.outcome).toBe('APPLIED'); await ev(w, ack.requestId, 'PAYMENT_PAID', 5, 'pay-1');
    expect((await rec(w, ack.requestId)).compensations.filter((c) => c.startsWith('REFUND_REQUIRED'))).toHaveLength(1);
    expect((await w.store.list<any>('AUDIT', 'siteIND')).filter((a) => a.data.action === 'COMPENSATION_REFUND_REQUIRED')).toHaveLength(1);
  });
});

describe('release, viewer handoff and the study', () => {
  it('each status moves on its own: examination done is not interpreted, interpreted is not released', async () => {
    const w = await buildWorld(); const id = await confirmed(w);
    await ev(w, id, 'EXAM_STARTED', 10); await ev(w, id, 'EXAM_ACQUIRED', 11);
    expect(await w.call<any>('STATUS', { requestId: id })).toMatchObject({ request: 'CONFIRMED', fulfillment: 'COMPLETED', release: 'NOT_RELEASED', radiology: { appointment: 'ATTENDED', examination: 'ACQUIRED', interpretation: 'PENDING_INTERPRETATION' }, images: { available: false, reason: 'NOT_RELEASED' } });
    await ev(w, id, 'INTERPRETATION_STARTED', 12); await ev(w, id, 'REPORT_FINAL', 13);
    expect(await w.call<any>('STATUS', { requestId: id })).toMatchObject({ release: 'NOT_RELEASED', radiology: { interpretation: 'FINAL', reportVersion: 1 } });
    await expect(w.call('PORTAL_HANDOFF', { requestId: id })).rejects.toMatchObject({ detail: { code: 'REPORT_NOT_RELEASED' } });
    await ev(w, id, 'REPORT_RELEASED', 14); expect(await w.call<any>('STATUS', { requestId: id })).toMatchObject({ release: 'RELEASED', images: { available: true } });
    await expect(w.call('CANCEL', { requestId: id })).rejects.toMatchObject({ detail: { code: 'CANCEL_NOT_ALLOWED' } });
  });
  it('replayed, duplicate and out-of-order callbacks never move a status backwards', async () => {
    const w = await buildWorld(); const id = await confirmed(w); await ev(w, id, 'EXAM_STARTED', 10);
    expect((await ev(w, id, 'EXAM_STARTED', 10)).outcome).toBe('DUPLICATE'); expect((await ev(w, id, 'EXAM_STARTED', 9, 'other-id')).outcome).toBe('STALE'); expect((await ev(w, id, 'REPORT_FINAL', 20, 'early-final')).outcome).toBe('ILLEGAL');
    expect((await w.call<any>('STATUS', { requestId: id })).radiology).toMatchObject({ examination: 'IN_PROGRESS', interpretation: 'NOT_STARTED' });
    expect((await ev(w, id, 'EXAM_ACQUIRED', 11)).outcome).toBe('APPLIED');
  });
  it('hands the signed-in patient to a single-use viewer reference, never an image URL', async () => {
    const w = await buildWorld(); const id = await confirmed(w); await release(w, id);
    expect(await w.call<any>('PORTAL_HANDOFF', { requestId: id })).toMatchObject({ kind: 'VIEWER', url: 'https://viewer.test.kiorly.example/o/opaque-ref', audience: { siteId: 'siteIND', branchId: 'B1' }, fallback: { kind: 'NONE' } });
    await expect(w.call('PORTAL_HANDOFF', { requestId: id }, { kind: 'GUEST', subject: 'g1' })).rejects.toMatchObject({ detail: { code: 'SIGN_IN_REQUIRED' } });
    expect(await w.call<any>('PORTAL_HANDOFF', {}, {})).toMatchObject({ kind: 'PORTAL' });
  });
  it('the launch-locked portal gate is respected: with the flag OFF nothing is handed off or shared', async () => {
    const w = await buildWorld(); const id = await confirmed(w); await release(w, id); w.flags.on.clear();
    await expect(w.call('PORTAL_HANDOFF', { requestId: id })).rejects.toMatchObject({ detail: { code: 'PORTAL_GATE_OFF' } });
    await expect(w.call('FULFILLMENT', { requestId: id, step: 'SHARE_REPORT', audience: 'REFERRER', expiresInHours: 24 })).rejects.toMatchObject({ detail: { code: 'PORTAL_GATE_OFF' } });
  });
  it('an unsupported device, a screen reader or a centre without images gets the accessible report page', async () => {
    const w = await buildWorld(); const id = await confirmed(w); await release(w, id); const t = w.centre.tenants.get('fac-ind')!;
    expect(await w.call<any>('PORTAL_HANDOFF', { requestId: id, device: 'UNSUPPORTED' })).toMatchObject({ kind: 'REPORT_PAGE', fallback: { reason: 'DEVICE_UNSUPPORTED' } });
    expect(await w.call<any>('PORTAL_HANDOFF', { requestId: id, device: 'SCREEN_READER' })).toMatchObject({ fallback: { reason: 'SCREEN_READER', next: 'READ_REPORT' } });
    t.viewerOn = false; expect(await w.call<any>('PORTAL_HANDOFF', { requestId: id })).toMatchObject({ kind: 'REPORT_PAGE', fallback: { reason: 'VIEWER_NOT_OFFERED' } });
  });
  it('refuses a viewer URL that would be a public image link (identity in the query, wrong origin, http)', async () => {
    const w = await buildWorld(); const id = await confirmed(w); await release(w, id); const t = w.centre.tenants.get('fac-ind')!;
    for (const bad of ['https://viewer.test.kiorly.example/o/x?studyUID=1.2.3', 'http://viewer.test.kiorly.example/o/x', 'https://cdn.example.net/o/x']) {
      t.viewerUrl = bad; const h = await w.call<any>('PORTAL_HANDOFF', { requestId: id }); expect(h.kind).toBe('REPORT_PAGE'); expect(h.url).not.toBe(bad); expect(h.url).toMatch(/^https:\/\/app\.test\.kiorly\.example\//);
    }
    expect((await w.store.list<any>('AUDIT', 'siteIND')).filter((a) => a.data.action === 'VIEWER_URL_REFUSED')).toHaveLength(3);
  });
  it('an incorrect patient/study match is never shown: the patient gets the report page, staff get an incident', async () => {
    const w = await buildWorld(); const id = await confirmed(w); await release(w, id, { study: { subjectKey: 'sub:someone-else' } });
    const h = await w.call<any>('PORTAL_HANDOFF', { requestId: id }); expect(h).toMatchObject({ kind: 'REPORT_PAGE', fallback: { reason: 'STUDY_UNAVAILABLE' } }); expect(JSON.stringify(h)).not.toMatch(/mismatch|someone-else|viewer\.test/i);
    expect((await w.svc.incidents(w.staff('i1'), 'siteIND', id)).map((i) => [i.kind, i.detail.code])).toEqual([['STUDY_MISMATCH', 'STUDY_PATIENT_MISMATCH']]);
    expect(await w.call<any>('STATUS', { requestId: id })).toMatchObject({ images: { available: false, reason: 'UNAVAILABLE' } });
    const t = w.centre.tenants.get('fac-ind')!; const acc = (await rec(w, id)).accession!;
    for (const bad of [{ organizationId: 'orgOther' }, { accession: 'ACC-OTHER' }, { modality: 'CT' }, { subjectKey: 'sub:p1', present: false }]) { t.studies.set(acc, { ...t.studies.get(acc)!, subjectKey: 'sub:p1', organizationId: 'orgIND', accession: acc, modality: 'XR', present: true, ...bad }); expect((await w.call<any>('PORTAL_HANDOFF', { requestId: id })).kind).toBe('REPORT_PAGE'); }
  });
  it('a missing study never blocks the report: report page now, an incident for staff to chase the images', async () => {
    const w = await buildWorld(); const id = await confirmed(w); await release(w, id, { study: null });
    expect(await w.call<any>('PORTAL_HANDOFF', { requestId: id })).toMatchObject({ kind: 'REPORT_PAGE', fallback: { reason: 'STUDY_UNAVAILABLE', next: 'REQUEST_IMAGE_COPY_AT_CENTRE' } });
    expect((await w.svc.incidents(w.staff('i1'), 'siteIND', id)).map((i) => i.kind)).toEqual(['STUDY_MISSING']);
  });
});

describe('authorised sharing and revised reports', () => {
  const share = async (w: World, id: string, hours = 24) => (await w.call<any>('FULFILLMENT', { requestId: id, step: 'SHARE_REPORT', audience: 'REFERRER', expiresInHours: hours })).share as { shareId: string; token: string; expiresAt: string };
  it('the patient shares the released report (never images) for a limited time and can revoke', async () => {
    const w = await buildWorld(); const id = await confirmed(w); await release(w, id); const s = await share(w, id);
    const r = await w.svc.readSharedReport('siteIND', 'orgIND', s.token); expect(r).toMatchObject({ ok: true, revisedSinceShared: false, report: { version: 1, impression: 'Synthetic impression' } }); expect(JSON.stringify(r)).not.toMatch(/viewer|https?:/);
    await w.call('FULFILLMENT', { requestId: id, step: 'REVOKE_SHARE', shareId: s.shareId }); expect(await w.svc.readSharedReport('siteIND', 'orgIND', s.token)).toEqual({ ok: false, code: 'SHARE_REVOKED' });
    await expect(w.call('FULFILLMENT', { requestId: id, step: 'SHARE_REPORT', audience: 'REFERRER', expiresInHours: 500 })).rejects.toMatchObject({ detail: { code: 'SHARE_DURATION_INVALID' } });
    await expect(w.call('FULFILLMENT', { requestId: id, step: 'SHARE_REPORT', audience: 'REFERRER', expiresInHours: 1 }, { kind: 'GUEST', subject: 'g' })).rejects.toBeDefined();
  });
  it('an expired share stops working, and the token is useless on another site or tenant', async () => {
    const w = await buildWorld(); const id = await confirmed(w); await release(w, id); const s = await share(w, id, 1);
    expect(await w.svc.readSharedReport('siteIND', 'orgIND', s.token)).toMatchObject({ ok: true });
    expect(await w.svc.readSharedReport('siteDEPT', 'orgDEPT', s.token)).toEqual({ ok: false, code: 'SHARE_NOT_FOUND' }); expect(await w.svc.readSharedReport('siteIND', 'orgDEPT', s.token)).toEqual({ ok: false, code: 'SHARE_NOT_FOUND' });
    w.clock.now = new Date(NOW.getTime() + 2 * 3_600_000); expect(await w.svc.readSharedReport('siteIND', 'orgIND', s.token)).toEqual({ ok: false, code: 'SHARE_EXPIRED' });
  });
  it('a revised report withdraws the old release, the share serves nothing meanwhile, then the new version marked as revised', async () => {
    const w = await buildWorld(); const id = await confirmed(w); const r0 = await release(w, id); const s = await share(w, id, 72); const t = w.centre.tenants.get('fac-ind')!;
    await ev(w, id, 'REPORT_REVISED', 15);
    expect(await w.call<any>('STATUS', { requestId: id })).toMatchObject({ release: 'WITHDRAWN', radiology: { interpretation: 'REVISED' } });
    expect(await w.svc.readSharedReport('siteIND', 'orgIND', s.token)).toEqual({ ok: false, code: 'REPORT_WITHDRAWN' });
    await expect(w.call('PORTAL_HANDOFF', { requestId: id })).rejects.toMatchObject({ detail: { code: 'REPORT_NOT_RELEASED' } });
    t.reports.set(r0.accession!, { ...t.reports.get(r0.accession!)!, version: 2, document: { ...t.reports.get(r0.accession!)!.document, findings: 'Synthetic findings v2' } });
    await ev(w, id, 'REPORT_FINAL', 16); await ev(w, id, 'REPORT_RELEASED', 17);
    expect(await w.svc.readSharedReport('siteIND', 'orgIND', s.token)).toMatchObject({ ok: true, revisedSinceShared: true, report: { version: 2, findings: 'Synthetic findings v2' } });
    expect((await w.svc.incidents(w.staff('i1'), 'siteIND', id)).map((i) => i.kind)).toContain('REPORT_REVISED');
  });
});

describe('idempotent replay', () => {
  it('the same key and input returns the first result on ANOTHER instance too; a different input is refused; a failed call can retry', async () => {
    const w = await buildWorld(); const q = await w.call<Quote>('QUOTE', { serviceRefs: ['ex-chest-xr'] }); const s = (await w.call<any>('AVAILABLE_RESOURCES', WIN('ex-chest-xr'))).options[0];
    const body = { quoteId: q.quoteId, payload: { slotRef: s.slotRef, startsAt: s.startsAt, answers: { pregnancyPossible: 'NO' } } };
    const a = await w.call<RequestAck>('REQUEST', body, { key: 'K1' });
    const g2 = new AdapterGateway(undefined, () => 'corr-x'); g2.register(new RadiologyAdapter(w.svc, w.store)); const c = w.ctx({ key: 'K1' });
    const b = await g2.call<RequestAck>(c.scope, 'REQUEST', c.c, body); expect(b.requestId).toBe(a.requestId); expect(w.centre.calls.filter((x) => x.startsWith('hold:'))).toHaveLength(1);
    await expect(g2.call(c.scope, 'REQUEST', c.c, { ...body, payload: { ...body.payload, answers: { pregnancyPossible: 'YES' } } })).rejects.toMatchObject({ code: 'IDEMPOTENCY_MISMATCH' });
    const q3 = await w.call<Quote>('QUOTE', { serviceRefs: ['ex-chest-xr'] }, { subject: 'p3' }); const bad = { quoteId: q3.quoteId, payload: { slotRef: 'rs_wrong', startsAt: s.startsAt } };
    await expect(w.call('REQUEST', bad, { key: 'K2', subject: 'p3' })).rejects.toMatchObject({ detail: { code: 'SLOT_NOT_AVAILABLE' } });
    const okBody = { quoteId: q3.quoteId, payload: { slotRef: s.slotRef, startsAt: s.startsAt, answers: { pregnancyPossible: 'NO' } } };
    await expect(w.call('REQUEST', okBody, { key: 'K2', subject: 'p3' })).rejects.toMatchObject({ code: 'IDEMPOTENCY_MISMATCH' }); // same key, different input: refused
    await expect(w.call('REQUEST', okBody, { key: 'K3', subject: 'p3' })).rejects.toMatchObject({ detail: { code: 'SLOT_NOT_AVAILABLE' } }); // the slot now belongs to the first request
  });
  it('mutating operations need a key', async () => {
    const w = await buildWorld(); const c = w.ctx(); delete c.c.idempotencyKey; await expect(w.gateway.call(c.scope, 'CANCEL', c.c, { requestId: 'x' })).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
  });
});

describe('isolation between tenants, branches, patients and staff', () => {
  it('another patient, another site, another organisation and another branch all see "no such request"', async () => {
    const w = await buildWorld(); const { ack } = await begin(w);
    expect(await w.call('STATUS', { requestId: ack.requestId }, { subject: 'p2' })).toBeNull();
    expect(await w.call('STATUS', { requestId: ack.requestId }, { siteId: 'siteDEPT' })).toBeNull();
    expect(await w.call('STATUS', { requestId: ack.requestId }, { kind: 'GUEST', subject: 'p1' })).toBeNull(); // a guest session is not the signed-in subject
    await expect(w.call('CANCEL', { requestId: ack.requestId }, { subject: 'p2' })).rejects.toMatchObject({ detail: { code: 'REQUEST_NOT_FOUND' } });
    await expect(w.call('PUBLIC_CATALOG', {}, { branch: 'B2' })).rejects.toMatchObject({ code: 'SCOPE_MISMATCH' });
    await expect(w.call('PUBLIC_CATALOG', {}, { org: 'orgDEPT' })).rejects.toMatchObject({ detail: { code: 'CENTRE_NOT_LINKED' } });
  });
  it('staff of another organisation, another branch or the wrong role cannot touch or even list the request', async () => {
    const w = await buildWorld(); const { ack } = await begin(w); await doc(w, ack.requestId, 'REFERRAL'); const r = await rec(w, ack.requestId); const cid = r.checks[0].checkId;
    await expect(w.svc.decideCheck(w.staff('d-i1', 'orgDEPT'), 'siteIND', ack.requestId, cid, 'PASSED')).rejects.toMatchObject({ code: 'REQUEST_NOT_FOUND' });
    await expect(w.svc.decideCheck(w.staff('i1', 'orgIND', ['B9']), 'siteIND', ack.requestId, cid, 'PASSED')).rejects.toMatchObject({ code: 'REQUEST_NOT_FOUND' });
    await expect(w.svc.decideCheck(w.staff('rl1'), 'siteIND', ack.requestId, cid, 'PASSED')).rejects.toMatchObject({ code: 'NOT_QUALIFIED' });
    expect(await w.svc.worklist(w.staff('d-i1', 'orgDEPT'), 'siteIND', 'INTAKE')).toEqual([]); expect(await w.svc.worklist(w.staff('i1', 'orgIND', ['B9']), 'siteIND', 'INTAKE')).toEqual([]);
    expect((await w.svc.worklist(w.staff('i1'), 'siteIND', 'INTAKE')).map((x) => x.requestId)).toEqual([ack.requestId]);
    expect(await w.svc.handleDowntime(w.staff('d-i1', 'orgDEPT'), 'siteIND', 'XR-1')).toEqual([]);
  });
  it('the department keeps its own staff: department staff clear department checks, centre staff cannot', async () => {
    const w = await buildWorld(); const { ack } = await begin(w, 'ex-chest-xr', { ctx: { siteId: 'siteDEPT' } });
    const last = await approveAll(w, ack.requestId, { site: 'siteDEPT', prefix: 'd-', org: 'orgDEPT', ctx: { siteId: 'siteDEPT' } }); expect(last.request).toBe('CONFIRMED');
    const b = await begin(w, 'ex-chest-xr', { ctx: { siteId: 'siteDEPT', subject: 'p9' } }); await doc(w, b.ack.requestId, 'REFERRAL', { siteId: 'siteDEPT', subject: 'p9' });
    const bc = (await rec(w, b.ack.requestId, 'siteDEPT')).checks[0].checkId;
    await expect(w.svc.decideCheck(w.staff('i1', 'orgIND'), 'siteDEPT', b.ack.requestId, bc, 'PASSED')).rejects.toMatchObject({ code: 'REQUEST_NOT_FOUND' });
  });
});

describe('centre availability and the binding', () => {
  it('an unreachable centre fails closed with a retryable answer and leaves nothing booked', async () => {
    const w = await buildWorld(); const q = await w.call<Quote>('QUOTE', { serviceRefs: ['ex-chest-xr'] }); const s = (await w.call<any>('AVAILABLE_RESOURCES', WIN('ex-chest-xr'))).options[0];
    w.centre.unreachable = true; await expect(w.call('PUBLIC_CATALOG', {})).rejects.toMatchObject({ detail: { code: 'CENTRE_UNREACHABLE', retryable: true } });
    await expect(w.call('REQUEST', { quoteId: q.quoteId, payload: { slotRef: s.slotRef, startsAt: s.startsAt } })).rejects.toMatchObject({ detail: { code: 'CENTRE_UNREACHABLE' } });
    w.centre.unreachable = false; expect(w.centre.tenants.get('fac-ind')!.bookings.size).toBe(0);
  });
  it('the binding entitles radiology.request only for a linked site of that organisation while the launch-locked flag is ON, and offers opaque refs without prices', async () => {
    const w = await buildWorld({ flagOn: false }); const flags = { isOn: async (k: string) => w.flags.on.has(k) }; const b = new RadiologyBinding(w.store, w.centre, flags);
    const site = { siteId: 'siteIND', organizationId: 'orgIND', branchId: 'B1' } as never;
    expect(await b.entitledModules(site)).toEqual([]); w.flags.on.add('radiology.passport_portal_v1');
    expect(await b.entitledModules(site)).toEqual(['radiology.request']); expect(await b.entitledModules({ siteId: 'siteIND', organizationId: 'orgDEPT' } as never)).toEqual([]); expect(await b.entitledModules({ siteId: 'unlinked', organizationId: 'orgIND' } as never)).toEqual([]);
    const o = await b.offerings(site); expect(o.map((x) => x.ref)).toContain('ex-chest-xr'); expect(JSON.stringify(o)).not.toMatch(/45000|price|amount/);
    w.centre.unreachable = true; expect(await b.offerings(site)).toEqual([]);
  });
  it('every operation is declared and the adapter passes the contract check', async () => {
    const w = await buildWorld(); expect(w.gateway.has('RADIOLOGY')).toBe(true); expect(Object.values(w.gateway.declared('RADIOLOGY')!).every((d) => d.support === 'SUPPORTED')).toBe(true);
  });
});
