import { createCtx, futureSlot, seedProvider, TestCtx } from './harness';

/**
 * AH-C2 F1 (W540): on its own database the Provider must never create money state. The guard is a database-level row trigger (migration 20271225900001) switched by the session
 * setting `kiorly.pay_ledger_guard`; the setting reaches every connection of the pool through PGOPTIONS (the same value `ALTER DATABASE ... SET` gives a new own database).
 * Money tables are PaymentIntent, PaymentAttempt, PaymentDispute, PaymentMethodToken, Refund, Payout, LedgerTx, LedgerEntry, PayLink, PayLinkIssue, PayRoutingDecision, PayWebhookInbox,
 * PspSettlementFile, PspSettlementLine (WebhookReceipt is NOT guarded: it is the dedupe ledger of Clinic booking webhooks).
 */
const MONEY_TABLES = ['PaymentIntent', 'PaymentAttempt', 'PaymentDispute', 'PaymentMethodToken', 'Refund', 'Payout', 'LedgerTx', 'LedgerEntry', 'PayLink', 'PayLinkIssue', 'PayRoutingDecision', 'PayWebhookInbox', 'PspSettlementFile', 'PspSettlementLine'];

async function moneyRows(c: TestCtx): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of MONEY_TABLES) out[t] = Number((await c.prisma.$queryRawUnsafe<Array<{ n: bigint }>>(`select count(*)::bigint as n from "${t}"`))[0].n);
  return out;
}
const ZERO = Object.fromEntries(MONEY_TABLES.map((t) => [t, 0]));

async function depositBooking(c: TestCtx, sub: string) {
  const pid = await seedProvider(c, { depositAmount: 150 });
  const auth = await c.as(sub);
  await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy' }).expect(200);
  const s = futureSlot(80); c.kiorly.slots = [s];
  const h = await c.http().post('/api/v1/bookings').set(auth).send({ providerId: pid, typeId: 'typ_1', ...s }).expect(201);
  await c.http().post(`/api/v1/bookings/${h.body.id}/confirm`).set(auth).send({ marketplaceConsent: true }).expect(200);
  return { auth, bookingId: h.body.id as string };
}

describe('Pay ledger write guard, ON (own Provider database, F1)', () => {
  let c: TestCtx; const prev = process.env.PGOPTIONS;
  beforeAll(async () => { process.env.PGOPTIONS = '-c kiorly.pay_ledger_guard=deny'; c = await createCtx(); });
  afterAll(async () => { await c.close(); if (prev === undefined) delete process.env.PGOPTIONS; else process.env.PGOPTIONS = prev; });
  beforeEach(async () => { await c.reset(); });

  it('the pool really carries the setting (otherwise the other tests prove nothing)', async () => {
    expect((await c.prisma.$queryRawUnsafe<Array<{ v: string }>>("select current_setting('kiorly.pay_ledger_guard', true) as v"))[0].v).toBe('deny');
  });

  it('a deposit checkout is refused with a typed 503 PAY_LEDGER_NOT_OWNED_HERE and no money row is written on this connection', async () => {
    const { auth, bookingId } = await depositBooking(c, 'sub_amira');
    const r = await c.http().post(`/api/v1/bookings/${bookingId}/deposit-checkout`).set(auth);
    expect(r.status).toBe(503);
    expect(r.body.code).toBe('PAY_LEDGER_NOT_OWNED_HERE');
    expect(JSON.stringify(r.body)).not.toMatch(/postgres|trigger|kiorly_provider/i);
    expect(await moneyRows(c)).toEqual(ZERO);
  });

  it.each(MONEY_TABLES)('%s carries exactly one guard trigger (insert, update and delete, whoever issues the statement)', async (t) => {
    const tg = await c.prisma.$queryRawUnsafe<Array<{ tgname: string; tgtype: number }>>(`select tgname, tgtype from pg_trigger where tgrelid = '"${t}"'::regclass and not tgisinternal and tgname like 'pay_ledger_guard_%'`);
    expect(tg).toHaveLength(1);
    // tgtype bits: 1 row, 2 before, 4 insert, 8 delete, 16 update
    expect(tg[0].tgtype & (1 | 2 | 4 | 8 | 16)).toBe(1 | 2 | 4 | 8 | 16);
  });

  it('raw SQL is refused too (not only the Prisma delegates)', async () => {
    await expect(c.prisma.$executeRawUnsafe(`insert into "LedgerTx" ("id","idempotencyKey","kind") values ('w540_raw','w540:raw','TEST')`)).rejects.toThrow(/PAY_LEDGER_NOT_OWNED_HERE/);
  });

  it('LedgerTx with entries (what Pay posts) is refused and leaves nothing behind', async () => {
    await expect(c.prisma.ledgerTx.create({ data: { idempotencyKey: 'w540:1', kind: 'TEST', entries: { create: [{ account: 'HELD:cl_1', debitMinor: 100 }, { account: 'REFUND_PAYABLE', creditMinor: 100 }] } } })).rejects.toThrow(/PAY_LEDGER_NOT_OWNED_HERE/);
    expect(await moneyRows(c)).toEqual(ZERO);
  });

  it('a Clinic booking webhook still works with the guard on (WebhookReceipt is not money state)', async () => {
    const { bookingId } = await depositBooking(c, 'sub_amira');
    const r = await c.webhook('CHECKED_IN', { externalReference: bookingId }, { eventId: 'w540_wh_1' });
    expect(r.body.status).toBe('APPLIED');
    expect(await c.prisma.webhookReceipt.count({ where: { eventId: 'w540_wh_1' } })).toBe(1);
  });

  it('non-money writes still work (booking, profile): the guard is not a read-only database', async () => {
    const { bookingId } = await depositBooking(c, 'sub_amira');
    expect((await c.prisma.bookingIntent.findUniqueOrThrow({ where: { id: bookingId } })).status).toBe('CONFIRMED');
  });
});

describe('Pay ledger write guard, OFF (today: shared database or guard lifted)', () => {
  let c: TestCtx; const prev = process.env.PGOPTIONS;
  beforeAll(async () => { delete process.env.PGOPTIONS; c = await createCtx(); });
  afterAll(async () => { await c.close(); if (prev !== undefined) process.env.PGOPTIONS = prev; });
  beforeEach(async () => { await c.reset(); });

  it('backward compatible: the same deposit checkout works and writes the money rows', async () => {
    const { auth, bookingId } = await depositBooking(c, 'sub_amira');
    const r = await c.http().post(`/api/v1/bookings/${bookingId}/deposit-checkout`).set(auth);
    expect(r.status).toBe(200);
    const rows = await moneyRows(c);
    expect(rows.PaymentIntent).toBe(1);
  });
});
