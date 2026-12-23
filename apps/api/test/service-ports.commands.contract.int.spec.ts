import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createCtx, TestCtx } from './harness';
import { FakeKiorly } from './fake-kiorly';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { CatalogService } from '../src/catalog/catalog-public';
import { BookingService } from '../src/booking/booking-public';
import { PortClients, PORT_NAMES, signPortRequest, type PortName } from '@kiorly/platform/service-ports/service-ports-public';

/**
 * Contract of the wired booking / pay / notify commands: ONE suite run against the in-process adapter (REMOTE flag OFF) and the signed HTTP
 * adapter (REMOTE flag ON, a listening provider service). Every operation is exercised through its real owning service (BookingService,
 * PayService, EngagementService) against the migrated test database, the fake Clinic and the sandbox-fake PSP: no real PSP, Clinic or vendor
 * is called, and every gate (flags, PSP mode guard, KX_PAY_CAPTURE_ON_CONFIRM, consent) stays in the owning service.
 */
const SECRET = 'commands-contract-pair-secret-0123456789abcdef';
const SUB = 'sub_ports_wired';
const PROVIDER = 'lst_1';
const ALL: PortName[] = ['booking', 'provider-directory', 'patient-identity', 'pay', 'notify'];
const MUTATING = new Set(['hold', 'confirm', 'cancel', 'reschedule', 'createDeposit', 'capture', 'release', 'refund', 'send']);
const WIRED_OPS: Array<{ port: PortName; op: string; path: string }> = [
  ['booking', 'quote'], ['booking', 'hold'], ['booking', 'confirm'], ['booking', 'cancel'], ['booking', 'reschedule'],
  ['pay', 'createDeposit'], ['pay', 'capture'], ['pay', 'release'], ['pay', 'refund'], ['notify', 'send'],
].map(([port, op]) => ({ port: port as PortName, op, path: `/api/v1/internal/ports/${port}/${op}` }));

let c: TestCtx; let app: INestApplication; let clients: PortClients; let prisma: PrismaService; let flags: FlagsService; let catalog: CatalogService; let booking: BookingService;
let baseUrl = ''; let kiorly: FakeKiorly; let hour = 48;
const futureSlot = (h = hour++) => { const s = new Date(Date.now() + h * 3600_000); s.setUTCMinutes(0, 0, 0); return { startsAt: s.toISOString(), endsAt: new Date(s.getTime() + 30 * 60_000).toISOString() }; };
const setMode = (remote: boolean) => { for (const p of ALL) { const n = p.toUpperCase().replace(/-/g, '_'); process.env[`SEPARATION_PORT_${n}_REMOTE`] = remote ? 'true' : 'false'; process.env[`SEPARATION_PORT_${n}_SERVE`] = 'true'; } };
const key = (s: string) => `cmd-${s}-${Math.random().toString(36).slice(2, 10)}`;

async function emptyDb() {
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (!tables.length) return;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '10s'`);
    await tx.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(',')} RESTART IDENTITY CASCADE`);
  }, { timeout: 60_000 });
}

beforeAll(async () => {
  Object.assign(process.env, { SEPARATION_PORT_SECRET: SECRET, SEPARATION_PORT_CALLER: 'commands-contract-test' });
  c = await createCtx(); app = c.app; kiorly = c.kiorly; await app.listen(0);
  baseUrl = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}`;
  Object.assign(process.env, { SEPARATION_PEER_PROVIDER_URL: baseUrl, SEPARATION_PEER_SHARED_URL: baseUrl, SEPARATION_PEER_MARKETPLACE_URL: baseUrl });
  prisma = app.get(PrismaService); flags = app.get(FlagsService); catalog = app.get(CatalogService); booking = app.get(BookingService); clients = app.get(PortClients);
  await emptyDb();
  await flags.seed();
  // TEST FIXTURE (same as test/harness.ts): Egypt must be live for the real booking service; no real gate is recorded.
  await prisma.flagGateEvidence.upsert({
    where: { flagKey_gateId: { flagKey: 'market.eg.live', gateId: 'DEV-TEST-FIXTURE-NOT-A-REAL-GATE' } },
    create: { flagKey: 'market.eg.live', gateId: 'DEV-TEST-FIXTURE-NOT-A-REAL-GATE', approver: 'test fixture', approvedOn: new Date(), documentUrl: 'https://dev.invalid/test-fixture', recordedBy: 'TEST_FIXTURE' },
    update: { approvedOn: new Date() },
  });
  flags.invalidate();
  kiorly.slots = Array.from({ length: 40 }, (_, i) => futureSlot(48 + i));
  kiorly.providers.push(FakeKiorly.provider({ depositAmount: 50 })); // consultation 300.00 EGP, deposit 50.00 EGP
  await catalog.syncOnce();
  await prisma.patientProfile.create({ data: { sub: SUB, phone: '+201000000001', nameEn: 'Wired Tester', preferredLocale: 'en', market: 'EG' } });
  setMode(false);
}, 180_000);
afterAll(async () => { for (const p of ALL) { const n = p.toUpperCase().replace(/-/g, '_'); delete process.env[`SEPARATION_PORT_${n}_REMOTE`]; delete process.env[`SEPARATION_PORT_${n}_SERVE`]; } delete process.env.KX_PAY_CAPTURE_ON_CONFIRM; await c?.close(); });

const holdDirect = (h = hour++) => booking.createIntent(SUB, { providerId: PROVIDER, typeId: 'typ_1', ...futureSlot(h) });
const confirmedDirect = async (h = hour++) => { const b = await holdDirect(h); await booking.confirm(SUB, String((b as { id: string }).id), { marketplaceConsent: true }); return String((b as { id: string }).id); };
const seedPayment = async (o: { status: string; amountMinor?: number }) => {
  const id = `pay_${key('seed')}`;
  await prisma.paymentIntent.create({ data: { id, bookingId: `bk_${id}`, sub: SUB, clinicId: 'cl_1', amountMinor: o.amountMinor ?? 5000, currency: 'EGP', psp: 'paymob', pspRef: `fake_paymob_${id}`, status: o.status, ...(o.status === 'CAPTURED' ? { capturedAt: new Date() } : {}), ...(o.status === 'AUTHORIZED' ? { authorizedAt: new Date() } : {}) } });
  return { id, bookingId: `bk_${id}` };
};

describe.each([['in-process', false], ['http', true]] as const)('wired port commands: %s adapter', (_name, remote) => {
  beforeAll(() => setMode(remote));

  it('booking.quote returns the real catalog fee, visit location and deposit policy; unknown provider is a definitive 404', async () => {
    const r = await clients.get('booking').quote({ providerId: PROVIDER, typeId: 'typ_1' });
    expect(r).toMatchObject({ providerId: PROVIDER, typeId: 'typ_1', serviceLocation: 'IN_CLINIC', currency: 'EGP', feeMinor: 30000, homeSurchargeMinor: 0, totalMinor: 30000, depositRequired: true, depositAmountMinor: 5000, bookable: true });
    await expect(clients.get('booking').quote({ providerId: 'lst_missing', typeId: 'typ_1' })).rejects.toMatchObject({ status: 404, code: 'PROVIDER_NOT_FOUND' });
    await expect(clients.get('booking').quote({ providerId: PROVIDER })).rejects.toMatchObject({ status: 400, code: 'INVALID_INPUT' });
  });

  it('booking.hold creates the real HELD booking: same key+body replays once, same key with another body is 409', async () => {
    const slot = futureSlot(); const k = key('hold');
    const input = { sub: SUB, providerId: PROVIDER, typeId: 'typ_1', ...slot };
    const a = await clients.get('booking').hold(input, { idempotencyKey: k });
    expect(a).toMatchObject({ providerId: PROVIDER, typeId: 'typ_1', status: 'HELD', channel: 'MARKETPLACE', depositStatus: 'REQUIRED', depositAmountMinor: 5000 });
    const b = await clients.get('booking').hold(input, { idempotencyKey: k });
    expect(b).toEqual(a);
    expect(await prisma.bookingIntent.count({ where: { sub: SUB, startsAt: new Date(slot.startsAt) } })).toBe(1);
    expect(kiorly.callsTo('POST', '/holds').filter((c) => c.body?.externalRef === `${a.id}:hold`)).toHaveLength(1);
    await expect(clients.get('booking').hold({ ...input, ...futureSlot() }, { idempotencyKey: k })).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
  });

  it('booking.confirm runs the real BookingService.confirm: replay does not call the Clinic again, another body is 409, consent stays required', async () => {
    const held = await holdDirect();
    const id = String((held as { id: string }).id);
    const k = key('confirm'); const input = { sub: SUB, bookingId: id, marketplaceConsent: true, remindersConsent: true };
    const a = await clients.get('booking').confirm(input, { idempotencyKey: k });
    expect(a).toMatchObject({ id, status: 'CONFIRMED' });
    const confirms = () => kiorly.callsTo('POST', '/bookings').filter((c) => c.headers['idempotency-key'] === id).length;
    expect(confirms()).toBe(1);
    const b = await clients.get('booking').confirm(input, { idempotencyKey: k });
    expect(b).toEqual(a);
    expect(confirms()).toBe(1); // replayed by the port, never sent to the Clinic twice
    await expect(clients.get('booking').confirm({ ...input, notes: 'another body' }, { idempotencyKey: k })).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
    const held2 = await holdDirect();
    await expect(clients.get('booking').confirm({ sub: SUB, bookingId: String((held2 as { id: string }).id), marketplaceConsent: false }, { idempotencyKey: key('confirm') })).rejects.toMatchObject({ status: 400, code: 'CONSENT_REQUIRED' });
  });

  it('booking.cancel cancels the confirmed booking: replay is the stored answer, another body is 409', async () => {
    const id = await confirmedDirect();
    const k = key('cancel'); const input = { sub: SUB, bookingId: id, reason: 'wired port cancel' };
    const a = await clients.get('booking').cancel(input, { idempotencyKey: k });
    expect(a).toMatchObject({ id, status: 'CANCELLED' });
    const cancels = () => kiorly.callsTo('POST', `/bookings/${id}/cancel`).length;
    expect(cancels()).toBe(1);
    const b = await clients.get('booking').cancel(input, { idempotencyKey: k });
    expect(b).toEqual(a);
    expect(cancels()).toBe(1);
    await expect(clients.get('booking').cancel({ ...input, reason: 'another reason' }, { idempotencyKey: k })).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
    await expect(clients.get('booking').cancel({ sub: SUB, bookingId: id, reason: 'again' }, { idempotencyKey: key('cancel') })).rejects.toMatchObject({ status: 422, code: 'BOOKING_NOT_CHANGEABLE' });
  });

  it('booking.reschedule moves the confirmed booking: replay does not call the Clinic again, another body is 409', async () => {
    const id = await confirmedDirect();
    const to = futureSlot(); const k = key('resched'); const input = { sub: SUB, bookingId: id, ...to };
    const a = await clients.get('booking').reschedule(input, { idempotencyKey: k });
    expect(a).toMatchObject({ id, status: 'CONFIRMED', startsAt: to.startsAt });
    const calls = () => kiorly.callsTo('POST', `/bookings/${id}/reschedule`).length;
    expect(calls()).toBe(1);
    const b = await clients.get('booking').reschedule(input, { idempotencyKey: k });
    expect(b).toEqual(a);
    expect(calls()).toBe(1);
    await expect(clients.get('booking').reschedule({ ...input, ...futureSlot() }, { idempotencyKey: k })).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
  });

  it('pay.createDeposit creates a real deposit intent through PayService: replay once, another body 409', async () => {
    const bookingId = `bk_${key('dep')}`; const k = key('deposit');
    const input = { bookingId, sub: SUB, clinicId: 'cl_1', amountMinor: 5000, currency: 'EGP' };
    const a = await clients.get('pay').createDeposit(input, { idempotencyKey: k });
    expect(a).toMatchObject({ bookingId, status: 'CREATED', amountMinor: 5000, currency: 'EGP' });
    expect(a.paymentId).toBeTruthy(); expect(String(a.checkoutUrl)).toContain(String(a.paymentId));
    const b = await clients.get('pay').createDeposit(input, { idempotencyKey: k });
    expect(b).toEqual(a);
    expect(await prisma.paymentIntent.count({ where: { bookingId } })).toBe(1);
    await expect(clients.get('pay').createDeposit({ ...input, amountMinor: 6000 }, { idempotencyKey: k })).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
    await expect(clients.get('pay').createDeposit({ ...input, currency: 'EGP' }, { idempotencyKey: key('deposit') })).resolves.toMatchObject({ bookingId, status: 'CREATED' }); // PayService is idempotent per open booking intent
    expect(await prisma.paymentIntent.count({ where: { bookingId } })).toBe(1);
  });

  it('pay.capture is wired to PayService.captureOnConfirmation and keeps its KX_PAY_CAPTURE_ON_CONFIRM gate (OFF by default)', async () => {
    const p = await seedPayment({ status: 'AUTHORIZED' });
    delete process.env.KX_PAY_CAPTURE_ON_CONFIRM;
    const r = await clients.get('pay').capture({ bookingId: p.bookingId }, { idempotencyKey: key('capture') });
    expect(r).toEqual({ bookingId: p.bookingId, outcome: 'OFF' });
    await expect(clients.get('pay').capture({}, { idempotencyKey: key('capture') })).rejects.toMatchObject({ status: 400, code: 'INVALID_INPUT' });
  });

  it('pay.capture with the existing capture-on-confirm switch ON queues one real outbox capture: replay once, another body 409', async () => {
    const p = await seedPayment({ status: 'AUTHORIZED' });
    process.env.KX_PAY_CAPTURE_ON_CONFIRM = 'true';
    try {
      const k = key('capture'); const input = { bookingId: p.bookingId };
      const a = await clients.get('pay').capture(input, { idempotencyKey: k });
      expect(a).toEqual({ bookingId: p.bookingId, outcome: 'QUEUED' });
      const queued = () => prisma.outboxEvent.count({ where: { type: 'pay.capture_on_confirm', aggregateId: p.id } });
      expect(await queued()).toBe(1);
      const b = await clients.get('pay').capture(input, { idempotencyKey: k });
      expect(b).toEqual(a);
      expect(await queued()).toBe(1);
      const other = await seedPayment({ status: 'AUTHORIZED' });
      await expect(clients.get('pay').capture({ bookingId: other.bookingId }, { idempotencyKey: k })).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
      expect(await prisma.outboxEvent.count({ where: { type: 'pay.capture_on_confirm', aggregateId: other.id } })).toBe(0);
      expect(await clients.get('pay').capture({ bookingId: 'bk_no_authorized_payment' }, { idempotencyKey: key('capture') })).toEqual({ bookingId: 'bk_no_authorized_payment', outcome: 'NOTHING_TO_CAPTURE' });
    } finally { delete process.env.KX_PAY_CAPTURE_ON_CONFIRM; }
  });

  it('pay.release releases a captured deposit through PayService.releaseForBooking: replay once, another body 409', async () => {
    const p = await seedPayment({ status: 'CAPTURED' });
    const k = key('release'); const input = { bookingId: p.bookingId, kind: 'COMPLETED' };
    const a = await clients.get('pay').release(input, { idempotencyKey: k });
    expect(a).toEqual({ bookingId: p.bookingId, kind: 'COMPLETED', outcome: 'COMPLETED', released: true });
    const row = await prisma.paymentIntent.findUniqueOrThrow({ where: { id: p.id } });
    expect(row.releasedAt).not.toBeNull(); expect(row.releaseKind).toBe('COMPLETED');
    expect(await prisma.ledgerTx.count({ where: { idempotencyKey: `release:${p.id}` } })).toBe(1);
    const b = await clients.get('pay').release(input, { idempotencyKey: k });
    expect(b).toEqual(a);
    expect(await prisma.ledgerTx.count({ where: { idempotencyKey: `release:${p.id}` } })).toBe(1);
    await expect(clients.get('pay').release({ ...input, kind: 'FORFEITED' }, { idempotencyKey: k })).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
    await expect(clients.get('pay').release({ bookingId: p.bookingId, kind: 'NOPE' }, { idempotencyKey: key('release') })).rejects.toMatchObject({ status: 400, code: 'INVALID_INPUT' });
  });

  it('pay.refund refunds through PayService.refund with the port key as the refund idempotency key: replay once, another body 409', async () => {
    const p = await seedPayment({ status: 'CAPTURED', amountMinor: 5000 });
    const reason = 'WIRED_PORT_REFUND';
    const k = `refund-order:${p.id}:${reason}`;
    const input = { paymentId: p.id, reason };
    const a = await clients.get('pay').refund(input, { idempotencyKey: k });
    expect(a).toMatchObject({ paymentId: p.id, amountMinor: 5000, status: 'REQUESTED', reason });
    expect(typeof a.refundId).toBe('string');
    expect((await prisma.paymentIntent.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('REFUNDED');
    expect(await prisma.refund.count({ where: { paymentId: p.id } })).toBe(1);
    expect((await prisma.refund.findUniqueOrThrow({ where: { id: a.refundId } })).idempotencyKey).toBe(k);
    const b = await clients.get('pay').refund(input, { idempotencyKey: k });
    expect(b).toEqual(a);
    expect(await prisma.refund.count({ where: { paymentId: p.id } })).toBe(1);
    expect(await prisma.outboxEvent.count({ where: { type: 'pay.refund_requested', aggregateId: a.refundId } })).toBe(1);
    await expect(clients.get('pay').refund({ ...input, reason: 'OTHER_REASON' }, { idempotencyKey: k })).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
    await expect(clients.get('pay').refund({ paymentId: p.id, reason }, { idempotencyKey: `refund-order:${p.id}:second` })).rejects.toMatchObject({ status: 409, code: 'NOT_REFUNDABLE' });
    await expect(clients.get('pay').refund({ paymentId: p.id, reason, destination: 'NOWHERE' }, { idempotencyKey: key('refund') })).rejects.toMatchObject({ status: 400, code: 'INVALID_INPUT' });
  });

  it('notify.send queues through the real EngagementService.notify: same key+body replays, another body is 409, unknown kind is 400', async () => {
    const dedupeKey = `notify:${key('n')}`; const k = key('send');
    const input = { sub: SUB, kind: 'BOOKING_CONFIRMED', dedupeKey, exact: true, channels: ['INAPP'], params: { startsAt: futureSlot().startsAt } };
    const a = await clients.get('notify').send(input, { idempotencyKey: k });
    expect(Array.isArray(a?.messageIds)).toBe(true); expect(a.messageIds).toHaveLength(1);
    const rows = await prisma.message.findMany({ where: { dedupeKey: `${dedupeKey}:INAPP` } });
    expect(rows).toHaveLength(1); expect(rows[0].id).toBe(a.messageIds[0]); expect(rows[0].sub).toBe(SUB); expect(rows[0].templateId).toBeTruthy();
    const b = await clients.get('notify').send(input, { idempotencyKey: k });
    expect(b).toEqual(a);
    expect(await prisma.message.count({ where: { dedupeKey: `${dedupeKey}:INAPP` } })).toBe(1);
    await expect(clients.get('notify').send({ ...input, exact: false }, { idempotencyKey: k })).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
    await expect(clients.get('notify').send({ sub: SUB, kind: 'NOT_A_TEMPLATE', dedupeKey: `x:${dedupeKey}` }, { idempotencyKey: key('send') })).rejects.toMatchObject({ status: 400, code: 'INVALID_INPUT' });
  });
});

describe('wired port commands: signed HTTP authentication (HTTP adapter only)', () => {
  beforeAll(() => setMode(true));
  const post = (path: string, body: string, headers: Record<string, string>) => request(baseUrl).post(path).set({ 'content-type': 'application/json', ...headers }).send(body);
  it.each(WIRED_OPS)('$port $op rejects an unsigned call and a wrong-secret signature with 401, before any handler work', async ({ port, op, path }) => {
    const body = '{}';
    expect((await post(path, body, {})).status).toBe(401);
    const mutating = MUTATING.has(op);
    const signed = signPortRequest({ caller: 'commands-contract-test', secret: 'not-the-pair-secret-not-the-pair-secret-0000', method: 'POST', path, body, ...(mutating ? { idempotencyKey: key('auth') } : {}) });
    const wrong = await post(path, body, signed.headers);
    expect(wrong.status).toBe(401); expect(wrong.body.code).toBe('BAD_SIGNATURE');
  });
  it('a correctly signed call reaches the wired handler: missing identifiers are a definitive 400, not 401 or 501', async () => {
    const path = '/api/v1/internal/ports/booking/hold'; const body = '{}';
    const signed = signPortRequest({ caller: 'commands-contract-test', secret: SECRET, method: 'POST', path, body, idempotencyKey: key('auth-ok') });
    const ok = await post(path, body, signed.headers);
    expect(ok.status).toBe(400); expect(ok.body.code).toBe('INVALID_INPUT');
  });
});
