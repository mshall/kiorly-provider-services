import { signKiorlyRequest, signWebhook } from '@kiorly/contracts';
import { createCtx, futureSlot, seedProvider, TestCtx } from './harness';
import { encryptField } from '@kiorly/platform/common/crypto';
import { ReliabilityService } from '@kiorly/platform/reliability/reliability-public';
import { MockVerticalAdapter } from '../src/verticals/verticals-mock.adapter';
import { VerticalsService } from '../src/verticals/verticals.service';
import { providerIdOf } from '../src/verticals/vertical-core';

/**
 * Patient reliability record (founder 4 Dec 2026: providers NEVER rate patients publicly; a private, fact-based record instead). SYNTHETIC data only.
 * Proves: no public exposure, per-provider scope, rolling-window expiry, the dispute flow, provider excuses, the valued-patient badge with consent,
 * protection-never-exclusion (no booking block, urgent and emergency exemption), conduct reports with appeal, ops configuration, and that every view is audited.
 */
describe('patient reliability record (kiorly.patient_reliability)', () => {
  let c: TestCtx; let me: { Authorization: string }; let ops: { Authorization: string }; let pid: string;
  const DAY = 86400_000;
  const gate = async (key: string, ids: string[]) => { for (const gateId of ids) await c.http().put(`/api/v1/admin/flags/${key}/gate`).set(ops).send({ gateId, approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200); };
  const flagOff = (key: string) => c.http().put(`/api/v1/admin/flags/${key}/values`).set(ops).send({ scope: 'GLOBAL', value: 'OFF', reason: 'test', ticket: 'T-1', emergency: true }).expect(200);
  /** A past Kiorly booking that already ended (system history; the facts are DERIVED from these rows, never typed). */
  let n = 0;
  const past = async (status: string, daysAgo: number, o: { sub?: string; tenantId?: string; cancelledBy?: string; cancelHoursBefore?: number; urgency?: string; dependantId?: string } = {}) => {
    const startsAt = new Date(Date.now() - daysAgo * DAY);
    const id = `kx_bk_hist_${++n}`;
    await c.prisma.bookingIntent.create({ data: { id, sub: o.sub ?? 'sub_amira', dependantId: o.dependantId, providerId: pid, clinicId: 'cl_1', clinicianId: 'dr_1', tenantId: o.tenantId ?? 'tn_1', typeId: 'typ_1', startsAt, endsAt: new Date(startsAt.getTime() + 30 * 60_000), status, cancelledBy: o.cancelledBy, terminalAt: o.cancelHoursBefore !== undefined ? new Date(startsAt.getTime() - o.cancelHoursBefore * 3600_000) : startsAt, urgency: o.urgency } });
    return id;
  };
  const hold = (auth = me, body: Record<string, unknown> = {}, hours = 72) => c.http().post('/api/v1/bookings').set(auth).send({ providerId: pid, typeId: 'typ_1', ...futureSlot(hours), ...body });
  const signed = (path: string, b: Record<string, unknown>, org = 'tn_1') => {
    const full = `/api/v1/vertical/reliability/${path}`; const raw = JSON.stringify(b);
    const sig = signKiorlyRequest({ clientKey: 'kx_dev_client', clientSecret: 'kx_dev_webhook_secret', method: 'POST', path: full, body: raw });
    return c.http().post(full).set({ ...sig.headers, 'X-Kiorly-Org-Ref': org, 'content-type': 'application/json' }).send(raw);
  };
  const indicator = (bookingRef: string, org = 'tn_1') => signed('indicator', { bookingRef }, org);

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    c.kiorly.slots = [futureSlot(72), futureSlot(2), futureSlot(96), futureSlot(120)];
    pid = await seedProvider(c, {});
    me = await c.as('sub_amira');
    ops = await c.as('ops_1', { roles: ['ops_admin', 'super_admin'] });
    await c.http().put('/api/v1/me/profile').set(me).send({ nameEn: 'Amira Samy' });
    await gate('kiorly.patient_reliability', ['GREL1']);
    await gate('kiorly.valued_patient_badge', ['GREL1']);
  });

  it('flags are launch-locked: without counsel evidence the provider read and the patient page are 403, and booking is unaffected', async () => {
    await c.prisma.flagGateEvidence.deleteMany({ where: { gateId: 'GREL1' } }); c.flags.invalidate();
    const h = (await hold().expect(201)).body;
    expect((await indicator(h.id).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED', key: 'kiorly.patient_reliability' });
    expect((await c.http().get('/api/v1/me/reliability').set(me).expect(403)).body.code).toBe('FEATURE_DISABLED');
    const defs = await c.prisma.flagDefinition.findMany({ where: { key: { in: ['kiorly.patient_reliability', 'kiorly.valued_patient_badge', 'kiorly.reliability_deposit_rule'] } } });
    expect(defs.map((d) => [d.key, d.launchLocked, d.gateHint?.includes('151/2020')]).sort()).toEqual([['kiorly.patient_reliability', true, true], ['kiorly.reliability_deposit_rule', true, false], ['kiorly.valued_patient_badge', true, true]]);
    expect(defs.find((d) => d.key === 'kiorly.reliability_deposit_rule')?.gateIds).toEqual(['GREL1', 'GREL2']);
  });

  it('flag OFF contract (global and market): 403 FEATURE_DISABLED {key, scope} for the provider read and the patient page; badge OFF refuses the badge; deposit rule OFF asks no deposit; booking unaffected; reversible', async () => {
    await gate('kiorly.reliability_deposit_rule', ['GREL1', 'GREL2']);
    await c.http().put('/api/v1/admin/reliability/config').set(ops).send({ depositAmountMinor: 5000, reason: 'fixture amount' }).expect(200);
    for (let i = 1; i <= 3; i++) await past('NO_SHOW', i * 10);
    const set = (key: string, scope: 'GLOBAL' | 'MARKET', value: 'ON' | 'OFF') => c.http().put(`/api/v1/admin/flags/${key}/values`).set(ops).send({ scope, ...(scope === 'MARKET' ? { scopeId: 'EG' } : {}), value, reason: 'test', ticket: 'T-1', emergency: true }).expect(200);
    for (const scope of ['GLOBAL', 'MARKET'] as const) {
      await set('kiorly.reliability_deposit_rule', scope, 'OFF');
      c.kiorly.slots = [futureSlot(72)];
      const b = (await hold().expect(201)).body;
      expect(await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({ depositStatus: 'NONE' });
      await set('kiorly.reliability_deposit_rule', scope, 'ON');
      await set('kiorly.valued_patient_badge', scope, 'OFF');
      expect((await c.http().put('/api/v1/me/reliability/badge').set(me).send({ visible: true }).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED', key: 'kiorly.valued_patient_badge', scope });
      await set('kiorly.valued_patient_badge', scope, 'ON');
      await c.http().put('/api/v1/me/reliability/badge').set(me).send({ visible: true }).expect(200);
      await set('kiorly.patient_reliability', scope, 'OFF');
      expect((await indicator(b.id).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED', key: 'kiorly.patient_reliability', scope });
      expect((await c.http().get('/api/v1/me/reliability').set(me).expect(403)).body).toMatchObject({ code: 'FEATURE_DISABLED', key: 'kiorly.patient_reliability', scope });
      c.kiorly.slots = [futureSlot(96)];
      const off = (await hold(me, {}, 96).expect(201)).body; // booking never depends on it
      expect(await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: off.id } })).toMatchObject({ depositStatus: 'NONE' });
      await set('kiorly.patient_reliability', scope, 'ON');
      await indicator(b.id).expect(200);
      await c.prisma.bookingIntent.deleteMany({ where: { id: { in: [b.id, off.id] } } });
    }
  });

  it('provider indicator: NEW, RELIABLE, then factual text; only for an active booking at the caller; every view audited', async () => {
    const h = (await hold().expect(201)).body;
    let r = (await indicator(h.id).expect(200)).body;
    expect(r).toMatchObject({ indicator: 'NEW', label: { en: 'New', ar: 'جديد' }, valuedPatient: null, depositAdvised: false });
    for (let i = 1; i <= 3; i++) await past('COMPLETED', i * 10);
    r = (await indicator(h.id).expect(200)).body;
    expect(r).toMatchObject({ indicator: 'RELIABLE', label: { en: 'Reliable' }, facts: { bookingsConsidered: 3, attended: 3, noShows: 0 } });
    await past('NO_SHOW', 40); await past('NO_SHOW', 50); await past('COMPLETED', 60);
    r = (await indicator(h.id).expect(200)).body;
    expect(r.indicator).toBe('NOTE');
    expect(r.label.en).toBe('2 no-shows in the last 6 bookings');
    expect(r.label.ar).toContain('2');
    // the shape: no clinical content, no service, no other provider, no free text
    expect(Object.keys(r).sort()).toEqual(['bookingRef', 'checkedAt', 'depositAdvised', 'facts', 'indicator', 'label', 'valuedPatient', 'window']);
    expect(JSON.stringify(r)).not.toMatch(/sub_amira|Amira|dermatology|typ_1|Consultation|providerKey|tn_1/);
    // another organisation cannot read this patient through this booking (and learns nothing)
    expect((await indicator(h.id, 'tn_2').expect(404)).body.code).toBe('BOOKING_NOT_FOUND');
    // a finished booking is not "booking or booked": refused
    const old = await past('COMPLETED', 5);
    expect((await indicator(old).expect(403)).body.code).toBe('NOT_AN_ACTIVE_BOOKING');
    // unsigned is 401
    await c.http().post('/api/v1/vertical/reliability/indicator').send({ bookingRef: h.id }).expect(401);
    const views = await c.prisma.auditLog.findMany({ where: { action: 'reliability.view' } });
    expect(views).toHaveLength(3);
    expect(views[0]).toMatchObject({ actor: 'CLINIC:tn_1', resource: 'PatientReliability', resourceId: 'sub_amira' });
    expect(views[0].metadata).toMatchObject({ bookingRef: h.id, purpose: 'BOOKING_PROTECTION' });
  });

  it('scope per provider: with sharing off a provider sees only what happened at its own organisation; a provider can only excuse its own facts', async () => {
    for (let i = 1; i <= 3; i++) await past('COMPLETED', i * 10);
    const elsewhere = await past('NO_SHOW', 45, { tenantId: 'tn_2' });
    const h = (await hold().expect(201)).body;
    expect((await indicator(h.id).expect(200)).body.facts.noShows).toBe(1); // default: shared across providers (counts only, never where)
    await c.http().put('/api/v1/admin/reliability/config').set(ops).send({ shareAcrossProviders: false, reason: 'scope test' }).expect(200);
    expect((await indicator(h.id).expect(200)).body).toMatchObject({ indicator: 'RELIABLE', facts: { noShows: 0 } });
    // tn_1 cannot excuse tn_2's no-show; tn_2 can
    expect((await signed('excuse', { bookingRef: elsewhere, excuseCode: 'PROVIDER_FAULT' }).expect(404)).body.code).toBe('BOOKING_NOT_FOUND');
    expect((await signed('excuse', { bookingRef: elsewhere, excuseCode: 'PROVIDER_FAULT' }, 'tn_2').expect(200)).body.excused).toBe(1);
    expect(await c.prisma.reliabilityFact.findFirst({ where: { sourceRef: elsewhere } })).toMatchObject({ status: 'EXCUSED', excuseCode: 'PROVIDER_FAULT', excusedBy: 'CLINIC:tn_2' });
    expect((await signed('excuse', { bookingRef: elsewhere, excuseCode: 'BECAUSE' }, 'tn_2').expect(400)).body.code).toBeDefined();
  });

  it('rolling window: entries older than the window are not counted and are purged; a shorter window applies at once; a dependant\'s visits never count', async () => {
    for (let i = 1; i <= 3; i++) await past('COMPLETED', i * 10);
    await past('NO_SHOW', 400); // 13 months ago: outside the default 12-month window
    await past('NO_SHOW', 20, { dependantId: 'dep_1' });
    const h = (await hold().expect(201)).body;
    expect((await indicator(h.id).expect(200)).body).toMatchObject({ indicator: 'RELIABLE', facts: { noShows: 0 } });
    await past('NO_SHOW', 100);
    expect((await indicator(h.id).expect(200)).body.facts.noShows).toBe(1);
    await c.http().put('/api/v1/admin/reliability/config').set(ops).send({ windowMonths: 3, reason: 'shorter window' }).expect(200);
    expect((await indicator(h.id).expect(200)).body.facts.noShows).toBe(0);
    // expiry: a fact past its expiry date is removed by the job (and at read)
    const f = await c.prisma.reliabilityFact.findFirstOrThrow({ where: { kind: 'NO_SHOW' } });
    await c.prisma.reliabilityFact.update({ where: { id: f.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await c.get(ReliabilityService).purgeExpired()).purged).toBe(1);
    expect(await c.prisma.reliabilityFact.findUnique({ where: { id: f.id } })).toBeNull();
    // the last X bookings: only the most recent outcomes count
    await c.http().put('/api/v1/admin/reliability/config').set(ops).send({ windowMonths: 12, windowBookings: 3, reason: 'last three only' }).expect(200);
    await past('NO_SHOW', 200);
    expect((await indicator(h.id).expect(200)).body.facts).toMatchObject({ bookingsConsidered: 3, noShows: 0 });
  });

  it('late cancellation uses the per-type window; a clinic cancellation never counts', async () => {
    for (let i = 1; i <= 3; i++) await past('COMPLETED', i * 10);
    await past('CANCELLED', 30, { cancelledBy: 'PATIENT', cancelHoursBefore: 2 });
    await past('CANCELLED', 31, { cancelledBy: 'PATIENT', cancelHoursBefore: 72 });
    await past('CANCELLED', 32, { cancelledBy: 'CLINIC', cancelHoursBefore: 1 });
    const h = (await hold().expect(201)).body;
    const r = (await indicator(h.id).expect(200)).body;
    expect(r.facts.lateCancellations).toBe(1);
    expect(r.label.en).toBe('1 late cancellation in the last 4 bookings');
  });

  it('dispute: the patient sees every entry, disputes one, it is excluded while under review; ops resolves with a reason (audited)', async () => {
    for (let i = 1; i <= 3; i++) await past('COMPLETED', i * 10);
    await past('NO_SHOW', 40);
    const mine = (await c.http().get('/api/v1/me/reliability').set(me).expect(200)).body;
    expect(mine.summary).toMatchObject({ indicator: 'NOTE', noShows: 1 });
    expect(mine.entries).toHaveLength(4);
    expect(mine.entries[0]).toMatchObject({ providerName: 'Dr Sara Hassan' }); // the patient's own provider, in the patient's own view only
    const ns = mine.entries.find((e: { kind: string }) => e.kind === 'NO_SHOW');
    expect(ns.disputable).toBe(true);
    expect(mine.entries.find((e: { kind: string }) => e.kind === 'ATTENDED').disputable).toBe(false);
    // someone else cannot dispute it; health details in the note are refused
    await c.http().post(`/api/v1/me/reliability/entries/${ns.id}/dispute`).set(await c.as('sub_hassan')).send({ reasonCode: 'DID_ATTEND' }).expect(404);
    expect((await c.http().post(`/api/v1/me/reliability/entries/${ns.id}/dispute`).set(me).send({ reasonCode: 'DID_ATTEND', note: 'call me 01012345678' }).expect(400)).body.code).toBe('NOTE_LOOKS_SENSITIVE');
    const d = (await c.http().post(`/api/v1/me/reliability/entries/${ns.id}/dispute`).set(me).send({ reasonCode: 'DID_ATTEND', note: 'I was there on time' }).expect(201)).body;
    expect(d).toMatchObject({ status: 'OPEN', factStatus: 'DISPUTED' });
    await c.http().post(`/api/v1/me/reliability/entries/${ns.id}/dispute`).set(me).send({ reasonCode: 'OTHER' }).expect(409);
    const h = (await hold().expect(201)).body;
    expect((await indicator(h.id).expect(200)).body).toMatchObject({ indicator: 'RELIABLE', facts: { noShows: 0 } }); // excluded while under review
    // ops queue: reason required; patient cannot use it
    await c.http().get('/api/v1/admin/reliability/disputes').set(me).expect(403);
    const q = (await c.http().get('/api/v1/admin/reliability/disputes').set(ops).expect(200)).body;
    expect(q).toHaveLength(1);
    expect((await c.http().post(`/api/v1/admin/reliability/disputes/${d.id}/resolve`).set(ops).send({ decision: 'REJECT', reason: '' }).expect(400)).body.code).toBe('REASON_REQUIRED');
    await c.http().post(`/api/v1/admin/reliability/disputes/${d.id}/resolve`).set(ops).send({ decision: 'REJECT', reason: 'Clinic check-in log shows no arrival' }).expect(200);
    expect((await indicator(h.id).expect(200)).body.facts.noShows).toBe(1); // restored
    await c.http().post(`/api/v1/admin/reliability/disputes/${d.id}/resolve`).set(ops).send({ decision: 'UPHOLD', reason: 'again' }).expect(409);
    // a second no-show disputed and upheld is removed for good
    await past('NO_SHOW', 41);
    const again = (await c.http().get('/api/v1/me/reliability').set(me).expect(200)).body.entries.find((e: { kind: string; status: string; disputable: boolean }) => e.kind === 'NO_SHOW' && e.disputable);
    const d2 = (await c.http().post(`/api/v1/me/reliability/entries/${again.id}/dispute`).set(me).send({ reasonCode: 'PROVIDER_CANCELLED' }).expect(201)).body;
    await c.http().post(`/api/v1/admin/reliability/disputes/${d2.id}/resolve`).set(ops).send({ decision: 'UPHOLD', reason: 'Provider confirmed it cancelled' }).expect(200);
    expect(await c.prisma.reliabilityFact.findUniqueOrThrow({ where: { id: again.id } })).toMatchObject({ status: 'REMOVED' });
    const view = (await c.http().get('/api/v1/me/reliability').set(me).expect(200)).body.entries.find((e: { id: string }) => e.id === again.id);
    expect(view.dispute).toMatchObject({ status: 'UPHELD', resolutionReason: 'Provider confirmed it cancelled' });
    const actions = (await c.prisma.auditLog.findMany({ where: { action: { startsWith: 'reliability.dispute' } } })).map((a) => a.action).sort();
    expect(actions).toEqual(['reliability.dispute_open', 'reliability.dispute_open', 'reliability.dispute_resolve', 'reliability.dispute_resolve']);
  });

  it('protection, never exclusion: above the threshold a ROUTINE booking gets a deposit through the existing flow; it is never refused; URGENT and EMERGENCY are exempt', async () => {
    await gate('kiorly.reliability_deposit_rule', ['GREL1', 'GREL2']);
    await c.http().put('/api/v1/admin/reliability/config').set(ops).send({ depositAmountMinor: 5000, depositNoShowThreshold: 2, reason: 'fixture amount' }).expect(200);
    for (let i = 1; i <= 5; i++) await past('NO_SHOW', i * 10);
    const routine = (await hold().expect(201)).body; // still bookable
    expect(await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: routine.id } })).toMatchObject({ depositStatus: 'REQUIRED', depositAmountMinor: 5000, urgency: null });
    for (const urgency of ['URGENT', 'EMERGENCY']) {
      c.kiorly.slots = [futureSlot(2)];
      const b = (await hold(me, { urgency }, 2).expect(201)).body;
      expect(await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({ depositStatus: 'NONE', depositAmountMinor: 0, urgency });
    }
    // an urgent no-show never counts against the patient
    await c.prisma.reliabilityFact.deleteMany({}); await c.prisma.bookingIntent.deleteMany({ where: { id: { startsWith: 'kx_bk_hist_' } } });
    for (let i = 1; i <= 3; i++) await past('NO_SHOW', i * 10, { urgency: 'URGENT' });
    c.kiorly.slots = [futureSlot(96)];
    const after = (await hold(me, {}, 96).expect(201)).body;
    expect(await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: after.id } })).toMatchObject({ depositStatus: 'NONE' });
    // with no amount set the rule only records (simulated), and never blocks
    await c.http().put('/api/v1/admin/reliability/config').set(ops).send({ depositAmountMinor: 0, reason: 'record only' }).expect(200);
    for (let i = 1; i <= 3; i++) await past('NO_SHOW', i * 11);
    c.kiorly.slots = [futureSlot(120)];
    const sim = (await hold(me, {}, 120).expect(201)).body;
    expect(await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: sim.id } })).toMatchObject({ depositStatus: 'NONE' });
    expect((await c.prisma.bookingEvent.findFirstOrThrow({ where: { bookingId: sim.id, kind: 'RELIABILITY' } })).detail).toMatchObject({ depositAdvised: true, asked: false, simulated: true });
  });

  it('the deposit rule is off without its own gate: a patient with many no-shows books exactly as before', async () => {
    for (let i = 1; i <= 6; i++) await past('NO_SHOW', i * 10);
    await c.http().put('/api/v1/admin/reliability/config').set(ops).send({ depositAmountMinor: 5000, reason: 'fixture amount' }).expect(200);
    const b = (await hold().expect(201)).body;
    expect(await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({ depositStatus: 'NONE', depositAmountMinor: 0 });
    expect((await indicator(b.id).expect(200)).body.depositAdvised).toBe(false);
  });

  it('valued-patient badge: earned automatically or granted by a provider after an attended visit; shown only with consent; the patient can hide it', async () => {
    for (let i = 1; i <= 5; i++) await past('COMPLETED', i * 10);
    const h = (await hold().expect(201)).body;
    expect((await indicator(h.id).expect(200)).body.valuedPatient).toBeNull(); // no consent yet
    const mine = (await c.http().get('/api/v1/me/reliability').set(me).expect(200)).body;
    expect(mine.badge).toMatchObject({ available: true, earned: true, consent: false, visible: false });
    await c.http().put('/api/v1/me/reliability/badge').set(me).send({ visible: true }).expect(200);
    expect((await indicator(h.id).expect(200)).body.valuedPatient).toEqual({ label: { en: 'Valued patient', ar: 'مريض مميز' } });
    await c.http().put('/api/v1/me/reliability/badge').set(me).send({ visible: false }).expect(200);
    expect((await indicator(h.id).expect(200)).body.valuedPatient).toBeNull();
    // a provider grant needs an attended visit THERE
    await c.prisma.bookingIntent.updateMany({ where: { id: { startsWith: 'kx_bk_hist_' } }, data: { tenantId: 'tn_9' } }); await c.prisma.reliabilityFact.deleteMany({});
    expect((await signed('badge', { bookingRef: h.id }).expect(409)).body.code).toBe('NO_ATTENDED_VISIT');
    const mine2 = await past('COMPLETED', 3);
    expect((await signed('badge', { bookingRef: mine2 }).expect(200)).body.granted).toBe(true);
    await c.http().put('/api/v1/me/reliability/badge').set(me).send({ visible: true }).expect(200);
    expect((await indicator(h.id).expect(200)).body.valuedPatient).not.toBeNull();
  });

  it('conduct report: private to Trust & Safety; ops suspends with a reason; routine booking paused, urgent still allowed; patient appeals; never on any profile', async () => {
    const h = (await hold().expect(201)).body;
    expect((await signed('conduct-reports', { bookingRef: h.id, category: 'VERBAL_ABUSE', note: 'shouted at reception staff' }).expect(200)).body.status).toBe('OPEN');
    expect((await signed('conduct-reports', { bookingRef: h.id, category: 'OTHER', note: 'his number is 01012345678' }).expect(400)).body.code).toBe('NOTE_LOOKS_SENSITIVE');
    const [rep] = (await c.http().get('/api/v1/admin/reliability/conduct').set(ops).expect(200)).body;
    expect(rep).toMatchObject({ category: 'VERBAL_ABUSE', providerKey: 'CLINIC:-:tn_1', sub: 'sub_amira' });
    await c.http().post(`/api/v1/admin/reliability/conduct/${rep.id}/decide`).set(ops).send({ action: 'SUSPEND' }).expect(400);
    const dec = (await c.http().post(`/api/v1/admin/reliability/conduct/${rep.id}/decide`).set(ops).send({ action: 'SUSPEND', reason: 'Repeated verbal abuse, second report', days: 30 }).expect(200)).body;
    expect(dec).toMatchObject({ outcome: 'SUSPENDED', sanctionId: expect.any(String) });
    // the indicator never mentions it
    const ind = (await indicator(h.id).expect(200)).body;
    expect(JSON.stringify(ind)).not.toMatch(/SUSPEN|abuse|conduct/i);
    // routine paused with an appeal path; urgent goes through
    expect((await hold(me, {}, 96).expect(403)).body.code).toBe('ACCOUNT_SUSPENDED');
    c.kiorly.slots = [futureSlot(2)];
    await hold(me, { urgency: 'URGENT' }, 2).expect(201);
    const mine = (await c.http().get('/api/v1/me/reliability').set(me).expect(200)).body;
    expect(mine.sanctions[0]).toMatchObject({ kind: 'SUSPENSION', status: 'ACTIVE', appealable: true, reason: 'Repeated verbal abuse, second report' });
    await c.http().post(`/api/v1/me/account-sanctions/${dec.sanctionId}/appeal`).set(me).send({ note: 'This was a misunderstanding, I apologised' }).expect(200);
    await c.http().post(`/api/v1/me/account-sanctions/${dec.sanctionId}/appeal`).set(me).send({ note: 'second appeal attempt here' }).expect(409);
    const appeals = (await c.http().get('/api/v1/admin/reliability/sanctions').set(ops).expect(200)).body;
    expect(appeals).toHaveLength(1);
    await c.http().post(`/api/v1/admin/reliability/sanctions/${dec.sanctionId}/appeal-decision`).set(ops).send({ decision: 'LIFT', reason: 'Apology accepted by the clinic' }).expect(200);
    c.kiorly.slots = [futureSlot(96)];
    await hold(me, {}, 96).expect(201);
    const trail = (await c.http().get('/api/v1/admin/reliability/audit').set(ops).expect(200)).body.map((a: { action: string }) => a.action);
    expect(trail).toEqual(expect.arrayContaining(['reliability.conduct_report', 'reliability.conduct_decision', 'reliability.sanction_appeal', 'reliability.appeal_decision']));
  });

  it('no public exposure: public provider, review and search responses carry nothing of it; patient and ops routes need the right identity', async () => {
    for (let i = 1; i <= 2; i++) await past('NO_SHOW', i * 10);
    await c.http().put('/api/v1/me/reliability/badge').set(me).send({ visible: true }).expect(200);
    const pages = [`/api/v1/providers/${pid}`, `/api/v1/providers/${pid}/reviews`, '/api/v1/search?specialty=dermatology', '/api/v1/me/profile'];
    for (const p of pages) {
      const r = await c.http().get(p).set(p.startsWith('/api/v1/me') ? me : {});
      expect([p, r.status < 500]).toEqual([p, true]);
      expect([p, JSON.stringify(r.body)]).not.toEqual([p, expect.stringMatching(/reliab|noShows|no-show|valued|NO_SHOW|kx_rf_|sanction/i)]);
    }
    await c.http().get('/api/v1/me/reliability').expect(401);
    await c.http().get('/api/v1/admin/reliability/config').set(me).expect(403);
    await c.http().get('/api/v1/admin/reliability/patients/sub_amira?reason=support%20case').set(me).expect(403);
    // another patient sees only their own (empty) record
    const other = (await c.http().get('/api/v1/me/reliability').set(await c.as('sub_hassan')).expect(200)).body;
    expect(other.entries).toEqual([]);
    // ops look-up needs a reason and is audited
    await c.http().get('/api/v1/admin/reliability/patients/sub_amira').set(ops).expect(400);
    await c.http().get('/api/v1/admin/reliability/patients/sub_amira?reason=dispute%20follow-up').set(ops).expect(200);
    expect(await c.prisma.auditLog.count({ where: { action: 'reliability.ops_view', resourceId: 'sub_amira' } })).toBe(1);
  });

  it('ops configuration: bounds and both languages enforced, every change audited with its reason; the new wording is what providers see', async () => {
    expect((await c.http().put('/api/v1/admin/reliability/config').set(ops).send({ windowMonths: 99, reason: 'too long' }).expect(400)).body.code).toBe('INVALID_CONFIG');
    expect((await c.http().put('/api/v1/admin/reliability/config').set(ops).send({ wording: { RELIABLE: { en: 'Punctual', ar: '' } }, reason: 'missing arabic' }).expect(400)).body.code).toBe('INVALID_CONFIG');
    expect((await c.http().put('/api/v1/admin/reliability/config').set(ops).send({ windowMonths: 6 }).expect(400)).body.code).toBeDefined();
    const cfg = (await c.http().put('/api/v1/admin/reliability/config').set(ops).send({ wording: { RELIABLE: { en: 'Punctual', ar: 'منضبط' } }, newPatientMinBookings: 1, reason: 'wording from counsel draft' }).expect(200)).body;
    expect(cfg).toMatchObject({ version: 1, wording: { RELIABLE: { en: 'Punctual', ar: 'منضبط' }, NEW: { en: 'New' } } });
    await past('COMPLETED', 10);
    const h = (await hold().expect(201)).body;
    expect((await indicator(h.id).expect(200)).body.label).toEqual({ en: 'Punctual', ar: 'منضبط' });
    const a = await c.prisma.auditLog.findFirstOrThrow({ where: { action: 'reliability.config_update' }, orderBy: { createdAt: 'desc' } });
    expect(a).toMatchObject({ actor: 'ops_1', metadata: { reason: 'wording from counsel draft' } });
  });

  it('product outcome event: a signed Dental source records an outcome only for a Kiorly booking at its own organisation', async () => {
    const mock = c.get(MockVerticalAdapter); mock.reset(); c.get(VerticalsService).clearCache();
    const KEY = { id: 'pr_dental_mock', key: 'kp_dental_mock', secret: 'whs_dental_mock_0123456789' };
    await c.prisma.partnerRegistration.create({ data: { id: KEY.id, kind: 'DENTAL', name: KEY.id, baseUrl: 'http://127.0.0.1:1', clientKey: KEY.key, clientSecretEnc: encryptField('cs_unused_0123456789'), webhookSecretEnc: encryptField(KEY.secret) } });
    await gate('dental.marketplace', ['TEST-FIXTURE-GATE']);
    const DENTAL = providerIdOf({ product: 'DENTAL', registrationId: KEY.id, orgRef: 'mock-dental-1' });
    const s = (await c.http().get(`/api/v1/me/care/providers/${DENTAL}/slots?serviceRef=dental-checkup`).set(me).expect(200)).body.days[0].slots[0];
    const hh = (await c.http().post('/api/v1/me/care/holds').set(me).set('idempotency-key', 'rel-dental-0001').send({ providerId: DENTAL, serviceRef: 'dental-checkup', ...s }).expect(201)).body;
    const send = (data: Record<string, unknown>, eventId = `ev_${Math.random().toString(36).slice(2)}`) => {
      const body = JSON.stringify({ eventId, type: 'VerticalVisitOutcome', aggregateType: 'Booking', aggregateId: 'x', occurredAt: new Date().toISOString(), data });
      const sig = signWebhook({ secret: KEY.secret, body, eventType: 'VerticalVisitOutcome', clientKey: KEY.key });
      return c.http().post('/api/v1/webhooks/dental').set({ ...sig.headers, 'content-type': 'application/json' }).send(body);
    };
    const vb = await c.prisma.verticalBooking.findUniqueOrThrow({ where: { id: hh.id } });
    expect((await send({ product: 'DENTAL', orgRef: 'mock-dental-1', holdId: vb.holdId, outcome: 'NO_SHOW', occurredAt: new Date().toISOString() }).expect(200)).body.status).toBe('APPLIED');
    expect(await c.prisma.reliabilityFact.findFirstOrThrow({ where: { sourceRef: vb.id } })).toMatchObject({ kind: 'NO_SHOW', providerType: 'DENTAL', providerKey: `DENTAL:${KEY.id}:mock-dental-1`, sub: 'sub_amira' });
    // another organisation's booking reference, or no booking at all: nothing recorded
    expect((await send({ product: 'DENTAL', orgRef: 'mock-dental-2', holdId: vb.holdId, outcome: 'NO_SHOW' }).expect(200)).body.status).toBe('IGNORED');
    expect((await send({ product: 'DENTAL', orgRef: 'mock-dental-1', holdId: 'nope', outcome: 'NO_SHOW' }).expect(200)).body.status).toBe('IGNORED');
    expect(await c.prisma.reliabilityFact.count()).toBe(1);
  });
});
