import * as fs from 'node:fs';
import * as path from 'node:path';
import type { TestCtx } from './harness';

type Harness = typeof import('./harness'); // loaded after the environment is set (the Pay owner module reads it when it is imported)
// The 15 guarded money tables (14 W540 + RefundDestinationChoice, Phase B step 5 Option B) come from the guard register, the same list the guard spec and the writer proof read.
const GUARD_REGISTER = JSON.parse(fs.readFileSync(path.join(__dirname, 'pay-ledger-guard-register.json'), 'utf8')) as { guarded: string[] };

/**
 * AH-C2 F1 lift (W544): the Provider's own database REFUSES money writes (guard `deny`, W540); with `PAY_OWNER_PORT_REMOTE=true` the money methods of PayService go to the Pay owner over the signed `pay-owner` port.
 * The owner here is the MOCK fixture owner of @kiorly/platform/pay-owner-port (in-memory ledger, real signature/nonce/idempotency over node:http). That proves this service's routing and its refusal to write money
 * locally; it does NOT prove the real Pay owner service (not built yet): see docs/PAY_OWNER_PORT_WIRING.md. All money is MOCK.
 */
const MONEY_TABLES = GUARD_REGISTER.guarded;
const SECRET = 'w544-provider-pair-secret-0123456789abcdef-01';

describe('Provider money through the Pay owner port, guard ON (own database), owner = MOCK fixture', () => {
  let c: TestCtx; let h: Harness; let wire: Awaited<ReturnType<typeof import('@kiorly/platform/pay-owner-port').payOwnerPort.startFixturePayOwnerServer>>;
  const saved: Record<string, string | undefined> = {};
  const set = (k: string, v: string) => { saved[k] = process.env[k]; process.env[k] = v; };
  beforeAll(async () => {
    const { payOwnerPort } = await import('@kiorly/platform/pay-owner-port');
    wire = await payOwnerPort.startFixturePayOwnerServer({ secret: SECRET });
    set('PGOPTIONS', '-c kiorly.pay_ledger_guard=deny');
    set('PAY_OWNER_PORT_REMOTE', 'true'); set('SEPARATION_PEER_SHARED_URL', wire.url); set('SEPARATION_PORT_SECRET', SECRET); set('SEPARATION_PORT_CALLER', 'provider');
    h = await import('./harness');
    c = await h.createCtx();
  });
  afterAll(async () => { await c?.close(); await wire?.close(); for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  beforeEach(async () => { await c.reset(); wire.requests.length = 0; });

  const moneyWrites = async () => { const out: Record<string, number> = {}; for (const t of MONEY_TABLES) out[t] = Number((await c.prisma.$queryRawUnsafe<Array<{ n: bigint }>>(`select count(*)::bigint as n from "${t}"`))[0].n); return out; };
  const ZERO = Object.fromEntries(MONEY_TABLES.map((t) => [t, 0]));

  async function confirmedBooking(sub: string) {
    const pid = await h.seedProvider(c, { depositAmount: 150 });
    const auth = await c.as(sub);
    await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy' }).expect(200);
    const slot = h.futureSlot(80); c.kiorly.slots = [slot];
    const bk = await c.http().post('/api/v1/bookings').set(auth).send({ providerId: pid, typeId: 'typ_1', ...slot }).expect(201);
    await c.http().post(`/api/v1/bookings/${bk.body.id}/confirm`).set(auth).send({ marketplaceConsent: true }).expect(200);
    return { auth, bookingId: bk.body.id as string };
  }

  it('the pool carries the guard and the route is installed (otherwise the rest proves nothing)', async () => {
    expect((await c.prisma.$queryRawUnsafe<Array<{ v: string }>>("select current_setting('kiorly.pay_ledger_guard', true) as v"))[0].v).toBe('deny');
    await expect(c.prisma.$executeRawUnsafe(`insert into "LedgerTx" ("id","idempotencyKey","kind") values ('w544_raw','w544:raw','TEST')`)).rejects.toThrow(/PAY_LEDGER_NOT_OWNED_HERE/);
  });

  it('a deposit checkout succeeds through the owner: one owner intent, no money row on this database, the same call again is the same payment', async () => {
    const { auth, bookingId } = await confirmedBooking('sub_amira');
    const before = wire.owner.intents.size;
    const r = await c.http().post(`/api/v1/bookings/${bookingId}/deposit-checkout`).set(auth);
    expect(r.status).toBe(200);
    expect(wire.owner.intents.size).toBe(before + 1);
    expect([...wire.owner.intents.values()].find((i) => i.bookingId === bookingId)).toMatchObject({ bookingId, status: 'CREATED' });
    expect(await moneyWrites()).toEqual(ZERO);
    const again = await c.http().post(`/api/v1/bookings/${bookingId}/deposit-checkout`).set(auth);
    expect(again.status).toBe(200);
    expect(wire.owner.intents.size).toBe(before + 1);
    expect(await moneyWrites()).toEqual(ZERO);
  });

  it('the owner is down: a typed 503 (retry with the same key), nothing created at the owner, nothing written here', async () => {
    const { auth, bookingId } = await confirmedBooking('sub_amira');
    const before = wire.owner.intents.size;
    wire.owner.failBeforeCommit = (op) => op === 'createIntent';
    const r = await c.http().post(`/api/v1/bookings/${bookingId}/deposit-checkout`).set(auth);
    wire.owner.failBeforeCommit = undefined;
    expect(r.status).toBe(503);
    expect(r.body.code).toBe('PAY_OWNER_UNAVAILABLE');
    expect(wire.owner.intents.size).toBe(before);
    // the retry with the owner back is the same booking, one payment
    expect((await c.http().post(`/api/v1/bookings/${bookingId}/deposit-checkout`).set(auth)).status).toBe(200);
    expect(wire.owner.intents.size).toBe(before + 1);
    expect(JSON.stringify(r.body)).not.toMatch(/postgres|trigger|kiorly_provider/i);
    expect(await moneyWrites()).toEqual(ZERO);
  }, 60_000);

  it('a patient cancellation refunds the captured deposit at the OWNER once (refundForBooking over the port); this database writes no money', async () => {
    const { auth, bookingId } = await confirmedBooking('sub_amira');
    await c.http().post(`/api/v1/bookings/${bookingId}/deposit-checkout`).set(auth).expect(200);
    const intent = [...wire.owner.intents.values()].find((i) => i.bookingId === bookingId)!;
    wire.owner.simulateCapture(intent.id);
    c.kiorly.depositRefundable = true;
    const before = wire.owner.refunds.size;
    const r = await c.http().post(`/api/v1/bookings/${bookingId}/cancel`).set(auth).send({ reason: 'PLANS_CHANGED' });
    expect(r.status).toBe(200);
    expect(wire.owner.refunds.size).toBe(before + 1);
    expect(wire.owner.intents.get(intent.id)).toMatchObject({ status: 'REFUNDED', refundedMinor: intent.amountMinor });
    expect(wire.owner.invariants()).toMatchObject({ balanced: true, trialBalanceZero: true, refundedOk: true, refundRowsMatch: true });
    expect(await moneyWrites()).toEqual(ZERO);
  });

  it('owner operations that are not routed answer a typed 503 here and nothing is written (never a silent local write)', async () => {
    const pay = c.app.get((await import('@kiorly/platform/pay/pay-public')).PayService);
    await expect((pay as unknown as { handlePspWebhook(): Promise<unknown> }).handlePspWebhook()).rejects.toMatchObject({ status: 503 });
    expect(await moneyWrites()).toEqual(ZERO);
  });
});
