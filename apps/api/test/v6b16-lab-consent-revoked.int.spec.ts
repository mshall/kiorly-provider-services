import { createHash } from 'node:crypto';
import { createCtx, futureSlot, TestCtx } from './harness';
import { FakePartner } from './fake-partner';
import { OutboxService } from '@kiorly/platform/outbox/outbox-public';

const NOW = () => new Date().toISOString();
const CLINIC = 'cl_1';
const TESTS = [{ code: 'CBC', nameEn: 'Complete blood count', loincNum: '58410-2', specimenType: 'blood' }];
const BASE = [{ labId: 'lab_1', labName: 'Nile Lab', code: 'CBC', name: 'Complete blood count', priceMinor: 15000, sampleType: 'blood', homeCollection: true }];

/** V6 B16: the Clinic withdraws RECORD_SHARE_LAB_RESULTS after its order reached Passport. The order must stop: not bookable, not sent, and a lab that already holds it is told. Fake Lab and fake Clinic; synthetic data. */
describe('V6 B16: Clinic consent withdrawal stops a relayed lab order', () => {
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

  const revoke = async (patientId = 'pat_clinic_7', purposeCode = 'RECORD_SHARE_LAB_RESULTS') => {
    const consentId = 'cns_b16';
    const r = await c.webhook('PatientConsentRevoked', { patientId, consentId, purposeCode, eventVersion: 1, tenantId: 'ten_1', correlationId: '6f1c2a5e-6c0a-4f39-9a53-0c6b2a1d9b10', aggregateType: 'PatientConsent', aggregateId: consentId }, { aggregateId: consentId, aggregateType: 'PatientConsent' });
    expect([200, 201]).toContain(r.status);
  };
  const status = async (id: string) => (await c.prisma.labOrder.findFirstOrThrow({ where: { labOrderId: id } })).status;

  it('an order not yet booked is cancelled and cannot be booked; nothing reaches the lab', async () => {
    await enable(); await link();
    await clinicEvent('LabOrderIssued', issuedData('lo_w1'), 'lo_w1');
    await revoke();
    expect(await status('lo_w1')).toBe('CANCELLED');
    const o = await c.prisma.labOrder.findFirstOrThrow({ where: { labOrderId: 'lo_w1' } });
    const slot = futureSlot(30); lab.slots = [slot];
    const b = await c.http().post('/api/v1/lab/bookings').set(auth).send({ labId: 'lab_1', testCodes: ['CBC'], collectionType: 'HOME', slot, address: { line1: '1 Nile St' }, labOrderId: o.id }).expect(409);
    expect(b.body.code).toBe('LAB_ORDER_NOT_ACTIVE');
    expect(lab.labOrderEvents).toHaveLength(0);
  });

  it('a lab that already holds the order is told it is cancelled', async () => {
    await enable(); await link();
    await clinicEvent('LabOrderIssued', issuedData('lo_w2'), 'lo_w2');
    await bookClinicOrder('lo_w2');
    await revoke();
    expect(await status('lo_w2')).toBe('CANCELLED');
    expect(lab.labOrderEvents.map((e) => e.type)).toEqual(['LabOrderIssued', 'LabOrderCancelled']);
  });

  it('another purpose, or another patient, cancels nothing', async () => {
    await enable(); await link();
    await clinicEvent('LabOrderIssued', issuedData('lo_w3'), 'lo_w3');
    await revoke('pat_clinic_7', 'RECORD_SHARE_PRESCRIPTIONS');
    await revoke('pat_somebody_else');
    expect(await status('lo_w3')).toBe('ISSUED');
  });
});
