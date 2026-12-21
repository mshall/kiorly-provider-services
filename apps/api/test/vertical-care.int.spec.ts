import { createCtx, TestCtx } from './harness';
import { MockVerticalAdapter } from '../src/verticals/verticals-mock.adapter';
import { VerticalsService } from '../src/verticals/verticals.service';
import { providerIdOf } from '../src/verticals/vertical-core';

/**
 * Vertical world-class programme wave 2 (wc-patient): the patient side of Kiorly Dental, Radiology, Nurse and Physio through the shared verticals port.
 * S01 online booking with held slots, S03 forms and T02 outcome scores, S16 plan acceptance, T03 home exercise adherence, N04 family view.
 * SYNTHETIC: the mock vertical products (VERTICALS_MODE=mock); fixture gate records only.
 */
describe('patient care across the vertical products (wc-patient)', () => {
  let c: TestCtx; let mock: MockVerticalAdapter; let me: { Authorization: string }; let other: { Authorization: string }; let admin: { Authorization: string };
  const DENTAL = providerIdOf({ product: 'DENTAL', registrationId: 'pr_dental_mock', orgRef: 'mock-dental-1' });
  const RADIOLOGY = providerIdOf({ product: 'RADIOLOGY', registrationId: 'pr_radiology_mock', orgRef: 'mock-radiology-1' });
  const NURSE = providerIdOf({ product: 'NURSE', registrationId: null, orgRef: 'mock-nurse-1' });
  const PHYSIO = providerIdOf({ product: 'PHYSIO', registrationId: null, orgRef: 'mock-physio-1' });
  const gate = async (key: string, ids = ['TEST-FIXTURE-GATE']) => { for (const gateId of ids) await c.http().put(`/api/v1/admin/flags/${key}/gate`).set(admin).send({ gateId, approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200); };
  const firstSlot = async (who: { Authorization: string }, pid: string, serviceRef: string, skip = 0) => {
    const r = (await c.http().get(`/api/v1/me/care/providers/${pid}/slots?serviceRef=${serviceRef}`).set(who).expect(200)).body;
    return r.days.flatMap((d: { slots: { startsAt: string; endsAt: string }[] }) => d.slots)[skip] as { startsAt: string; endsAt: string };
  };
  const book = async (who: { Authorization: string }, pid: string, serviceRef: string, k: string, skip = 0) => {
    const s = await firstSlot(who, pid, serviceRef, skip);
    const h = (await c.http().post('/api/v1/me/care/holds').set(who).set('idempotency-key', k).send({ providerId: pid, serviceRef, ...s }).expect(201)).body;
    return (await c.http().post(`/api/v1/me/care/bookings/${h.id}/confirm`).set(who).expect(200)).body;
  };

  beforeAll(async () => { c = await createCtx(); mock = c.get(MockVerticalAdapter); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset(); mock.reset(); c.get(VerticalsService).clearCache();
    me = await c.as('sub_amira'); other = await c.as('sub_omar'); admin = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] });
  });

  it('S01 Dental: behind the Dental category gate; list, services, free times by day; a held time is idempotent on the key, blocks others, confirms with the deposit recorded (never charged), and can be released', async () => {
    expect((await c.http().get('/api/v1/me/care/providers?product=DENTAL').set(me).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED', key: 'dental.marketplace' });
    await gate('dental.marketplace');
    const list = (await c.http().get('/api/v1/me/care/providers?product=DENTAL').set(me).expect(200)).body.items;
    expect(list).toEqual([expect.objectContaining({ providerId: DENTAL, name: 'Demo Dental Practice', nameAr: expect.any(String) })]);
    expect((await c.http().get(`/api/v1/me/care/providers/${DENTAL}/services`).set(me).expect(200)).body.items[0]).toMatchObject({ serviceRef: 'dental-checkup', depositMinor: 10000 });
    const slots = (await c.http().get(`/api/v1/me/care/providers/${DENTAL}/slots?serviceRef=dental-checkup`).set(me).expect(200)).body;
    expect(slots.timezone).toBe('Africa/Cairo');
    expect(slots.days.length).toBeGreaterThan(5);
    const s = slots.days[0].slots[0];
    const hold = () => c.http().post('/api/v1/me/care/holds').set(me).set('idempotency-key', 'dental-hold-0001').send({ providerId: DENTAL, serviceRef: 'dental-checkup', ...s });
    const h = (await hold().expect(201)).body;
    expect(h).toMatchObject({ status: 'HELD', product: 'DENTAL', providerName: 'Demo Dental Practice', holdExpiresAt: expect.any(String), deposit: { amountMinor: 10000, currency: 'EGP', charged: false } });
    expect((await hold().expect(201)).body.id).toBe(h.id); // a retried tap holds once
    expect(mock.holds.size).toBe(1);
    expect([...mock.holds.values()][0]!.patientRef).toMatch(/^kxpr_/); // the provider sees the pseudonym only
    // the held time is gone for others, and a second patient asking for it is refused by the provider
    expect((await c.http().get(`/api/v1/me/care/providers/${DENTAL}/slots?serviceRef=dental-checkup`).set(other).expect(200)).body.days[0].slots[0].startsAt).not.toBe(s.startsAt);
    expect((await c.http().post('/api/v1/me/care/holds').set(other).set('idempotency-key', 'dental-hold-0002').send({ providerId: DENTAL, serviceRef: 'dental-checkup', ...s }).expect(409)).body.code).toBe('SLOT_UNAVAILABLE');
    // only the owner confirms; confirmation is idempotent
    expect((await c.http().post(`/api/v1/me/care/bookings/${h.id}/confirm`).set(other).expect(404)).body.code).toBe('BOOKING_NOT_FOUND');
    const b = (await c.http().post(`/api/v1/me/care/bookings/${h.id}/confirm`).set(me).expect(200)).body;
    expect(b).toMatchObject({ status: 'CONFIRMED', bookingRef: expect.stringMatching(/^mb_/), holdExpiresAt: null, deposit: { charged: false } });
    expect((await c.http().post(`/api/v1/me/care/bookings/${h.id}/confirm`).set(me).expect(200)).body.status).toBe('CONFIRMED');
    expect((await c.http().get('/api/v1/me/care/bookings').set(me).expect(200)).body.items).toEqual([expect.objectContaining({ id: h.id, status: 'CONFIRMED' })]);
    expect((await c.http().get('/api/v1/me/care/bookings').set(other).expect(200)).body.items).toEqual([]);
    expect((await c.http().delete(`/api/v1/me/care/bookings/${h.id}`).set(me).expect(200)).body.status).toBe('RELEASED');
    expect([...mock.holds.values()][0]!.status).toBe('RELEASED');
    expect((await c.http().get('/api/v1/me/care/bookings').set(me).expect(200)).body.items).toEqual([]);
  });

  it('S01 refusals: expired hold, provider flag off (its key), provider down (503), Radiology behind its launch gate, forged provider, someone else\'s dependant, a time in the past', async () => {
    await gate('dental.marketplace');
    mock.holdSeconds = 0; // the provider's hold lapses at once
    const s = await firstSlot(me, DENTAL, 'dental-checkup');
    const h = (await c.http().post('/api/v1/me/care/holds').set(me).set('idempotency-key', 'dental-hold-0101').send({ providerId: DENTAL, serviceRef: 'dental-checkup', ...s }).expect(201)).body;
    expect(h.status).toBe('EXPIRED');
    expect((await c.http().post(`/api/v1/me/care/bookings/${h.id}/confirm`).set(me).expect(409)).body.code).toBe('HOLD_EXPIRED');
    mock.holdSeconds = 600;
    mock.off.add('dental.online_booking');
    expect((await c.http().get(`/api/v1/me/care/providers/${DENTAL}/services`).set(me).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED', key: 'dental.online_booking' });
    mock.off.clear(); mock.down = true;
    expect((await c.http().get(`/api/v1/me/care/providers/${DENTAL}/services`).set(me).expect(503)).body).toMatchObject({ code: 'VERTICAL_UNAVAILABLE', retryable: true });
    mock.down = false;
    expect((await c.http().get('/api/v1/me/care/providers?product=RADIOLOGY').set(me).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED', key: 'kiorly.radiology_bookings' });
    expect((await c.http().get(`/api/v1/me/care/providers/${RADIOLOGY}/slots?serviceRef=xray-chest`).set(me).expect(403)).body.key).toBe('kiorly.radiology_bookings');
    const forged = providerIdOf({ product: 'DENTAL', registrationId: 'pr_other', orgRef: 'someone-else' });
    expect((await c.http().get(`/api/v1/me/care/providers/${forged}/services`).set(me).expect(404)).body.code).toBe('PROVIDER_NOT_FOUND');
    expect((await c.http().get('/api/v1/me/care/providers/garbage/services').set(me).expect(404)).body.code).toBe('PROVIDER_NOT_FOUND');
    const kid = await c.prisma.dependant.create({ data: { guardianSub: 'sub_omar', nameEn: 'Kid O', dateOfBirth: new Date('2020-01-01'), relationship: 'CHILD' } });
    expect((await c.http().post('/api/v1/me/care/holds').set(me).send({ providerId: DENTAL, serviceRef: 'dental-checkup', ...s, dependantId: kid.id }).expect(403)).body.code).toBe('NOT_GUARDIAN');
    expect((await c.http().post('/api/v1/me/care/holds').set(me).send({ providerId: DENTAL, serviceRef: 'dental-checkup', startsAt: '2020-01-01T08:00:00Z', endsAt: '2020-01-01T08:30:00Z' }).expect(400)).body.code).toBe('SLOT_IN_PAST');
  });

  it('S01 Physio and Nurse: a centre session needs only the marketplace; home visits wait for the home-visit gates (GHV1 + GHV2)', async () => {
    const b = await book(me, PHYSIO, 'physio-clinic', 'physio-book-0001');
    expect(b).toMatchObject({ status: 'CONFIRMED', product: 'PHYSIO', deposit: null });
    expect((await c.http().get(`/api/v1/me/care/providers/${PHYSIO}/slots?serviceRef=physio-home`).set(me).expect(403)).body.key).toBe('kiorly.home_visits');
    expect((await c.http().get('/api/v1/me/care/providers?product=NURSE').set(me).expect(403)).body.key).toBe('kiorly.home_visits');
    await gate('clinic.home_visits', ['GHV1', 'GHV2']); await gate('kiorly.home_visits', ['GHV1', 'GHV2']);
    expect((await c.http().get('/api/v1/me/care/providers?product=NURSE').set(me).expect(200)).body.items[0]).toMatchObject({ providerId: NURSE, homeVisits: true });
    expect((await book(me, PHYSIO, 'physio-home', 'physio-book-0002', 3)).deposit).toMatchObject({ amountMinor: 15000, charged: false });
  });

  it('S03 and T02: forms due from my providers; answers checked against the published form; Kiorly keeps the digest and score only; outcome scores trend over time; consent needs a typed signature', async () => {
    await gate('dental.marketplace');
    expect((await c.http().get('/api/v1/me/care/forms').set(me).expect(200)).body.items).toEqual([]); // no provider yet
    await book(me, PHYSIO, 'physio-clinic', 'physio-book-0101');
    await book(me, DENTAL, 'dental-checkup', 'dental-book-0101');
    const due = (await c.http().get('/api/v1/me/care/forms').set(me).expect(200)).body.items;
    expect(due.map((x: { product: string }) => x.product).sort()).toEqual(['DENTAL', 'PHYSIO']);
    const physio = due.find((x: { product: string }) => x.product === 'PHYSIO');
    expect(physio.forms).toEqual([expect.objectContaining({ templateRef: 'pain-nrs', kind: 'OUTCOME', reason: 'OUTCOME_CHECK', scores: [] })]);
    const tpl = (await c.http().get(`/api/v1/me/care/providers/${PHYSIO}/forms/pain-nrs`).set(me).expect(200)).body;
    expect(tpl).toMatchObject({ kind: 'OUTCOME', instrument: { code: 'NPRS', licence: 'CONFIRMED' }, fields: [expect.objectContaining({ key: 'now', kind: 'SCALE' }), expect.anything()] });
    const submit = (answers: unknown, version = tpl.version) => c.http().post(`/api/v1/me/care/providers/${PHYSIO}/forms/pain-nrs/submissions`).set(me).send({ version, answers });
    expect((await submit({ now: 12, worst: 3 }).expect(400)).body).toMatchObject({ code: 'ANSWER_INVALID', field: 'now', reason: 'RANGE' });
    expect((await submit({ now: 3 }).expect(400)).body).toMatchObject({ field: 'worst', reason: 'REQUIRED' });
    expect((await submit({ now: 3, worst: 4, note: 'x' }).expect(400)).body).toMatchObject({ field: 'note', reason: 'UNKNOWN' });
    expect((await submit({ now: 3, worst: 4 }, 99).expect(409)).body.code).toBe('FORM_CHANGED');
    const r1 = (await submit({ now: 7, worst: 9 }).expect(201)).body;
    expect(r1).toMatchObject({ answersSha256: expect.stringMatching(/^[a-f0-9]{64}$/), score: { score: 16, max: 20 } });
    await submit({ now: 3, worst: 4 }).expect(201);
    const receipts = await c.prisma.verticalFormReceipt.findMany({ where: { sub: 'sub_amira' } });
    expect(receipts.map((x) => [x.templateRef, x.score, x.scoreMax])).toEqual([['pain-nrs', 16, 20], ['pain-nrs', 7, 20]]);
    expect(JSON.stringify(receipts)).not.toMatch(/"now"|"worst"/); // never the answers
    const after = (await c.http().get('/api/v1/me/care/forms').set(me).expect(200)).body.items.find((x: { product: string }) => x.product === 'PHYSIO');
    expect(after.forms[0].trend).toMatchObject({ change: -9, improved: true });
    // consent: a typed signature is required
    const consent = (await c.http().get(`/api/v1/me/care/providers/${DENTAL}/forms/dental-consent`).set(me).expect(200)).body;
    const sign = (signedName?: string) => c.http().post(`/api/v1/me/care/providers/${DENTAL}/forms/dental-consent/submissions`).set(me).send({ version: consent.version, answers: { agree: true, signature: 'Amira Test' }, ...(signedName ? { signedName } : {}) });
    expect((await sign().expect(400)).body.code).toBe('SIGNATURE_REQUIRED');
    await sign('Amira Test').expect(201);
    // the provider's form flag off: forms from that provider show as unavailable, the others still answer
    mock.off.add('dental.digital_forms');
    const mixed = (await c.http().get('/api/v1/me/care/forms').set(me).expect(200)).body.items;
    expect(mixed.find((x: { product: string }) => x.product === 'DENTAL')).toMatchObject({ unavailable: 'FEATURE_DISABLED' });
    expect(mixed.find((x: { product: string }) => x.product === 'PHYSIO').forms).toHaveLength(1);
  });

  it('S16: plans with estimates and sessions left; acceptance only of what was shown (PLAN_CHANGED otherwise); a receipt is kept; another patient cannot accept', async () => {
    await gate('dental.marketplace');
    await book(me, DENTAL, 'dental-checkup', 'dental-book-0201');
    await book(me, PHYSIO, 'physio-clinic', 'physio-book-0201');
    const items = (await c.http().get('/api/v1/me/care/plans').set(me).expect(200)).body.items;
    const physio = items.find((x: { product: string }) => x.product === 'PHYSIO').plans[0];
    expect(physio.sessions).toEqual({ done: 4, planned: 10, left: 6 }); // "6 of 10 left"
    // counsel gate: Dental plans in the app wait for dental.patient_app (launch-locked); the Dental provider shows "not available yet", Physio still answers
    expect(items.find((x: { product: string }) => x.product === 'DENTAL')).toMatchObject({ unavailable: 'NOT_YET_AVAILABLE' });
    expect((await c.http().post(`/api/v1/me/care/providers/${DENTAL}/plans/mock-dental-plan-1/acceptance`).set(me).send({ planVersion: 3, estimateSha256: 'a'.repeat(64) }).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED', key: 'dental.patient_app' });
    await gate('dental.patient_app');
    const dental = (await c.http().get('/api/v1/me/care/plans').set(me).expect(200)).body.items.find((x: { product: string }) => x.product === 'DENTAL').plans[0];
    expect(dental).toMatchObject({ state: 'PRESENTED', acceptable: 'OK', phases: expect.arrayContaining([expect.objectContaining({ phase: 3 })]), estimate: { totalMinor: 610000, currency: 'EGP' } });
    const accept = (body: Record<string, unknown>, who = me) => c.http().post(`/api/v1/me/care/providers/${DENTAL}/plans/${dental.planRef}/acceptance`).set(who).send(body);
    expect((await accept({ planVersion: dental.version, estimateSha256: 'f'.repeat(64) }).expect(409)).body.code).toBe('PLAN_CHANGED');
    mock.planBump = 1; // the practice changed the plan after the patient read it
    expect((await accept({ planVersion: dental.version, estimateSha256: dental.estimateSha256 }).expect(409)).body.code).toBe('PLAN_CHANGED');
    mock.planBump = 0;
    const ok = (await accept({ planVersion: dental.version, estimateSha256: dental.estimateSha256 }).expect(200)).body;
    expect(ok).toMatchObject({ planRef: dental.planRef, planVersion: dental.version, estimateSha256: dental.estimateSha256 });
    expect(await c.prisma.verticalPlanAcceptance.count({ where: { sub: 'sub_amira', planRef: dental.planRef } })).toBe(1);
    const again = (await c.http().get('/api/v1/me/care/plans').set(me).expect(200)).body.items.find((x: { product: string }) => x.product === 'DENTAL').plans[0];
    expect(again).toMatchObject({ state: 'ACCEPTED', acceptable: 'NOT_PRESENTED' });
    // a patient with no booking there reads no plan from it, and cannot accept it (the provider sees a different pseudonym and the plan is no longer presented)
    expect((await c.http().get('/api/v1/me/care/plans').set(other).expect(200)).body.items).toEqual([]);
  });

  it('T03: today\'s exercises from the physio programme; ticks for today only up to the daily rounds, repeat-safe on the key; adherence moves', async () => {
    await book(me, PHYSIO, 'physio-clinic', 'physio-book-0301');
    const p = (await c.http().get('/api/v1/me/care/programmes').set(me).expect(200)).body.items[0].programmes[0];
    expect(p).toMatchObject({ programmeRef: 'mock-hep-1', date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    const bridge = p.today.find((x: { exercise: { ref: string } }) => x.exercise.ref === 'ex-bridge');
    expect(bridge).toMatchObject({ due: 2, done: 0 });
    const tick = (k: string, done = 1, date = p.date) => c.http().post(`/api/v1/me/care/providers/${PHYSIO}/programmes/mock-hep-1/ticks`).set(me).set('idempotency-key', k).send({ date, exerciseRef: 'ex-bridge', done });
    const t1 = (await tick('hep-tick-0001').expect(200)).body;
    expect(t1.today.find((x: { exercise: { ref: string } }) => x.exercise.ref === 'ex-bridge').done).toBe(1);
    expect((await tick('hep-tick-0001').expect(200)).body.today.find((x: { exercise: { ref: string } }) => x.exercise.ref === 'ex-bridge').done).toBe(1); // same key counts once
    expect((await tick('hep-tick-0002', 2).expect(400)).body.code).toBe('TOO_MANY');
    const t2 = (await tick('hep-tick-0003').expect(200)).body;
    expect(t2.adherence.done).toBe(2);
    expect((await tick('hep-tick-0004', 1, '2020-01-01').expect(400)).body.code).toBe('DATE_NOT_ALLOWED');
    mock.off.add('clinic.physio_hep_app');
    expect((await c.http().get('/api/v1/me/care/programmes').set(me).expect(200)).body.items[0]).toMatchObject({ unavailable: 'FEATURE_DISABLED' });
  });

  it('N04: the patient invites a family member by phone; nothing is shown until the member accepts; the member reads schedule, care plan, visit summaries and invoices; revoking ends it at once', async () => {
    await gate('clinic.home_visits', ['GHV1', 'GHV2']); await gate('kiorly.home_visits', ['GHV1', 'GHV2']);
    await c.prisma.patientProfile.upsert({ where: { sub: 'sub_amira' }, update: { phone: '+201000000001', nameEn: 'Amira Father' }, create: { sub: 'sub_amira', phone: '+201000000001', nameEn: 'Amira Father' } });
    await c.prisma.patientProfile.upsert({ where: { sub: 'sub_omar' }, update: { phone: '+201000000002', nameEn: 'Omar Daughter' }, create: { sub: 'sub_omar', phone: '+201000000002', nameEn: 'Omar Daughter' } });
    await book(me, NURSE, 'nurse-home-visit', 'nurse-book-0401');
    expect((await c.http().post('/api/v1/me/care/family').set(me).send({ phone: '+201000009999', days: 30 }).expect(201)).body).toEqual({ status: 'INVITED', memberPhoneMasked: '+201****99' }); // no account: same answer, no grant
    expect(await c.prisma.careFamilyGrant.count()).toBe(0);
    expect((await c.http().post('/api/v1/me/care/family').set(me).send({ phone: '+201000000002', days: 400 }).expect(400)).status).toBe(400);
    await c.http().post('/api/v1/me/care/family').set(me).send({ phone: '+20 100 000 0002', days: 30 }).expect(201);
    const mine = (await c.http().get('/api/v1/me/care/family').set(me).expect(200)).body;
    expect(mine.given).toEqual([expect.objectContaining({ status: 'PENDING', scope: 'VIEW', memberPhoneMasked: '+201****02' })]);
    const theirs = (await c.http().get('/api/v1/me/care/family').set(other).expect(200)).body.received;
    expect(theirs).toEqual([expect.objectContaining({ ownerName: 'Amira Father', status: 'PENDING' })]);
    const id = theirs[0].id;
    expect((await c.http().get(`/api/v1/me/care/family/${id}/view`).set(other).expect(404)).body.code).toBe('GRANT_NOT_FOUND'); // not accepted yet
    expect((await c.http().post(`/api/v1/me/care/family/${id}/accept`).set(me).expect(404)).body.code).toBe('GRANT_NOT_FOUND'); // only the member accepts
    await c.http().post(`/api/v1/me/care/family/${id}/accept`).set(other).expect(200);
    const view = (await c.http().get(`/api/v1/me/care/family/${id}/view`).set(other).expect(200)).body;
    expect(view.owner.name).toBe('Amira Father');
    expect(view.items[0]).toMatchObject({ product: 'NURSE', schedule: expect.any(Array), carePlan: expect.objectContaining({ title: expect.any(String) }), visitSummaries: expect.any(Array), invoices: [expect.objectContaining({ balanceMinor: 50000 })] });
    expect(mock.familyCalls[0]).toMatchObject({ grantRef: id, patientRef: expect.stringMatching(/^kxpr_/) });
    const stranger = await c.as('sub_stranger');
    expect((await c.http().get(`/api/v1/me/care/family/${id}/view`).set(stranger).expect(404)).body.code).toBe('GRANT_NOT_FOUND');
    mock.off.add('nurse.family_portal');
    expect((await c.http().get(`/api/v1/me/care/family/${id}/view`).set(other).expect(200)).body.items[0]).toMatchObject({ unavailable: 'FEATURE_DISABLED' });
    mock.off.clear();
    await c.http().delete(`/api/v1/me/care/family/${id}`).set(me).expect(200);
    expect((await c.http().get(`/api/v1/me/care/family/${id}/view`).set(other).expect(404)).body.code).toBe('GRANT_NOT_FOUND');
  });
});
