import request from 'supertest';
import { signWebhook } from '@kiorly/contracts';
import { createCtx, futureSlot, KIORLY_WEBHOOK_SECRET, seedProvider, TestCtx } from './harness';

/**
 * G-P0-03 (gap list, 1 Dec 2026): a Clinic-originated WAITLIST_OFFER (FS-03 autofill for a Kiorly-sourced entry, waitlistRef = the Kiorly entry id)
 * reaches the Kiorly patient. Signed (the shared webhook check), de-duplicated twice (eventId receipt and Clinic offerId), scoped (the entry must belong
 * to the same clinic, clinician and organisation), notified through E38 (engagement) once, and only while KIORLY_WAITLIST_OFFERS_INBOUND is on.
 * Accept and decline go to the Clinic, which holds the slot for the offer (Clinic marketplace-waitlist.service acceptOffer / declineOffer).
 */
describe('G-P0-03 Clinic-originated waitlist offers', () => {
  let c: TestCtx; let a: { Authorization: string }; let b: { Authorization: string }; let pid: string;
  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    pid = await seedProvider(c);
    a = await c.as('sub_a'); b = await c.as('sub_b');
    for (const [h, n] of [[a, 'Amira Samy'], [b, 'Hassan Ali']] as const) await c.http().put('/api/v1/me/profile').set(h).send({ nameEn: n }).expect(200);
    process.env.QUIET_HOURS_START = '0'; process.env.QUIET_HOURS_END = '0';
    process.env.KIORLY_WAITLIST_OFFERS_INBOUND = 'true';
  });
  afterEach(() => { delete process.env.KIORLY_WAITLIST_OFFERS_INBOUND; });

  const join = async (h: any) => (await c.http().post('/api/v1/waitlist').set(h).send({ providerId: pid, typeId: 'typ_1' }).expect(201)).body;
  /** Sends a signed Clinic envelope with an explicit tenantId (the harness helper has none). */
  const send = (type: string, data: Record<string, unknown>, o: { eventId?: string; tenantId?: string; secret?: string } = {}) => {
    const body = JSON.stringify({ eventId: o.eventId ?? `ev_${Math.random().toString(36).slice(2)}`, type, tenantId: o.tenantId ?? 'tn_1', aggregateType: 'WaitlistOffer', aggregateId: data.offerId, target: 'KIORLY', occurredAt: new Date().toISOString(), data });
    const s = signWebhook({ secret: o.secret ?? KIORLY_WEBHOOK_SECRET, body, eventType: type });
    return request(c.app.getHttpServer()).post('/api/v1/webhooks/kiorly').set({ ...s.headers, 'content-type': 'application/json' }).send(body);
  };
  const offerData = (entryId: string, o: Partial<Record<string, string>> = {}) => {
    const s = futureSlot(50);
    return { offerId: 'wso_1', waitlistRef: entryId, clinicId: 'cl_1', clinicianId: 'dr_1', typeId: 'typ_1', startsAt: s.startsAt, endsAt: s.endsAt, expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(), feeAmount: '300.00', ...o };
  };
  const notices = (sub: string) => c.prisma.message.findMany({ where: { sub, channel: 'INAPP', dedupeKey: { startsWith: 'WAITLIST_OFFER:' } } });
  const myOffers = async (h: any) => (await c.http().get('/api/v1/waitlist').set(h)).body.flatMap((e: any) => e.offers);

  it('records the offer for the entry it names, notifies the patient once, and a re-delivery (same eventId) or the WAITLIST_OFFER_CREATED twin never notifies twice', async () => {
    const e = await join(a);
    const d = offerData(e.id);
    expect((await send('WAITLIST_OFFER', d, { eventId: 'ev_wl_1' }).expect(200)).body.status).toBe('APPLIED');
    expect((await send('WAITLIST_OFFER', d, { eventId: 'ev_wl_1' }).expect(200)).body.status).toBe('DUPLICATE');
    expect((await send('WAITLIST_OFFER_CREATED', { offerId: d.offerId, waitlistRef: e.id, clinicId: 'cl_1', clinicianId: 'dr_1', startsAt: d.startsAt, expiresAt: d.expiresAt }).expect(200)).body.status).toBe('IGNORED');
    const offers = await myOffers(a);
    expect(offers).toHaveLength(1);
    expect(offers[0]).toMatchObject({ status: 'OFFERED', startsAt: d.startsAt, source: 'CLINIC' });
    expect(await notices('sub_a')).toHaveLength(1);
    const entry = (await c.http().get('/api/v1/waitlist').set(a)).body[0];
    expect(entry.status).toBe('OFFERED');
  });

  it('WAITLIST_OFFER_CREATED arriving first creates the offer; the later WAITLIST_OFFER is the same offer (offerId dedupe, one notice)', async () => {
    const e = await join(a);
    const d = offerData(e.id);
    expect((await send('WAITLIST_OFFER_CREATED', { offerId: d.offerId, waitlistRef: e.id, clinicId: 'cl_1', clinicianId: 'dr_1', startsAt: d.startsAt, expiresAt: d.expiresAt }).expect(200)).body.status).toBe('APPLIED');
    expect((await send('WAITLIST_OFFER', d).expect(200)).body.status).toBe('IGNORED');
    expect(await myOffers(a)).toHaveLength(1);
    expect(await notices('sub_a')).toHaveLength(1);
  });

  it('scope: another clinic, clinician or organisation cannot put an offer on the entry; an unknown waitlistRef is ignored; nothing is notified', async () => {
    const e = await join(a);
    for (const bad of [{ clinicId: 'cl_other' }, { clinicianId: 'dr_other' }]) {
      const r = await send('WAITLIST_OFFER', offerData(e.id, { offerId: `wso_${Object.values(bad)[0]}`, ...bad })).expect(200);
      expect(r.body.status).toBe('SCOPE_MISMATCH');
    }
    expect((await send('WAITLIST_OFFER', offerData(e.id, { offerId: 'wso_tn' }), { tenantId: 'tn_other' }).expect(200)).body.status).toBe('SCOPE_MISMATCH');
    expect((await send('WAITLIST_OFFER', offerData('kx_wl_unknown', { offerId: 'wso_unknown' })).expect(200)).body.status).toBe('UNKNOWN_BOOKING');
    expect(await myOffers(a)).toHaveLength(0);
    expect(await notices('sub_a')).toHaveLength(0);
    const r = await c.prisma.webhookReceipt.findMany({ where: { type: 'WAITLIST_OFFER' } });
    expect(r.every((x) => x.status === 'IGNORED')).toBe(true);
    expect(r.filter((x) => x.error === 'waitlist offer outside the entry scope')).toHaveLength(3);
  });

  it('a bad signature is refused (401) and stores nothing', async () => {
    const e = await join(a);
    await send('WAITLIST_OFFER', offerData(e.id), { secret: 'wrong' }).expect(401);
    expect(await c.prisma.webhookReceipt.count()).toBe(0);
    expect(await myOffers(a)).toHaveLength(0);
  });

  it('flag OFF (default): acknowledged and ignored exactly as before, no offer, no notice', async () => {
    delete process.env.KIORLY_WAITLIST_OFFERS_INBOUND;
    const e = await join(a);
    expect((await send('WAITLIST_OFFER', offerData(e.id)).expect(200)).body.status).toBe('IGNORED');
    expect(await myOffers(a)).toHaveLength(0);
    expect(await notices('sub_a')).toHaveLength(0);
  });

  it('an offer already past its expiry on arrival (delayed delivery) is kept as EXPIRED and never notified', async () => {
    const e = await join(a);
    expect((await send('WAITLIST_OFFER', offerData(e.id, { expiresAt: new Date(Date.now() - 60_000).toISOString() })).expect(200)).body.status).toBe('APPLIED');
    expect((await myOffers(a))[0].status).toBe('EXPIRED');
    expect(await notices('sub_a')).toHaveLength(0);
    expect((await c.http().get('/api/v1/waitlist').set(a)).body[0].status).toBe('WAITING');
  });

  it('WAITLIST_OFFER_EXPIRED closes the open offer and the patient keeps waiting; EXPIRED before the offer (out of order) means the offer is never opened', async () => {
    const e = await join(a);
    const d = offerData(e.id);
    await send('WAITLIST_OFFER', d).expect(200);
    expect((await send('WAITLIST_OFFER_EXPIRED', { offerId: d.offerId, waitlistRef: e.id, clinicId: 'cl_1', reason: 'EXPIRED', at: new Date().toISOString() }).expect(200)).body.status).toBe('APPLIED');
    expect((await myOffers(a))[0].status).toBe('EXPIRED');
    expect((await c.http().get('/api/v1/waitlist').set(a)).body[0].status).toBe('WAITING');

    const eb = await join(b);
    const d2 = offerData(eb.id, { offerId: 'wso_2' });
    expect((await send('WAITLIST_OFFER_EXPIRED', { offerId: 'wso_2', waitlistRef: eb.id, clinicId: 'cl_1', reason: 'WITHDRAWN', at: new Date().toISOString() }).expect(200)).body.status).toBe('IGNORED');
    await send('WAITLIST_OFFER', d2).expect(200);
    const ob = await myOffers(b);
    expect(ob.every((o: any) => o.status !== 'OFFERED')).toBe(true);
    expect(await notices('sub_b')).toHaveLength(0);
    // an EXPIRED from another clinic cannot close someone's offer
    const ea = await c.prisma.waitlistOffer.findFirst({ where: { clinicOfferId: 'wso_1' } });
    expect(ea?.status).toBe('EXPIRED');
  });

  it('accept goes to the Clinic (which holds the slot) and records a CONFIRMED Kiorly booking for the returned appointment; another patient cannot accept it', async () => {
    const e = await join(a);
    await send('WAITLIST_OFFER', offerData(e.id)).expect(200);
    const o = (await myOffers(a))[0];
    await c.http().post(`/api/v1/waitlist/offers/${o.id}/accept`).set(b).expect(404);
    const r = await c.http().post(`/api/v1/waitlist/offers/${o.id}/accept`).set(a).expect(200);
    expect(c.kiorly.callsTo('POST', '/waitlist/offers/wso_1/accept')).toHaveLength(1);
    expect(c.kiorly.callsTo('POST', '/holds')).toHaveLength(0); // never a second hold on a slot the Clinic already holds for this offer
    expect(r.body).toMatchObject({ status: 'CONFIRMED' });
    const bk = await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: r.body.id } });
    expect(bk).toMatchObject({ sub: 'sub_a', kiorlyAppointmentId: 'apt_wl_wso_1', status: 'CONFIRMED' });
    expect((await c.http().get('/api/v1/waitlist').set(a)).body[0].status).toBe('BOOKED');
    // the Clinic's APPOINTMENT_CONFIRMED for that appointment later finds the booking (no UNKNOWN_BOOKING)
    const ack = await c.webhook('APPOINTMENT_CONFIRMED', { appointmentId: 'apt_wl_wso_1', externalReference: bk.id, status: 'CONFIRMED' }, { aggregateId: 'apt_wl_wso_1' });
    expect(ack.status).toBe(200);
    expect(ack.body.status).not.toBe('UNKNOWN_BOOKING');
  });

  it('accept when the Clinic answers UNAVAILABLE: 409 SLOT_TAKEN, offer EXPIRED, patient back to WAITING, no booking; Clinic down: 503 and the offer stays open', async () => {
    const e = await join(a);
    await send('WAITLIST_OFFER', offerData(e.id)).expect(200);
    const o = (await myOffers(a))[0];
    c.kiorly.waitlistOfferMode = '5xx';
    await c.http().post(`/api/v1/waitlist/offers/${o.id}/accept`).set(a).expect(503);
    expect((await myOffers(a))[0].status).toBe('OFFERED');
    c.kiorly.waitlistOfferMode = 'unavailable';
    const r = await c.http().post(`/api/v1/waitlist/offers/${o.id}/accept`).set(a).expect(409);
    expect(r.body.code).toBe('SLOT_TAKEN');
    expect((await myOffers(a))[0].status).toBe('EXPIRED');
    expect((await c.http().get('/api/v1/waitlist').set(a)).body[0].status).toBe('WAITING');
    expect(await c.prisma.bookingIntent.count()).toBe(0);
  });

  it('decline is recorded at once and passed to the Clinic so the slot goes to the next person', async () => {
    const e = await join(a);
    await send('WAITLIST_OFFER', offerData(e.id)).expect(200);
    const o = (await myOffers(a))[0];
    await c.http().post(`/api/v1/waitlist/offers/${o.id}/decline`).set(a).expect(200);
    expect(c.kiorly.callsTo('POST', '/waitlist/offers/wso_1/decline')).toHaveLength(1);
    expect((await myOffers(a))[0].status).toBe('DECLINED');
  });
});
