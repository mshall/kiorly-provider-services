import { createHash } from 'node:crypto';
import { signControlPlaneRequest, validateEvent } from '@kiorly/contracts';
import { createCtx, futureSlot, productHeaders, seedProvider, TestCtx } from './harness';
import { FakePartner } from './fake-partner';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';

const NOW = () => new Date().toISOString();
const CLINIC = 'cl_1';
const TESTS = [{ code: 'CBC', nameEn: 'Complete blood count', loincNum: '58410-2', specimenType: 'blood' }];
const BASE = [{ labId: 'lab_1', labName: 'Nile Lab', code: 'CBC', name: 'Complete blood count', priceMinor: 15000, sampleType: 'blood', homeCollection: true }];

/** Contracts 1.18.0 on the Kiorly side: Clinic orders in, the order to the chosen lab, lab events back to the issuing Clinic, critical acknowledgement to the lab, ops facility decisions. Fake Lab and fake Clinic verify the real signatures. Synthetic data. */
describe('Lab integration 1.18.0 Clinic forward (provider)', () => {
  let c: TestCtx; let lab: FakePartner; let auth: { Authorization: string }; let admin: { Authorization: string };
  beforeAll(async () => { c = await createCtx(); lab = await new FakePartner('lab').start(); });
  afterAll(async () => { await c.close(); await lab.stop(); });
  const gate = (key: string) => c.http().put(`/api/v1/admin/flags/${key}/gate`).set(admin).send({ gateId: 'TEST-FIXTURE-GATE', approver: 'test fixture', approvedOn: '2027-01-01', documentUrl: 'https://example.test/fixture' }).expect(200);
  beforeEach(async () => {
    await c.reset(); lab.reset(); lab.labTests = BASE.map((t) => ({ ...t }));
    auth = await c.as('sub_amira'); admin = await c.as('adm1', { roles: ['super_admin', 'ops_admin'] });
    await c.http().put('/api/v1/me/profile').set(auth).send({ nameEn: 'Amira Samy' }).expect(200);
    await c.http().put('/api/v1/me/consents/MARKETPLACE_PROCESSING').set(auth).send({ granted: true });
    process.env.QUIET_HOURS_START = '0'; process.env.QUIET_HOURS_END = '0';
  });
  const link = () => c.prisma.kiorlyPatientLink.create({ data: { sub: 'sub_amira', clinicId: CLINIC, kiorlyPatientId: 'pat_clinic_7', evidence: 'PHONE' } });
  const issuedData = (id: string, version = 1, over: Record<string, unknown> = {}) => ({ labOrderId: version === 1 ? id : `${id}:v${version}`, issuerKind: 'KIORLY_CLINIC', encounterId: 'enc_1', clinicId: CLINIC, patientRef: 'pat_clinic_7', version, priority: 'ROUTINE', collectionType: 'EITHER', tests: TESTS, issuedAt: NOW(), validUntil: new Date(Date.now() + 20 * 86_400_000).toISOString(), digestSha256: createHash('sha256').update(`${id}:${version}`).digest('hex'), trustLevel: 'PLATFORM_ATTESTED', prescriber: { id: 'dr_1', name: 'Dr Synthetic', licenceNo: 'L-1', licenceVerified: true, profession: 'PHYSICIAN' }, consentToken: 'ct_synthetic', ...over });
  const clinicEvent = async (type: string, data: Record<string, unknown>, id: string) => { const r = await c.webhook(type, data, { aggregateId: id, aggregateType: type === 'LabCriticalAcknowledged' ? 'CriticalAlert' : 'LabOrderDocument' }); expect([200, 201]).toContain(r.status); return r; };
  const labEvent = async (type: string, data: Record<string, unknown>, eventId?: string) => { const e = lab.event(type, data, { aggregateId: String(data.reportId ?? data.orderId ?? 'x'), eventId }); return c.http().post(e.path).set(e.headers).send(e.body); };
  const enable = async () => { for (const k of ['kiorly.lab_bookings', 'kiorly.telemedicine', 'kiorly.lab_orders', 'kiorly.diagnostic_wallet']) await gate(k); };
  const bookClinicOrder = async (id: string) => {
    const o = await c.prisma.labOrder.findFirstOrThrow({ where: { labOrderId: id }, orderBy: { version: 'desc' } });
    const slot = futureSlot(30); lab.slots = [slot];
    const b = (await c.http().post('/api/v1/lab/bookings').set(auth).send({ labId: 'lab_1', testCodes: ['CBC'], collectionType: 'HOME', slot, address: { line1: '1 Nile St' }, labOrderId: o.id }).expect(201)).body;
    await c.http().post(`/api/v1/pay/fake-checkout/${b.payment.paymentId}/complete`).send({ outcome: 'pay' }).expect(200); await c.get(OutboxService).processBatch();
    return { o, b, row: await c.prisma.labBooking.findUniqueOrThrow({ where: { id: b.id } }) };
  };

  describe('lab events back to the Clinic (provider half)', () => {
    it('an unreachable Clinic makes the lab webhook fail so the lab retries; a definitive 404 from the Clinic is not retried; an external doctor order is never forwarded', async () => {
      await enable(); await link();
      await clinicEvent('LabOrderIssued', issuedData('lo_c6'), 'lo_c6');
      const { row } = await bookClinicOrder('lo_c6');
      c.kiorly.labEventMode = '5xx';
      const down = await labEvent('LabResultReleased', { reportId: 'rep_c6', orderId: row.partnerOrderId!, labId: 'lab_1', patientRef: 'sub_amira', reportVersion: 1, signedAt: NOW(), secureLink: 'https://lab.example.test/r/c6', channels: ['KIORLY_VAULT'] }, 'pev_c6_same');
      expect(down.status).toBe(500);
      c.kiorly.labEventMode = '404';
      const unk = await labEvent('LabResultReleased', { reportId: 'rep_c6', orderId: row.partnerOrderId!, labId: 'lab_1', patientRef: 'sub_amira', reportVersion: 1, signedAt: NOW(), secureLink: 'https://lab.example.test/r/c6', channels: ['KIORLY_VAULT'] }, 'pev_c6_same');
      expect(unk.status).toBe(200);
      // external doctor
      c.kiorly.labEventMode = undefined; c.kiorly.labDocEvents = [];
      await c.prisma.labOrder.update({ where: { id: row.labOrderId! }, data: { issuerKind: 'EXTERNAL_DOCTOR' } });
      await labEvent('LabOrderStatusChanged', { orderId: row.partnerOrderId!, orderNumber: 'TL-9', source: 'KIORLY_BOOKING', sourceRef: row.id, previousStatus: 'AWAITING_COLLECTION', nextStatus: 'COLLECTED' });
      expect(c.kiorly.labDocEvents).toHaveLength(0);
    });
  });
});
