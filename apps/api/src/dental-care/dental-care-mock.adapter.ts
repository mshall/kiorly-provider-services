import { Injectable } from '@nestjs/common';
import { DentalCarePort, DentalHome, DentalInvoice, DentalPayment, DentalPaymentStart, DentalPaymentStarted, DentalPortError } from './dental-care.port';

/** Deterministic mock: the code `DENTAL-OK` links to patient `mock-patient`; any other code is refused. Used until the real adapter is approved (R-P0-10). */
@Injectable()
export class MockDentalCareAdapter implements DentalCarePort {
  readonly links = new Set<string>(); readonly requests: string[] = []; down = false;
  /** WS5 (SYNTHETIC): Kiorly Pay on the mock practice's invoices. One open invoice (1,100 EGP, 300 paid); a payment is created REQUIRES_ACTION with a redirect and moves only when a test sets it. */
  payOff = false; readonly pays: DentalPayment[] = []; readonly started = new Map<string, DentalPaymentStarted>();
  private static readonly METHODS = ['card', 'wallet', 'cash_reference', 'bank_transfer', 'qr', 'bnpl'];
  private check() { if (this.down) throw new DentalPortError('UNREACHABLE', 'dental clinic unreachable', true); }
  async redeem(orgRef: string, code: string, userRef: string) { this.check(); if (code.toUpperCase() !== 'DENTAL-OK') throw new DentalPortError('LINK_CODE_INVALID', 'the code is wrong, expired or already used'); this.links.add(`${orgRef}|mock-patient|${userRef}`); return { patientRef: 'mock-patient', clinicName: 'Nile Smile Dental (mock)' }; }
  async home(orgRef: string, patientRef: string, userRef: string): Promise<DentalHome> {
    this.check(); if (!this.links.has(`${orgRef}|${patientRef}|${userRef}`)) throw new DentalPortError('NOT_LINKED', 'not linked');
    return { clinic: { id: orgRef, name: 'Nile Smile Dental (mock)' }, plans: [{ id: 'plan-mock', version: 1, state: 'PRESENTED', currency: 'EGP', totalMinor: 110000, phases: [{ phase: 1, items: [{ id: 'i1', procedureCode: 'KD-EXAM', status: 'PLANNED', sessionsPlanned: 1, sessionsDone: 0, priceMinor: 30000 }, { id: 'i2', procedureCode: 'KD-FILL-COMP', tooth: 16, surfaces: ['O'], status: 'PLANNED', sessionsPlanned: 1, sessionsDone: 0, priceMinor: 80000 }] }] }], appointments: [{ id: 'ap-mock', start: '2027-03-01T09:00:00.000Z', end: '2027-03-01T09:30:00.000Z', state: 'BOOKED', reason: 'Check-up' }], recalls: [{ id: 'rc-mock', kind: 'CHECKUP', dueOn: '2027-06-01' }] };
  }
  async requestAppointment(orgRef: string, patientRef: string, userRef: string, _note: string | undefined, key: string) { this.check(); if (!this.links.has(`${orgRef}|${patientRef}|${userRef}`)) throw new DentalPortError('NOT_LINKED', 'not linked'); const dup = this.requests.length > 0; this.requests.push(key); return { duplicate: dup }; }
  async revoke(orgRef: string, patientRef: string, userRef: string) { this.links.delete(`${orgRef}|${patientRef}|${userRef}`); }

  private linked(orgRef: string, patientRef: string, userRef: string) { this.check(); if (!this.links.has(`${orgRef}|${patientRef}|${userRef}`)) throw new DentalPortError('NOT_LINKED', 'not linked'); }
  private payGate() { if (this.payOff) throw new DentalPortError('FEATURE_DISABLED', 'dental.kiorly_pay is off for this organisation', false, 403, { key: 'dental.kiorly_pay' }); }
  private invoice(): DentalInvoice {
    const total = 110000, paid = 30000, mine = this.pays.filter((p) => p.invoiceId === 'inv-mock-1');
    const captured = mine.reduce((a, p) => a + p.capturedMinor - p.refundedMinor, 0);
    const started = mine.filter((p) => !['SUCCEEDED', 'FAILED', 'CANCELED', 'REFUNDED', 'PARTIALLY_REFUNDED'].includes(p.status)).reduce((a, p) => a + (p.amountMinor - p.capturedMinor), 0);
    const balance = total - paid - captured;
    return { invoiceId: 'inv-mock-1', number: 'NSD-2027-0001', planId: 'plan-mock', currency: 'EGP', issuedAt: '2027-02-01T10:00:00.000Z', totalMinor: total, paidMinor: paid + captured, balanceMinor: balance, startedMinor: started, payableMinor: Math.max(0, balance - started), instalments: mine };
  }
  async invoices(orgRef: string, patientRef: string, userRef: string) { this.linked(orgRef, patientRef, userRef); this.payGate(); const i = this.invoice(); return { invoices: i.balanceMinor > 0 ? [i] : [] }; }
  async startPayment(orgRef: string, patientRef: string, userRef: string, invoiceId: string, b: DentalPaymentStart, key: string): Promise<DentalPaymentStarted> {
    this.linked(orgRef, patientRef, userRef); this.payGate();
    if (!key) throw new DentalPortError('IDEMPOTENCY_KEY_REQUIRED', 'writes need an Idempotency-Key', false, 400);
    const prior = this.started.get(`${userRef}:${key}`); if (prior) return prior;
    if (!MockDentalCareAdapter.METHODS.includes(b.method)) throw new DentalPortError('METHOD_NOT_ALLOWED', `method is one of ${MockDentalCareAdapter.METHODS.join(', ')}`, false, 400);
    if (invoiceId !== 'inv-mock-1') throw new DentalPortError('NOT_FOUND', 'Unknown invoice', false, 404);
    const inv = this.invoice(); if (inv.payableMinor <= 0) throw new DentalPortError('NOTHING_DUE', 'Nothing is due on this invoice', false, 409); const amount = b.amountMinor ?? inv.payableMinor;
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > inv.payableMinor) throw new DentalPortError('OVERPAYMENT', `amountMinor is 1..${inv.payableMinor}`, false, 409, { payableMinor: inv.payableMinor });
    const intentId = `pay_mockdental_${this.pays.length + 1}`;
    this.pays.push({ intentId, invoiceId, purpose: amount < inv.payableMinor ? 'PARTIAL' : 'FULL', model: 'STANDALONE', amountMinor: amount, currency: 'EGP', status: 'REQUIRES_ACTION', capturedMinor: 0, refundedMinor: 0, payUrl: `https://synthetic.invalid/dental/${intentId}`, createdAt: new Date().toISOString(), refunds: [] });
    const r: DentalPaymentStarted = { intentId, invoiceId, purpose: amount < inv.payableMinor ? 'PARTIAL' : 'FULL', amountMinor: amount, currency: 'EGP', status: 'REQUIRES_ACTION', nextAction: { type: 'redirect', url: `https://synthetic.invalid/dental/${intentId}` } };
    this.started.set(`${userRef}:${key}`, r); return r;
  }
  async payments(orgRef: string, patientRef: string, userRef: string) { this.linked(orgRef, patientRef, userRef); return { payments: [...this.pays].reverse() }; } // readable with the flag off (payments made stay serviceable)
  async payment(orgRef: string, patientRef: string, userRef: string, intentId: string) { this.linked(orgRef, patientRef, userRef); const p = this.pays.find((x) => x.intentId === intentId); if (!p) throw new DentalPortError('PAYMENT_NOT_FOUND', 'Unknown payment', false, 404); return p; }
  async refunds(orgRef: string, patientRef: string, userRef: string) { this.linked(orgRef, patientRef, userRef); return { refunds: this.pays.flatMap((p) => p.refunds.map((f) => ({ ...f, intentId: p.intentId, invoiceId: p.invoiceId, currency: p.currency }))) }; }
}
