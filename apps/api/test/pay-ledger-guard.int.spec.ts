import * as fs from 'node:fs';
import * as path from 'node:path';
import { createCtx, futureSlot, seedProvider, TestCtx } from './harness';
import { PspConfigService } from '@kiorly/platform/pay/pay-public';
import { PayControlPlaneService } from '@kiorly/platform/pay/orchestration/pay-control-plane.service';
import { PayUnifiedService } from '@kiorly/platform/pay/pay-unified.service';

/**
 * AH-C2 F1 (W540) + Phase B step 5 (Option B, 28 Dec 2026): on its own database the Provider must never create money state. The guard is a database-level row trigger
 * (migration 20271225900001 for the first 14 tables; additive migration 20271228900001 adds the 15th, `RefundDestinationChoice`), switched by the session setting
 * `kiorly.pay_ledger_guard`; the setting reaches every connection of the pool through PGOPTIONS (the same value `ALTER DATABASE ... SET` gives a new own database).
 *
 * T-B2 restated by the Option B ruling: "15 of 15 guarded plus 5 recorded exclusions". 19 Pay-owner money tables = 14 guarded + the 5 recorded exclusions
 * (`PayFraudAssessment`, `PayKillSwitch`, `PayMatchSignal`, `PayOrgProviderPref`, `PspSetting`; owner, reason and measurable expiry in docs/PAY_LEDGER_WRITE_GUARD.md and
 * ./pay-ledger-guard-register.json). The 15th guarded table is `RefundDestinationChoice`: MARKETPLACE-owned, zero TypeScript writers in the Provider and in the pinned
 * @kiorly/platform library (its only writer is the Marketplace owner). `WebhookReceipt` is NOT guarded: it is the dedupe ledger of Clinic booking webhooks.
 *
 * The register is the single machine-readable list (15 guarded + 5 excluded = 20 money tables). The writer proof (static + reachability) is
 * ../src/pay-ledger-guard-writer-proof.unit.spec.ts; the live writer proof below shows the legitimate Provider-mounted writers of the 5 exclusions still write under `deny`.
 */
interface Exclusion { table: string; owner: string; reason: string; writerFiles: string[]; expiry: string }
interface Register { version: number; guarded: string[]; exclusions: Exclusion[]; moneyTables: string[] }
const REGISTER = JSON.parse(fs.readFileSync(path.join(__dirname, 'pay-ledger-guard-register.json'), 'utf8')) as Register;
const MONEY_TABLES = REGISTER.guarded;
const EXCLUDED_TABLES = REGISTER.exclusions.map((e) => e.table);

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

/**
 * Minimal synthetic rows, one per guarded table, inserted ONLY inside a transaction that locally sets `kiorly.pay_ledger_guard` to `allow`; the transaction commits and the
 * pool session falls back to `deny`, so the next UPDATE / DELETE is a real statement against a real row under the real guard. They exist to prove the UPDATE and DELETE
 * arms of the trigger fire with the typed error; no value here is real data. `PayLink` has no `id` column (its key is `token`). `requires` lists the parent rows a table's
 * foreign key needs (PaymentAttempt/PaymentDispute/Refund -> PaymentIntent, LedgerEntry -> LedgerTx).
 */
interface SeedRow { table: string; key: string; id: string; requires: string[]; sql: string }
const SEED_ROWS: SeedRow[] = [
  { table: 'PaymentIntent', key: 'id', id: 'pi_writerproof', requires: [], sql: `INSERT INTO "PaymentIntent" ("id","clinicId","amountMinor","psp","updatedAt") VALUES ('pi_writerproof','cl_writerproof',100,'paymob',now())` },
  { table: 'PaymentAttempt', key: 'id', id: 'patt_writerproof', requires: ['PaymentIntent'], sql: `INSERT INTO "PaymentAttempt" ("id","paymentId","seq","operation","providerId","providerAccountId","adapterVersion","configVersion","environment","amountMinor","currency","idempotencyKey") VALUES ('patt_writerproof','pi_writerproof',1,'CAPTURE','paymob','acct_writerproof','1.0.0',1,'SANDBOX',100,'EGP','wp:attempt:1')` },
  { table: 'PaymentDispute', key: 'id', id: 'pdisp_writerproof', requires: ['PaymentIntent'], sql: `INSERT INTO "PaymentDispute" ("id","paymentId","psp","pspDisputeRef","amountMinor") VALUES ('pdisp_writerproof','pi_writerproof','paymob','wp_dispute_ref',100)` },
  { table: 'PaymentMethodToken', key: 'id', id: 'pmt_writerproof', requires: [], sql: `INSERT INTO "PaymentMethodToken" ("id","ownerKind","ownerRef","providerAccountId","providerTokenRef") VALUES ('pmt_writerproof','PATIENT','sub_amira','acct_writerproof','tok_writerproof')` },
  { table: 'Refund', key: 'id', id: 'rf_writerproof', requires: ['PaymentIntent'], sql: `INSERT INTO "Refund" ("id","paymentId","amountMinor","reason","idempotencyKey") VALUES ('rf_writerproof','pi_writerproof',50,'WRITER_PROOF','wp:refund:1')` },
  { table: 'Payout', key: 'id', id: 'po_writerproof', requires: [], sql: `INSERT INTO "Payout" ("id","payoutRef","clinicId","amountMinor","periodKey","paymentRefs") VALUES ('po_writerproof','wp-payout-1','cl_writerproof',100,'2026-W52','[]'::jsonb)` },
  { table: 'LedgerTx', key: 'id', id: 'lt_writerproof', requires: [], sql: `INSERT INTO "LedgerTx" ("id","idempotencyKey","kind") VALUES ('lt_writerproof','wp:ledger:1','TEST')` },
  { table: 'LedgerEntry', key: 'id', id: 'le_writerproof', requires: ['LedgerTx'], sql: `INSERT INTO "LedgerEntry" ("id","txId","account") VALUES ('le_writerproof','lt_writerproof','CLEARING')` },
  { table: 'PayLink', key: 'token', id: 'tok_writerproof', requires: [], sql: `INSERT INTO "PayLink" ("token","clinicId","amountMinor","expiresAt") VALUES ('tok_writerproof','cl_writerproof',100,now() + interval '1 day')` },
  { table: 'PayLinkIssue', key: 'id', id: 'pli_writerproof', requires: [], sql: `INSERT INTO "PayLinkIssue" ("id","context","subjectId","organisationId","amountMinor","expiresAt","createdBy") VALUES ('pli_writerproof','BOOKING','sub_amira','org_writerproof',100,now() + interval '1 day','sub_ops')` },
  { table: 'PayRoutingDecision', key: 'id', id: 'prd_writerproof', requires: [], sql: `INSERT INTO "PayRoutingDecision" ("id","mode","configVersion","policyLabel","strategy","ordered","candidates","context") VALUES ('prd_writerproof','sandbox',1,'writerproof','PRIORITY','[]'::jsonb,'[]'::jsonb,'{}'::jsonb)` },
  { table: 'PayWebhookInbox', key: 'id', id: 'pwi_writerproof', requires: [], sql: `INSERT INTO "PayWebhookInbox" ("id","psp","eventId","eventType","state","eventEnc") VALUES ('pwi_writerproof','paymob','evt_writerproof','payment.captured','RECEIVED','enc_writerproof')` },
  { table: 'PspSettlementFile', key: 'id', id: 'psf_writerproof', requires: [], sql: `INSERT INTO "PspSettlementFile" ("id","psp","format","filename","sha256","lineCount","importedBy") VALUES ('psf_writerproof','paymob','CSV','writerproof.csv','wp-sha256','0','sub_ops')` },
  { table: 'PspSettlementLine', key: 'id', id: 'psl_writerproof', requires: [], sql: `INSERT INTO "PspSettlementLine" ("id","psp","pspRef","kind","amountMinor","date") VALUES ('psl_writerproof','paymob','wp_ref','PAYMENT',100,current_date)` },
  { table: 'RefundDestinationChoice', key: 'id', id: 'rdc_writerproof', requires: [], sql: `INSERT INTO "RefundDestinationChoice" ("id","refundId","bookingId","sub","choice","source") VALUES ('rdc_writerproof','rf_writerproof','bk_writerproof','sub_amira','CREDIT','PATIENT_CANCEL')` },
];

/**
 * On LedgerTx and LedgerEntry the pre-existing append-only trigger (`ledger_tx_append_only` / `ledger_entry_append_only`) sorts alphabetically before the guard trigger
 * (`pay_ledger_guard_ledgertx` / `pay_ledger_guard_ledgerentry`), so UPDATE and DELETE are refused with LEDGER_APPEND_ONLY first; the guard trigger is still attached to both
 * events (asserted in the trigger-definition tests). Every other guarded table raises the typed PAY_LEDGER_NOT_OWNED_HERE for UPDATE and DELETE too.
 */
const APPEND_ONLY_FIRST = new Set(['LedgerTx', 'LedgerEntry']);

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
    const tg = await c.prisma.$queryRawUnsafe<Array<{ tgname: string; tgtype: number; fn: string }>>(`select tgname, tgtype, tgfoid::regproc::text as fn from pg_trigger where tgrelid = '"${t}"'::regclass and not tgisinternal and tgname like 'pay_ledger_guard_%'`);
    expect(tg).toHaveLength(1);
    // tgtype bits: 1 row, 2 before, 4 insert, 8 delete, 16 update
    expect(tg[0].tgtype & (1 | 2 | 4 | 8 | 16)).toBe(1 | 2 | 4 | 8 | 16);
    expect(tg[0].fn).toBe('kiorly_pay_ledger_write_guard');
  });

  it('the register is the whole guard: the database carries guard triggers on exactly the 15 guarded tables, and none on the 5 recorded exclusions', async () => {
    expect(MONEY_TABLES).toHaveLength(15);
    expect(EXCLUDED_TABLES).toEqual(['PayFraudAssessment', 'PayKillSwitch', 'PayMatchSignal', 'PayOrgProviderPref', 'PspSetting']);
    expect(REGISTER.moneyTables).toHaveLength(20);
    expect([...REGISTER.moneyTables].sort()).toEqual([...MONEY_TABLES, ...EXCLUDED_TABLES].sort());
    expect(new Set([...MONEY_TABLES, ...EXCLUDED_TABLES]).size).toBe(20);
    expect(MONEY_TABLES).toContain('RefundDestinationChoice');
    for (const e of REGISTER.exclusions) {
      expect({ table: e.table, owner: e.owner.length > 20, reason: e.reason.length > 40, expiryMeasured: /P12-16 PR-4 owner composition is live/.test(e.expiry) && /returns 0 writer statements/.test(e.expiry), writerFiles: e.writerFiles.length > 0 })
        .toEqual({ table: e.table, owner: true, reason: true, expiryMeasured: true, writerFiles: true });
    }
    const rows = await c.prisma.$queryRawUnsafe<Array<{ tbl: string; n: bigint }>>(`select c.relname as tbl, count(*)::bigint as n from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace ns on ns.oid = c.relnamespace where not t.tgisinternal and t.tgname like 'pay_ledger_guard_%' and ns.nspname = current_schema() group by c.relname`);
    expect(rows.map((r) => r.tbl).sort()).toEqual([...MONEY_TABLES].sort());
    for (const r of rows) expect(Number(r.n)).toBe(1);
    for (const t of EXCLUDED_TABLES) {
      const ex = await c.prisma.$queryRawUnsafe<Array<{ n: bigint }>>(`select count(*)::bigint as n from pg_trigger where tgrelid = '"${t}"'::regclass and not tgisinternal and tgname like 'pay_ledger_guard_%'`);
      expect({ table: t, guardTriggers: Number(ex[0].n) }).toEqual({ table: t, guardTriggers: 0 });
      const exists = await c.prisma.$queryRawUnsafe<Array<{ n: bigint }>>(`select count(*)::bigint as n from pg_class c join pg_namespace ns on ns.oid = c.relnamespace where ns.nspname = current_schema() and c.relkind = 'r' and c.relname = $1`, t);
      expect({ table: t, present: Number(exists[0].n) }).toEqual({ table: t, present: 1 });
    }
  });

  it.each(MONEY_TABLES)('T-B2 INSERT: %s refuses a write with the typed PAY_LEDGER_NOT_OWNED_HERE error (BEFORE ROW fires even for DEFAULT VALUES, before any constraint)', async (t) => {
    await expect(c.prisma.$executeRawUnsafe(`INSERT INTO "${t}" DEFAULT VALUES`)).rejects.toThrow(/PAY_LEDGER_NOT_OWNED_HERE/);
  });

  it.each(SEED_ROWS.map((r) => [r.table, r] as const))('T-B2 UPDATE/DELETE: %s refuses both on a real row seeded under an allow transaction, and the row is still there', async (_t, row) => {
    const rows = [...SEED_ROWS.filter((r) => row.requires.includes(r.table)), row]; // parents first for the foreign keys
    await c.prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe("select set_config('kiorly.pay_ledger_guard', 'allow', true)");
      for (const r of rows) await tx.$executeRawUnsafe(r.sql);
    });
    // the transaction-local allow is gone: this session really is back on deny
    expect((await c.prisma.$queryRawUnsafe<Array<{ v: string }>>("select current_setting('kiorly.pay_ledger_guard', true) as v"))[0].v).toBe('deny');
    const typed = APPEND_ONLY_FIRST.has(row.table) ? /LEDGER_APPEND_ONLY/ : /PAY_LEDGER_NOT_OWNED_HERE/;
    await expect(c.prisma.$executeRawUnsafe(`UPDATE "${row.table}" SET "${row.key}" = "${row.key}" WHERE "${row.key}" = '${row.id}'`)).rejects.toThrow(typed);
    await expect(c.prisma.$executeRawUnsafe(`DELETE FROM "${row.table}" WHERE "${row.key}" = '${row.id}'`)).rejects.toThrow(typed);
    const left = await c.prisma.$queryRawUnsafe<Array<{ n: bigint }>>(`select count(*)::bigint as n from "${row.table}" where "${row.key}" = $1`, row.id);
    expect({ table: row.table, rowsLeft: Number(left[0].n) }).toEqual({ table: row.table, rowsLeft: 1 });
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

  it('writer proof (live): the Provider-mounted PspConfigService, PayControlPlaneService and PayUnifiedService still write the 5 recorded exclusions under guard deny', async () => {
    expect((await c.prisma.$queryRawUnsafe<Array<{ v: string }>>("select current_setting('kiorly.pay_ledger_guard', true) as v"))[0].v).toBe('deny');

    // PspSetting <- PspConfigService.update (the route PUT /api/v1/admin/payments/settings/{psp}; Provider test pay-real-psp.int.spec.ts exercises the route)
    const saved = await c.get(PspConfigService).update('paymob', '*', { fee: { percentBps: 250 }, refundWindowDays: 14, threeDsMode: 'PREFERRED' }, 'sub_ops');
    expect(saved.version).toBeGreaterThanOrEqual(1);
    expect(await c.prisma.pspSetting.findUniqueOrThrow({ where: { psp_market: { psp: 'paymob', market: '*' } } })).toMatchObject({ psp: 'paymob', market: '*', updatedBy: 'sub_ops' });

    // PayKillSwitch <- PayControlPlaneService.killSwitchOn (the route POST /api/v1/admin/payments/control-plane/kill-switches)
    const cp = c.get(PayControlPlaneService);
    const ks = await cp.killSwitchOn('sub_ops', 'provider:paymob', 'writer proof: emergency stop on the Provider database');
    expect(await c.prisma.payKillSwitch.findUniqueOrThrow({ where: { id: ks.id } })).toMatchObject({ target: 'provider:paymob', activatedBy: 'sub_ops', liftedAt: null });

    // PayOrgProviderPref <- PayUnifiedService.setOrgPreference (the route PUT /api/v1/admin/payments/organisations/{id}/provider-preference)
    const unified = c.get(PayUnifiedService);
    const pref = await unified.setOrgPreference('org_writer_proof', { order: ['paymob'] }, 'sub_ops');
    expect(pref.version).toBeGreaterThanOrEqual(1);
    expect(await c.prisma.payOrgProviderPref.findUniqueOrThrow({ where: { organisationId: 'org_writer_proof' } })).toMatchObject({ updatedBy: 'sub_ops' });

    // PayMatchSignal <- PayUnifiedService.reject (the route POST /api/v1/admin/payments/matching/{id}/reject). The row is seeded directly because the 5 exclusions are unguarded by decision.
    const signal = await c.prisma.payMatchSignal.create({ data: { id: 'pms_writer_proof', dedupeKey: 'IPN:bank_ipn:wp:payment.captured', source: 'IPN', psp: 'bank_ipn', pspRef: 'wp', amountMinor: 100, occurredAt: new Date(), decision: 'REVIEW', reasons: [], candidates: [] } });
    await unified.reject(signal.id, 'sub_finance', 'writer proof on a guarded database');
    expect(await c.prisma.payMatchSignal.findUniqueOrThrow({ where: { id: signal.id } })).toMatchObject({ status: 'REJECTED', decidedBy: 'sub_finance' });

    // PayFraudAssessment <- PayUnifiedService.reviewFraud (the route POST /api/v1/admin/payments/fraud/{id}/review). The row is seeded directly because the 5 exclusions are unguarded by decision.
    const fraud = await c.prisma.payFraudAssessment.create({ data: { id: 'pfa_writer_proof', attemptId: 'patt_writer_proof', paymentId: 'pi_writer_proof', accountId: 'sub_amira', score: 50, band: 'MEDIUM', mode: 'SHADOW', action: 'REVIEW', signals: [] } });
    await unified.reviewFraud(fraud.id, 'CONFIRMED', 'sub_finance');
    expect(await c.prisma.payFraudAssessment.findUniqueOrThrow({ where: { id: fraud.id } })).toMatchObject({ status: 'CONFIRMED', reviewedBy: 'sub_finance' });

    // and the proof is about exactly the 5: RefundDestinationChoice was guard-refused in the tests above, and no other money table was written by this test
    expect(await c.prisma.refundDestinationChoice.count()).toBe(0);
  });

  it('RefundDestinationChoice raw SQL insert is refused with the typed guard error and writes zero rows', async () => {
    await expect(c.prisma.$executeRawUnsafe(`insert into "RefundDestinationChoice" ("id","refundId","bookingId","sub","choice","source") values ('rdc_raw','rf_raw','bk_raw','sub_amira','CREDIT','PATIENT_CANCEL')`)).rejects.toThrow(/PAY_LEDGER_NOT_OWNED_HERE/);
    expect(await c.prisma.refundDestinationChoice.count()).toBe(0);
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
