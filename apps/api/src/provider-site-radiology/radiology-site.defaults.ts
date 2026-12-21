import { RadiologySiteError, type FinancialScope } from './radiology-site-core';
import type { PaymentReferencePort, ScannerPort, VaultPort } from './radiology-site.ports';

/** Safe defaults until the real components are bound. Each one fails closed and says so; none of them pretends to work. */
export class NotConfiguredVault implements VaultPort {
  async put(): Promise<{ storageRef: string }> { throw new RadiologySiteError('DOCUMENT_VAULT_NOT_CONFIGURED', 'secure document storage is not configured for this environment'); }
}
/** No scanner configured: every file stays PENDING, so staff can never open it. */
export class QuarantineOnlyScanner implements ScannerPort { async scan(): Promise<'PENDING'> { return 'PENDING'; } }
/** TEST payment reference: a mock provider reference, no card, no charge, no real money. The real hand-off goes through the existing Pay module when a payee scope is approved. */
export class MockPaymentReference implements PaymentReferencePort {
  constructor(private readonly now: () => Date = () => new Date()) {}
  async reference(r: { requestId: string; amountMinor: number; currency: string; financial: FinancialScope }) {
    if (r.amountMinor <= 0 || !r.financial.payeeRef) throw new RadiologySiteError('PAYMENT_NOT_REQUIRED', 'nothing to pay');
    return { reference: `mock-${r.requestId}`, expiresAt: new Date(this.now().getTime() + 30 * 60_000).toISOString(), provider: 'MOCK' };
  }
}
