import { contractId, forClinic, issuedDataFor, reportsBackToClinic, rootOf } from './lab-order-relay.core';

describe('lab order relay core', () => {
  const o = { labOrderId: 'kx_lord_abc123', version: 2, sub: 'sub_1', issuerKind: 'KIORLY_TELEMEDICINE', clinicId: 'clinic_1', priority: 'ROUTINE', collectionType: 'EITHER', tests: [{ code: 'GLU', nameEn: 'Glucose', loincNum: '2345-7' }], prescriber: { id: 'dr_1', licenceNo: 'L-1', licenceVerified: true, name: 'Dr S', profession: 'PHYSICIAN' }, digestSha256: 'a'.repeat(64), trustLevel: 'PLATFORM_ATTESTED', validUntil: new Date('2027-01-31T00:00:00Z'), issuedAt: new Date('2027-01-01T00:00:00Z') };
  it('contract ids follow the version convention', () => {
    expect(contractId('lo_1', 1)).toBe('lo_1'); expect(contractId('lo_1', 3)).toBe('lo_1:v3');
    expect(rootOf('lo_1:v3')).toBe('lo_1'); expect(rootOf('lo_1')).toBe('lo_1');
  });
  it('issued data for a Kiorly-issued order validates against the contract and keeps the verified prescriber', () => {
    const { validateEvent } = require('@kiorly/contracts');
    const d = issuedDataFor(o, 'kxlo1.token');
    expect(d.labOrderId).toBe('kx_lord_abc123:v2');
    expect(d.patientRef).toBe('sub_1');
    const env = { eventId: 'e1', type: 'LabOrderIssued', aggregateType: 'LabOrderDocument', aggregateId: 'kx_lord_abc123', target: 'LAB', occurredAt: '2027-01-01T00:00:00.000Z', data: d };
    const v = validateEvent('LabOrderIssued', env);
    expect(v.valid).toBe(true);
    expect((d.prescriber as any).licenceVerified).toBe(true);
  });
  it('an unverified prescriber is never upgraded', () => {
    const d = issuedDataFor({ ...o, prescriber: { id: 'dr', licenceNo: 'L', licenceVerified: false } }, 't');
    expect((d.prescriber as any).licenceVerified).toBe(false);
    expect((issuedDataFor({ ...o, prescriber: {} }, 't').prescriber as any).licenceVerified).toBe(false);
  });
  it('events for the Clinic carry its order id and never the Kiorly subject', () => {
    const s = forClinic('LabOrderStatusChanged', { orderId: 'lord_9', orderNumber: 'N1', source: 'KIORLY_BOOKING', sourceRef: 'kx_lb_1', patientRef: 'sub_1', previousStatus: 'DRAFT', nextStatus: 'COLLECTED' }, { labOrderId: 'lo_clinic_1', clinicId: 'clinic_1' }, null);
    expect(s.sourceRef).toBe('lo_clinic_1'); expect(s.labOrderId).toBe('lo_clinic_1'); expect(s.source).toBe('KIORLY_CLINIC');
    expect('patientRef' in s).toBe(false); expect(JSON.stringify(s)).not.toContain('sub_1');
    const r = forClinic('LabResultReleased', { reportId: 'r1', orderId: 'lord_9', patientRef: 'sub_1', reportVersion: 1 }, { labOrderId: 'lo_clinic_1', clinicId: 'clinic_1' }, 'pat_clinic_7');
    expect(r.patientRef).toBe('pat_clinic_7'); expect(r.clinicId).toBe('clinic_1');
  });
  it('only Clinic-issued and Clinic-telemedicine orders report back; an external doctor never reaches a Clinic', () => {
    expect(reportsBackToClinic('KIORLY_CLINIC')).toBe(true); expect(reportsBackToClinic('KIORLY_TELEMEDICINE')).toBe(true); expect(reportsBackToClinic('EXTERNAL_DOCTOR')).toBe(false);
  });
});
