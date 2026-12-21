import { createCtx, futureSlot, TestCtx } from './harness';
import { FakePartner } from './fake-partner';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';
import { LabService } from '../src/lab/lab-public';
const NOW = () => new Date().toISOString();
const BASE_TESTS = [
  { labId: 'lab_1', labName: 'Nile Lab', code: 'CBC', name: 'Complete blood count', nameAr: 'صورة دم كاملة', priceMinor: 15000, sampleType: 'blood', homeCollection: true },
  { labId: 'lab_1', labName: 'Nile Lab', code: 'TSH', name: 'Thyroid stimulating hormone', priceMinor: 20000, sampleType: 'blood', homeCollection: true },
];

/** Provider half of diagnostics-orders: lab booking Pay (origin fee, settlement lines, refund, duplicate callbacks). The compare and electronic-lab-order cases use the marketplace diagnostics module and live in the two-service project. */
describe('Lab booking Pay (synthetic data only)', () => {
  let c: TestCtx; let lab: FakePartner; let auth: { Authorization: string }; let admin: { Authorization: string };
  beforeAll(async () => { c = await createCtx(); lab = await new FakePartner('lab').start(); });
  afterAll(async () => { await c.close(); await lab.stop(); });
  const gate = (key: string) => c.http().put(`/api/v1/admin/flags/${key}/gate`).set(admin).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
  beforeEach(async () => {
    await c.reset(); lab.reset(); lab.labTests = BASE_TESTS.map((t) => ({ ...t })) as typeof lab.labTests;
    auth = await c.as('sub_amira'); admin = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] });
    process.env.QUIET_HOURS_START = '0'; process.env.QUIET_HOURS_END = '0';
  });
  afterEach(() => { delete process.env.LAB_TAKE_RATE_BPS; delete process.env.LAB_INTAKE_PARTNERS; });

  describe('Pay: commission only for marketplace-origin bookings; settlement lines; refund and duplicate-callback idempotency', () => {
    const slot = () => futureSlot(30);
    const balance = async (account: string) => { const r = (await c.prisma.ledgerEntry.aggregate({ where: { account }, _sum: { debitMinor: true, creditMinor: true } }))._sum; return (r.creditMinor ?? 0) - (r.debitMinor ?? 0); };
    const flush = () => c.get(OutboxService).processBatch();
    const open = async () => { await gate('kiorly.lab_bookings'); process.env.LAB_TAKE_RATE_BPS = '800'; };
    const bookVia = async (origin?: 'STOREFRONT' | 'STANDALONE' | 'MARKETPLACE') => { const s = slot(); lab.slots = [s]; return c.get(LabService).book('sub_amira', { labId: 'lab_1', testCodes: ['CBC'], collectionType: 'HOME', slot: s, address: { line1: '1 Nile St' } }, origin ? { origin } : {}); };
    const payIt = async (b: any) => { await c.http().post(`/api/v1/pay/fake-checkout/${b.payment!.paymentId}/complete`).send({ outcome: 'pay' }).expect(200); await flush(); return (await c.prisma.labBooking.findUniqueOrThrow({ where: { id: b.id } })).partnerOrderId!; };
    const release = (orderId: string, reportId = 'rep_p1', reportVersion = 1, eventId?: string) => { const e = lab.event('LabResultReleased', { reportId, orderId, labId: 'lab_1', patientRef: 'sub_amira', reportVersion, signedAt: NOW(), secureLink: 'https://lab.example.test/r/abc', channels: ['KIORLY_VAULT'] }, { aggregateId: reportId, eventId }); return c.http().post(e.path).set(e.headers).send(e.body); };

    it.each([['MARKETPLACE', 1200], ['STOREFRONT', 0], ['STANDALONE', 0]] as const)('%s-origin booking carries a %i fee on the tests (never on the collection fee)', async (origin, fee) => {
      await open();
      const b = await bookVia(origin); const oid = await payIt(b);
      expect((await c.prisma.labBooking.findUniqueOrThrow({ where: { id: b.id } })).origin).toBe(origin);
      await release(oid).expect(200);
      expect(await c.prisma.labBooking.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({ platformFeeMinor: fee, status: 'RESULT_RELEASED' });
      expect(await balance('MARKETPLACE_FEES')).toBe(fee);
      expect(await balance('PAYABLE:lab:lab_1')).toBe(20000 - fee);
    });

    it('a patient request can never choose its own origin; duplicate callbacks and replayed releases pay out once', async () => {
      await open();
      const s = slot(); lab.slots = [s];
      const viaApi = (await c.http().post('/api/v1/lab/bookings').set(auth).send({ labId: 'lab_1', testCodes: ['CBC'], collectionType: 'HOME', slot: s, address: { line1: 'x' }, origin: 'STANDALONE' })).body;
      expect(viaApi.code === 'VALIDATION_FAILED' || viaApi.origin === 'MARKETPLACE').toBe(true); // forbidden property or ignored: never STANDALONE
      const b = await bookVia(); const oid = await payIt(b);
      await c.http().post(`/api/v1/pay/fake-checkout/${b.payment!.paymentId}/complete`).send({ outcome: 'pay' }); await flush(); // duplicate payment callback
      expect(lab.callsTo('POST', '/orders')).toHaveLength(1);
      await release(oid, 'rep_d', 1, 'ev_a').expect(200); await release(oid, 'rep_d', 1, 'ev_b').expect(200); await release(oid, 'rep_d', 2, 'ev_c').expect(200);
      expect(await c.prisma.labBooking.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({ platformFeeMinor: 1200 });
      expect(await balance('MARKETPLACE_FEES')).toBe(1200);
      expect(await balance('PAYABLE:lab:lab_1')).toBe(18800);
    });

    it('refund on lab rejection is exact and idempotent; no fee is ever taken on a refunded booking', async () => {
      await open(); lab.orderMode = 'reject';
      const b = await bookVia(); await payIt(b);
      const row = await c.prisma.labBooking.findUniqueOrThrow({ where: { id: b.id } });
      expect(row.status).toBe('REJECTED');
      await c.http().post(`/api/v1/lab/bookings/${b.id}/cancel`).set(auth).expect(409); // already final
      await c.get(LabService).resubmit(b.id); await flush();
      expect(await c.prisma.refund.count()).toBe(1);
      expect(await balance('MARKETPLACE_FEES')).toBe(0);
      expect((await c.prisma.paymentIntent.findFirstOrThrow({ where: { id: row.paymentId! } })).refundedMinor).toBe(20000);
    });

    it('settlement statement lines: tests, home-collection fee, marketplace fee, and a reference-lab line without an invented amount', async () => {
      await open();
      const b = await bookVia(); const oid = await payIt(b);
      await c.prisma.labBooking.update({ where: { id: b.id }, data: { registrationId: 'reg_lab_settle' } });
      await release(oid).expect(200);
      await c.get(LabService).notePerformingLab(oid, 'lab_ref_9');
      const { CommissionSettlementService } = await import('@kiorly/platform/commissions/commission-settlement.service');
      const st = await c.get(CommissionSettlementService).statement('reg_lab_settle');
      expect(st.labBookings).toHaveLength(1);
      expect(st.labBookings[0].lines).toEqual([
        { kind: 'TESTS', amountMinor: 15000 }, { kind: 'HOME_COLLECTION_FEE', amountMinor: 5000 }, { kind: 'MARKETPLACE_FEE', amountMinor: -1200, note: 'MARKETPLACE' },
        expect.objectContaining({ kind: 'REFERENCE_LAB', amountMinor: null }),
      ]);
      expect((await c.get(CommissionSettlementService).statement('reg_other_lab')).labBookings).toEqual([]);
    });
  });
});
