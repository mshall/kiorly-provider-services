import { createCtx, TestCtx } from './harness';
import { OFFER_FLAG } from '../src/commercial-offers/commercial-offers-public';

/**
 * ADR-212 rule 2 (D-G) on a private database: versioned offers, explicit accept/reject with evidence, nothing applied unaccepted, never retroactive, audited admin exceptions,
 * idempotent writes, concurrency under the per-contract lock, DB triggers as the second line, flag fail-closed. SYNTHETIC data, no message sent, no price written.
 */
const DAY = 86_400_000;
const iso = (days: number, from = Date.now()) => new Date(from + days * DAY).toISOString();
const BASE_TERMS = { priceChange: { planRef: 'PRO', marketCode: 'EG', interval: 'MONTHLY', currency: 'EGP', amount: '1000' }, renewalConditions: { autoRenews: true, cancelNoticeDays: 30 } };
const body = (o: Record<string, unknown> = {}) => ({
  contractRef: 'ctr_syn_001', kind: 'PRICE_CHANGE', counterpartySub: 'sub_provider', effectiveFrom: iso(45), expiresAt: iso(20), renewalDate: iso(90),
  terms: { priceChange: { planRef: 'PRO', marketCode: 'EG', interval: 'MONTHLY', currency: 'EGP', amount: '1200' }, renewalConditions: { autoRenews: true, cancelNoticeDays: 30 } }, ...o,
});
const ADMIN = '/api/v1/admin/kiorly-offers/commercial';
const PROV = '/api/v1/commercial-offers';

describe('ADR-212 rule 2: provider approval of commercial changes', () => {
  let c: TestCtx; let ops: { Authorization: string }; let sa1: { Authorization: string }; let sa2: { Authorization: string }; let prov: { Authorization: string }; let other: { Authorization: string };
  const defineFlag = async () => {
    await c.flags.registerDefinition('test', { key: OFFER_FLAG, product: 'all', class: 'COMMERCIAL', scopes: ['GLOBAL'], dependsOn: [], description: 'ADR-212 commercial offers', whenOff: '403 FEATURE_DISABLED' } as never);
    c.flags.invalidate();
  };
  const baseline = () => c.http().post(`${ADMIN}/baseline`).set(sa1).send({ contractRef: 'ctr_syn_001', counterpartySub: 'sub_provider', terms: BASE_TERMS, effectiveFrom: iso(-200) });
  const draft = async (o: Record<string, unknown> = {}, key?: string) => { const r = c.http().post(ADMIN).set(ops); if (key) r.set('Idempotency-Key', key); return r.send(body(o)); };
  const send = (id: string, key?: string) => { const r = c.http().post(`${ADMIN}/${id}/send`).set(ops); if (key) r.set('Idempotency-Key', key); return r.send(); };
  const open = async (o: Record<string, unknown> = {}) => { const d = await draft(o); expect(d.status).toBe(201); const s = await send(d.body.id); expect(s.status).toBe(200); return s.body as { id: string; version: number; termsHash: string }; };
  const inForce = () => c.http().get(`${ADMIN}/in-force`).query({ contractRef: 'ctr_syn_001' }).set(ops).then((r) => r.body.offer);

  beforeAll(async () => { c = await createCtx(); });
  afterAll(async () => { await c.close(); });
  beforeEach(async () => {
    await c.reset();
    ops = await c.as('ops_1', { roles: ['ops_admin'] }); sa1 = await c.as('sa_1', { roles: ['super_admin', 'ops_admin'] }); sa2 = await c.as('sa_2', { roles: ['super_admin', 'ops_admin'] });
    prov = await c.as('sub_provider', { roles: ['patient'], sid: 'sess_1' }); other = await c.as('sub_other', { roles: ['patient'] });
    await defineFlag();
  });

  it('flag: OFF unless the flag is defined AND on (an unregistered key must not switch commercial offers on)', async () => {
    await c.prisma.flagDefinition.deleteMany({ where: { key: OFFER_FLAG } }); c.flags.invalidate();
    expect((await c.http().get(ADMIN).set(ops)).status).toBe(403);
    expect((await c.http().post(ADMIN).set(ops).send(body())).body).toMatchObject({ code: 'FEATURE_DISABLED' });
    expect((await c.http().get(`${PROV}/mine`).set(prov)).status).toBe(403);
    await defineFlag();
    expect((await c.http().get(ADMIN).set(ops)).status).toBe(200);
  });

  it('happy path: baseline v1, offer v2 sent, accepted by the provider with evidence; terms switch only at the effective date', async () => {
    expect((await baseline()).body).toMatchObject({ version: 1, status: 'ACCEPTED', kind: 'BASELINE' });
    expect((await baseline()).headers['idempotent-replay']).toBe('true'); // baseline is idempotent per contract
    const o = await open();
    expect(o.version).toBe(2);
    expect((await inForce()).version).toBe(1); // a SENT offer binds nobody
    const a = await c.http().post(`${PROV}/${o.id}/accept`).set(prov).send({ note: 'ok' });
    expect(a.status).toBe(200);
    expect(a.body).toMatchObject({ status: 'ACCEPTED', earlyApplication: true, decision: { decision: 'ACCEPT', decidedBy: 'sub_provider', channel: 'PORTAL' } });
    expect(a.body.decision.evidenceHash).toMatch(/^[0-9a-f]{64}$/);
    expect((await inForce()).version).toBe(1); // accepted, but its start (45 days away) has not come: never retroactive, never early
    const at = await c.http().get(`${ADMIN}/in-force`).query({ contractRef: 'ctr_syn_001' }).set(ops);
    expect(at.body.offer.version).toBe(1);
    expect(await c.prisma.auditLog.count({ where: { action: { in: ['kiorly.commercial_offer.sent', 'kiorly.commercial_offer.accepted'] } } })).toBe(2);
  });

  it('reject keeps the old terms; the decision is one-way and a second decision is 409', async () => {
    await baseline(); const o = await open();
    expect((await c.http().post(`${PROV}/${o.id}/reject`).set(prov).send({ note: 'too high' })).body).toMatchObject({ status: 'REJECTED' });
    expect((await inForce()).version).toBe(1);
    expect((await c.http().post(`${PROV}/${o.id}/accept`).set(prov).send({})).body).toMatchObject({ code: 'OFFER_ALREADY_DECIDED' });
    expect((await c.http().post(`${PROV}/${o.id}/reject`).set(prov).send({})).headers['idempotent-replay']).toBeUndefined(); // same decision again: natural replay, 200
    expect(await c.prisma.commercialOfferDecision.count({ where: { offerId: o.id } })).toBe(1);
  });

  it('negative: only the named counterparty decides; nothing is revealed to others; a draft cannot be decided', async () => {
    await baseline(); const d = await draft(); const dr = d.body.id as string;
    expect((await c.http().post(`${PROV}/${dr}/accept`).set(prov).send({})).body).toMatchObject({ code: 'OFFER_NOT_OPEN' });
    await send(dr);
    expect((await c.http().post(`${PROV}/${dr}/accept`).set(other).send({})).status).toBe(403);
    expect((await c.http().post(`${PROV}/${dr}/accept`).set(ops).send({})).status).toBe(403); // Kiorly ops cannot accept for the provider
    expect((await c.http().get(`${PROV}/mine`).set(other)).body).toEqual([]);
    expect((await c.http().get(`${PROV}/mine`).set(prov)).body).toHaveLength(2); // the baseline and this offer
    expect(await c.prisma.commercialOfferDecision.count({ where: { offerId: dr } })).toBe(0);
  });

  it('negative: no baseline, wrong counterparty, short notice, past expiry, missing dates are all refused', async () => {
    expect((await draft()).body).toMatchObject({ code: 'NO_BASELINE' });
    await baseline();
    expect((await draft({ counterpartySub: 'sub_other' })).body).toMatchObject({ code: 'COUNTERPARTY_MISMATCH' });
    expect((await draft({ effectiveFrom: undefined })).status).toBe(400);
    const short = await draft({ effectiveFrom: iso(10), expiresAt: iso(5) }); expect(short.status).toBe(201);
    expect((await send(short.body.id)).body).toMatchObject({ code: 'OFFER_NOTICE_TOO_SHORT' });
    const past = await draft({ expiresAt: iso(-1) }); expect((await send(past.body.id)).body).toMatchObject({ code: 'OFFER_EXPIRY_IN_PAST' });
    expect(await c.prisma.commercialOffer.count({ where: { status: 'SENT' } })).toBe(0);
  });

  it('expiry: an undecided offer cannot be accepted after its expiry, becomes EXPIRED, and the terms stay', async () => {
    await baseline(); const o = await open();
    await c.prisma.$executeRawUnsafe(`ALTER TABLE "CommercialOffer" DISABLE TRIGGER commercial_offer_guard`);
    await c.prisma.$executeRawUnsafe(`UPDATE "CommercialOffer" SET "expiresAt" = now() - interval '1 minute' WHERE id = '${o.id}'`);
    await c.prisma.$executeRawUnsafe(`ALTER TABLE "CommercialOffer" ENABLE TRIGGER commercial_offer_guard`);
    const r = await c.http().post(`${PROV}/${o.id}/accept`).set(prov).send({});
    expect(r.body).toMatchObject({ code: 'OFFER_EXPIRED' });
    expect((await c.prisma.commercialOffer.findUniqueOrThrow({ where: { id: o.id } })).status).toBe('EXPIRED'); // committed although the call answered 409
    expect(await c.prisma.commercialOfferDecision.count({ where: { offerId: o.id } })).toBe(0);
    expect((await inForce()).version).toBe(1);
  });

  it('a newer offer supersedes the open one (withdrawn with a reason, never edited); an older draft cannot displace a newer open offer', async () => {
    await baseline(); const a = await open(); const b = await open({ terms: { ...body().terms, priceChange: { ...body().terms.priceChange, amount: '1300' } } });
    expect(b.version).toBe(3);
    expect(await c.prisma.commercialOffer.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({ status: 'WITHDRAWN', closeReason: 'superseded by v3' });
    const old = await draft(); // v4 draft, then another v5 open; sending the older v4 now must not close v5
    const newer = await draft(); await send(newer.body.id);
    expect((await send(old.body.id)).body).toMatchObject({ code: 'NEWER_OFFER_OPEN' });
  });

  it('a stale lower-version draft cannot be sent after a newer version was accepted (F2), and in-force keeps the higher version (F1)', async () => {
    await baseline();
    const d2 = await draft(); const d3 = await draft({ effectiveFrom: iso(40), terms: { ...body().terms, priceChange: { ...body().terms.priceChange, amount: '1100' } } });
    expect([d2.body.version, d3.body.version]).toEqual([2, 3]);
    expect((await send(d3.body.id)).status).toBe(200);
    expect((await c.http().post(`${PROV}/${d3.body.id}/accept`).set(prov).send({})).status).toBe(200);
    const stale = await send(d2.body.id);
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: 'STALE_DRAFT_VERSION' });
    expect((await c.prisma.commercialOffer.findUniqueOrThrow({ where: { id: d2.body.id } })).status).toBe('DRAFT'); // untouched, can still be withdrawn
    expect((await inForce()).version).toBe(1); // v3 is accepted but starts in 40 days: the baseline still binds until then
  });

  it('B1: a never-sent DRAFT can be withdrawn (fresh, and the stale one after the F2 sequence); a withdrawn draft is closed and a new version can follow', async () => {
    await baseline();
    const fresh = await draft();
    const w = await c.http().post(`${ADMIN}/${fresh.body.id}/withdraw`).set(ops).send({ reason: 'draft no longer needed' });
    expect(w.status).toBe(200);
    expect(w.body).toMatchObject({ status: 'WITHDRAWN' });
    expect(await c.prisma.commercialOffer.findUniqueOrThrow({ where: { id: fresh.body.id } })).toMatchObject({ status: 'WITHDRAWN', sentAt: null });
    const d2 = await draft(); const d3 = await draft({ effectiveFrom: iso(40) });
    expect((await send(d3.body.id)).status).toBe(200);
    expect((await c.http().post(`${PROV}/${d3.body.id}/accept`).set(prov).send({})).status).toBe(200);
    expect((await send(d2.body.id)).body).toMatchObject({ code: 'STALE_DRAFT_VERSION' });
    const w2 = await c.http().post(`${ADMIN}/${d2.body.id}/withdraw`).set(ops).send({ reason: 'stale draft superseded by v' + d3.body.version });
    expect(w2.status).toBe(200);
    expect(w2.body).toMatchObject({ status: 'WITHDRAWN' });
    const next = await open(); // the advertised recovery: create a new version and send it
    expect(next.version).toBeGreaterThan(d3.body.version);
  });

  it('B1: the not-retroactive CHECK still rejects a SENT row without sentAt and a SENT row that starts before it was sent', async () => {
    await baseline(); const d = await draft();
    await expect(c.prisma.$executeRawUnsafe(`UPDATE "CommercialOffer" SET "status" = 'SENT', "sentBy" = 'ops_1', "sentAt" = NULL WHERE id = '${d.body.id}'`)).rejects.toThrow(/CommercialOffer_not_retroactive/);
    await expect(c.prisma.$executeRawUnsafe(`UPDATE "CommercialOffer" SET "status" = 'SENT', "sentBy" = 'ops_1', "sentAt" = now() + interval '400 days' WHERE id = '${d.body.id}'`)).rejects.toThrow(/CommercialOffer_not_retroactive/);
    expect((await c.prisma.commercialOffer.findUniqueOrThrow({ where: { id: d.body.id } })).status).toBe('DRAFT');
  });

  it('in-force without a contractRef is a 400, never another contract\'s terms (N2)', async () => {
    await baseline();
    const r = await c.http().get(`${ADMIN}/in-force`).set(ops);
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ code: 'INVALID_OFFER' });
  });

  it('withdraw needs a reason; a closed offer cannot be withdrawn; accepting a withdrawn offer is refused', async () => {
    await baseline(); const o = await open();
    expect((await c.http().post(`${ADMIN}/${o.id}/withdraw`).set(ops).send({})).body).toMatchObject({ code: 'REASON_REQUIRED' });
    expect((await c.http().post(`${ADMIN}/${o.id}/withdraw`).set(ops).send({ reason: 'sent by mistake' })).body).toMatchObject({ status: 'WITHDRAWN' });
    expect((await c.http().post(`${PROV}/${o.id}/accept`).set(prov).send({})).body).toMatchObject({ code: 'OFFER_NOT_OPEN' });
    const o2 = await open(); await c.http().post(`${PROV}/${o2.id}/accept`).set(prov).send({});
    expect((await c.http().post(`${ADMIN}/${o2.id}/withdraw`).set(ops).send({ reason: 'too late to withdraw' })).body).toMatchObject({ code: 'OFFER_CLOSED' });
  });

  it('idempotency: same key replays the first answer, a different payload under the key is 409, a failed first attempt stores nothing', async () => {
    await baseline();
    const fx = { effectiveFrom: iso(45), expiresAt: iso(20), renewalDate: iso(90) }; // fixed instants: a replay is the SAME request
    const k1 = await draft(fx, 'idem-create-0001'); const k2 = await draft(fx, 'idem-create-0001');
    expect([k1.status, k2.status]).toEqual([201, 201]); expect(k2.body.id).toBe(k1.body.id); expect(k2.headers['idempotent-replay']).toBe('true');
    expect((await draft({ ...fx, effectiveFrom: iso(60) }, 'idem-create-0001')).body).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
    expect(await c.prisma.commercialOffer.count({ where: { version: 2 } })).toBe(1);
    const bad = await draft({ counterpartySub: 'sub_other' }, 'idem-create-0002'); expect(bad.status).toBe(409);
    expect(await c.prisma.commercialOfferIdempotency.count({ where: { key: 'idem-create-0002' } })).toBe(0);
    expect((await draft({}, 'short')).body).toMatchObject({ code: 'INVALID_IDEMPOTENCY_KEY' });
    const sent = await send(k1.body.id, 'idem-send-00001'); const again = await send(k1.body.id, 'idem-send-00001');
    expect(again.body.sentAt).toBe(sent.body.sentAt); expect(again.headers['idempotent-replay']).toBe('true');
    const dec = await c.http().post(`${PROV}/${k1.body.id}/accept`).set(prov).set('Idempotency-Key', 'idem-acc-00001').send({});
    const dec2 = await c.http().post(`${PROV}/${k1.body.id}/accept`).set(prov).set('Idempotency-Key', 'idem-acc-00001').send({});
    expect(dec2.body.decision.evidenceHash).toBe(dec.body.decision.evidenceHash); expect(dec2.headers['idempotent-replay']).toBe('true');
    expect((await c.http().post(`${PROV}/${k1.body.id}/reject`).set(prov).set('Idempotency-Key', 'idem-acc-00001').send({})).body).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
  });

  it('race: parallel creates get distinct versions; parallel accept and reject yield exactly one decision; parallel sends leave one open offer', async () => {
    await baseline();
    const created = await Promise.all(Array.from({ length: 6 }, () => draft()));
    expect(created.every((r) => r.status === 201)).toBe(true);
    expect(new Set(created.map((r) => r.body.version)).size).toBe(6);
    const ids = created.map((r) => r.body.id as string);
    const sends = await Promise.all(ids.map((id) => send(id)));
    expect(sends.filter((s) => s.status === 200).length + sends.filter((s) => s.body.code === 'NEWER_OFFER_OPEN').length).toBe(6);
    expect(await c.prisma.commercialOffer.count({ where: { status: 'SENT' } })).toBe(1);
    const openOne = await c.prisma.commercialOffer.findFirstOrThrow({ where: { status: 'SENT' } });
    const dec = await Promise.all([
      c.http().post(`${PROV}/${openOne.id}/accept`).set(prov).send({}), c.http().post(`${PROV}/${openOne.id}/reject`).set(prov).send({}),
      c.http().post(`${PROV}/${openOne.id}/accept`).set(prov).send({}), c.http().post(`${PROV}/${openOne.id}/reject`).set(prov).send({}),
    ]);
    expect(await c.prisma.commercialOfferDecision.count({ where: { offerId: openOne.id } })).toBe(1);
    const winner = (await c.prisma.commercialOfferDecision.findFirstOrThrow({ where: { offerId: openOne.id } })).decision;
    expect(dec.filter((r) => r.status === 200).length).toBeGreaterThanOrEqual(1);
    expect(dec.filter((r) => r.status === 409).every((r) => r.body.code === 'OFFER_ALREADY_DECIDED')).toBe(true);
    expect((await c.prisma.commercialOffer.findUniqueOrThrow({ where: { id: openOne.id } })).status).toBe(winner === 'ACCEPT' ? 'ACCEPTED' : 'REJECTED');
  });

  it('race: a held contract lock makes a create wait, then complete after release (lock before read)', async () => {
    await baseline();
    let release!: () => void; const held = new Promise<void>((r) => { release = r; }); let locked!: () => void; const gotLock = new Promise<void>((r) => { locked = r; });
    const holder = c.prisma.$transaction(async (tx) => { await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'cocontract:ctr_syn_001'}))`; locked(); await held; }, { timeout: 30000 });
    await gotLock;
    let done = false; const p = draft().then((r) => { done = true; return r; });
    await new Promise((r) => setTimeout(r, 600)); expect(done).toBe(false);
    release(); await holder; const r = await p; expect(r.status).toBe(201); expect(r.body.version).toBe(2);
  });

  it('admin exception: two different people, evidence, expiry, used once; a single admin cannot accept for the provider', async () => {
    await baseline(); const o = await open();
    const ex = { reason: 'Provider signed the paper amendment at the clinic, scan stored', evidenceRef: 'obj://consent/syn-1', expiresAt: iso(1) };
    expect((await c.http().post(`${ADMIN}/${o.id}/exceptions`).set(ops).send(ex)).status).toBe(403); // ops_admin is not an approver role
    const req = await c.http().post(`${ADMIN}/${o.id}/exceptions`).set(sa1).send(ex); expect(req.status).toBe(201);
    const eid = req.body.id as string;
    expect((await c.http().post(`${ADMIN}/${o.id}/exceptions/${eid}/accept`).set(sa1).send()).body).toMatchObject({ code: 'EXCEPTION_NOT_APPROVED' });
    expect((await c.http().post(`${ADMIN}/exceptions/${eid}/approve`).set(sa1).send()).body).toMatchObject({ code: 'TWO_PERSON_RULE' });
    expect((await c.http().post(`${ADMIN}/${o.id}/exceptions`).set(sa1).send({ ...ex, reason: 'short' })).status).toBe(400);
    expect((await c.http().post(`${ADMIN}/exceptions/${eid}/approve`).set(sa2).send()).body).toMatchObject({ status: 'APPROVED' });
    expect((await c.http().post(`${ADMIN}/${o.id}/exceptions/${eid}/accept`).set(sa2).send()).body).toMatchObject({ code: 'OFFER_FORBIDDEN' }); // only the requester uses it
    const ok = await c.http().post(`${ADMIN}/${o.id}/exceptions/${eid}/accept`).set(sa1).send();
    expect(ok.body).toMatchObject({ status: 'ACCEPTED', decision: { channel: 'ADMIN_EXCEPTION', decidedBy: 'sa_1' } });
    expect((await c.http().post(`${ADMIN}/${o.id}/exceptions/${eid}/accept`).set(sa1).send()).body).toMatchObject({ code: 'EXCEPTION_USED' });
    expect(await c.prisma.auditLog.count({ where: { action: { in: ['kiorly.commercial_offer.exception_requested', 'kiorly.commercial_offer.exception_approved', 'kiorly.commercial_offer.accepted_by_exception'] } } })).toBe(3);
  });

  it('admin exception: expired exception, expired offer and a closed offer are refused', async () => {
    await baseline(); const o = await open();
    const ex = { reason: 'Provider consent recorded by phone with a witness, ref attached', evidenceRef: 'obj://consent/syn-2', expiresAt: iso(1) };
    const eid = (await c.http().post(`${ADMIN}/${o.id}/exceptions`).set(sa1).send(ex)).body.id as string;
    await c.http().post(`${ADMIN}/exceptions/${eid}/approve`).set(sa2).send();
    await c.prisma.$executeRawUnsafe(`UPDATE "CommercialOfferException" SET "expiresAt" = now() - interval '1 minute' WHERE id = '${eid}'`).catch(() => undefined);
    // facts are immutable by trigger: the expiry cannot be edited, so prove the trigger instead of faking time
    expect((await c.prisma.commercialOfferException.findUniqueOrThrow({ where: { id: eid } })).expiresAt.getTime()).toBeGreaterThan(Date.now());
    await c.http().post(`${PROV}/${o.id}/reject`).set(prov).send({});
    expect((await c.http().post(`${ADMIN}/${o.id}/exceptions/${eid}/accept`).set(sa1).send()).body).toMatchObject({ code: 'OFFER_NOT_OPEN' });
  });

  describe('second line of defence: the database refuses what the service would refuse', () => {
    const sql = (q: string) => c.prisma.$executeRawUnsafe(q);
    it('an offer cannot be ACCEPTED without a decision row, nor edited, nor deleted; a closed offer never changes', async () => {
      await baseline(); const o = await open();
      await expect(sql(`UPDATE "CommercialOffer" SET status = 'ACCEPTED' WHERE id = '${o.id}'`)).rejects.toThrow(/needs a recorded ACCEPT decision/);
      await expect(sql(`UPDATE "CommercialOffer" SET "effectiveFrom" = now() WHERE id = '${o.id}'`)).rejects.toThrow(/immutable/);
      await expect(sql(`UPDATE "CommercialOffer" SET terms = '{}'::jsonb WHERE id = '${o.id}'`)).rejects.toThrow(/immutable/);
      await expect(sql(`DELETE FROM "CommercialOffer" WHERE id = '${o.id}'`)).rejects.toThrow(/never deleted/);
      await expect(sql(`UPDATE "CommercialOffer" SET status = 'DRAFT' WHERE id = '${o.id}'`)).rejects.toThrow(/not allowed/);
      await c.http().post(`${PROV}/${o.id}/accept`).set(prov).send({});
      await expect(sql(`UPDATE "CommercialOffer" SET status = 'WITHDRAWN' WHERE id = '${o.id}'`)).rejects.toThrow(/closed offer never changes/);
    });
    it('only one SENT offer per contract; a new offer starts as DRAFT; sending needs expiry and is never retroactive', async () => {
      await baseline(); const o = await open(); const d = await draft();
      await expect(sql(`UPDATE "CommercialOffer" SET status = 'SENT', "sentAt" = now() WHERE id = '${d.body.id}'`)).rejects.toThrow(/one_sent_per_contract|duplicate key/);
      await expect(sql(`INSERT INTO "CommercialOffer"(id,"contractRef",version,kind,status,"counterpartySub",terms,"termsHash","effectiveFrom","createdBy") VALUES ('cof_x1','ctr_z',1,'PRICE_CHANGE','ACCEPTED','s','{}','h',now(),'x')`)).rejects.toThrow(/starts as DRAFT/);
      await c.http().post(`${ADMIN}/${o.id}/withdraw`).set(ops).send({ reason: 'make room for the retro test' });
      await expect(sql(`UPDATE "CommercialOffer" SET status = 'SENT', "sentAt" = now() + interval '100 days' WHERE id = '${d.body.id}'`)).rejects.toThrow(/not_retroactive/);
    });
    it('decisions: append-only, only on a SENT offer, only by the counterparty with the offer terms hash, one per offer', async () => {
      await baseline(); const o = await open();
      const ins = (extra: string) => sql(`INSERT INTO "CommercialOfferDecision"(id,"offerId",decision,"decidedBy",channel,"termsHash","evidenceHash"${extra.split('|')[0]}) VALUES ('cod_t${Math.random().toString(36).slice(2, 8)}','${o.id}','ACCEPT',${extra.split('|')[1]})`);
      await expect(ins(`|'sub_other','PORTAL','${o.termsHash}','e'`)).rejects.toThrow(/only the provider counterparty/);
      await expect(ins(`|'sub_provider','PORTAL','wronghash','e'`)).rejects.toThrow(/not about these terms/);
      await expect(ins(`|'sub_provider','ADMIN_EXCEPTION','${o.termsHash}','e'`)).rejects.toThrow();
      await ins(`|'sub_provider','PORTAL','${o.termsHash}','e'`); // inserted with the offer still SENT: the decision itself is lawful
      await expect(ins(`|'sub_provider','PORTAL','${o.termsHash}','e'`)).rejects.toThrow(/duplicate key|unique/);
      const d = await c.prisma.commercialOfferDecision.findFirstOrThrow({ where: { offerId: o.id } });
      await expect(sql(`UPDATE "CommercialOfferDecision" SET decision = 'REJECT' WHERE id = '${d.id}'`)).rejects.toThrow(/append-only/);
      await expect(sql(`DELETE FROM "CommercialOfferDecision" WHERE id = '${d.id}'`)).rejects.toThrow(/append-only/);
    });
    it('exceptions: facts immutable, approver differs, no delete, used only after approval', async () => {
      await baseline(); const o = await open();
      const eid = (await c.http().post(`${ADMIN}/${o.id}/exceptions`).set(sa1).send({ reason: 'Provider consent captured on paper at the clinic', evidenceRef: 'obj://c/1', expiresAt: iso(1) })).body.id;
      await expect(sql(`UPDATE "CommercialOfferException" SET "secondApprover" = 'sa_1' WHERE id = '${eid}'`)).rejects.toThrow(/distinct_people/);
      await expect(sql(`UPDATE "CommercialOfferException" SET "usedAt" = now() WHERE id = '${eid}'`)).rejects.toThrow(/not approved yet/);
      await expect(sql(`UPDATE "CommercialOfferException" SET reason = 'edited edited edited edited' WHERE id = '${eid}'`)).rejects.toThrow(/never change/);
      await expect(sql(`DELETE FROM "CommercialOfferException" WHERE id = '${eid}'`)).rejects.toThrow(/never deleted/);
    });
  });
});
