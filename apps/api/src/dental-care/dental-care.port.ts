/**
 * Port to Kiorly Dental (the patient-app plane of the Dental API). Kiorly proves who the patient is (Kiorly Passport session); Kiorly Dental proves that the
 * account is linked to that patient record and returns only what a patient may see. The adapter is a MOCK until the service credential is issued (R-P0-10).
 */
export const DENTAL_CARE_PORT = Symbol('DENTAL_CARE_PORT');
export interface DentalPlanView { id: string; version: number; state: string; phases: { phase: number; items: { id: string; procedureCode: string; tooth?: number; surfaces?: string[]; status: string; sessionsPlanned: number; sessionsDone: number; priceMinor: number | null }[] }[]; totalMinor: number | null; currency: string }
export interface DentalHome { clinic: { id: string; name: string }; plans: DentalPlanView[]; appointments: { id: string; start: string; end: string; state: string; reason: string }[]; recalls: { id: string; kind: string; dueOn: string }[] }
export class DentalPortError extends Error { constructor(readonly code: string, message: string, readonly transient = false, readonly status?: number, readonly details?: Record<string, unknown>) { super(message); } }

/** Kiorly Pay on Kiorly Dental invoices (WS5): Dental's own patient shapes, passed through unchanged (kiorly-radiology apps/dental-api online-payments.ts). */
export interface DentalPayRefund { refundId: string; amountMinor: number; status: string; createdAt: string }
export interface DentalPayment { intentId: string; invoiceId: string; purpose: string; model: string; amountMinor: number; currency: string; status: string; capturedMinor: number; refundedMinor: number; payUrl: string | null; createdAt: string; refunds: DentalPayRefund[] }
export interface DentalInvoice { invoiceId: string; number: string; planId: string | null; currency: string; issuedAt: string | null; totalMinor: number; paidMinor: number; balanceMinor: number; startedMinor: number; payableMinor: number; instalments: DentalPayment[] }
export interface DentalPaymentStart { method: string; amountMinor?: number; channel?: 'web' | 'ios' | 'android'; returnUrl?: string }
export interface DentalPaymentStarted { intentId: string; invoiceId: string; purpose: string; amountMinor: number; currency: string; status: string; nextAction: Record<string, unknown> | null }
export interface DentalCarePort {
  /** Redeems a one-time code. Returns the patient reference and the clinic name, or throws DentalPortError('LINK_CODE_INVALID'). */
  redeem(orgRef: string, code: string, userRef: string, key: string): Promise<{ patientRef: string; clinicName: string }>;
  home(orgRef: string, patientRef: string, userRef: string): Promise<DentalHome>;
  requestAppointment(orgRef: string, patientRef: string, userRef: string, note: string | undefined, key: string): Promise<{ duplicate: boolean }>;
  revoke(orgRef: string, patientRef: string, userRef: string, key: string): Promise<void>;
  /** WS5: the patient's open invoices with what can still be paid online (behind Dental's dental.kiorly_pay for the practice). */
  invoices(orgRef: string, patientRef: string, userRef: string): Promise<{ invoices: DentalInvoice[] }>;
  /** WS5: start a payment on one invoice (whole payable balance or amountMinor); idempotent on the key; the invoice moves only on Dental's signed Kiorly Pay callback. */
  startPayment(orgRef: string, patientRef: string, userRef: string, invoiceId: string, body: DentalPaymentStart, key: string): Promise<DentalPaymentStarted>;
  payments(orgRef: string, patientRef: string, userRef: string): Promise<{ payments: DentalPayment[] }>;
  payment(orgRef: string, patientRef: string, userRef: string, intentId: string): Promise<DentalPayment>;
  refunds(orgRef: string, patientRef: string, userRef: string): Promise<{ refunds: (DentalPayRefund & { intentId: string; invoiceId: string; currency: string })[] }>;
}
