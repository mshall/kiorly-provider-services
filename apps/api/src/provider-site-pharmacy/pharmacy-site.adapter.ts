import { AdapterError, OPERATIONS, type CallContext, type Handoff, type OperationMap, type StatusView, type VerticalAdapter } from '../provider-sites/provider-sites-public';
import { PharmacySiteError, type PharmacySiteService, type QuoteInput } from './pharmacy-site.service';

/**
 * Declared support of the Pharmacy adapter (contract v1). Nothing is faked: what the pharmacy system cannot do yet is refused with a stable code, never answered with a pretend success.
 *  - FULFILLMENT carries the patient's own steps: answering a clarification, confirming or declining an approved alternative, accepting a revised quote, asking for a new delivery attempt, claiming a receipt.
 *    Preparing, handing over and dispensing are done by pharmacy staff and the cashier in the pharmacy system; the site only shows them.
 *  - CONFIRM is UNSUPPORTED: a pharmacy order is confirmed by the pharmacist, never by the patient or the site.
 */
export const PHARMACY_OPERATIONS: OperationMap = {
  ...(Object.fromEntries(OPERATIONS.map((op) => [op, { support: 'SUPPORTED' }])) as OperationMap),
  CONFIRM: { support: 'UNSUPPORTED', reason: 'A pharmacy order is accepted by the pharmacist; the patient cannot confirm it' },
};
export const FULFILLMENT_STEPS = ['ANSWER_CLARIFICATION', 'CONFIRM_ALTERNATIVE', 'DECLINE_ALTERNATIVE', 'ACCEPT_REVISED_QUOTE', 'DECLINE_REVISED_QUOTE', 'REDELIVER', 'CLAIM_RECEIPT'] as const;

function wrap<T>(fn: () => Promise<T>): Promise<T> {
  return fn().catch((e) => {
    if (e instanceof AdapterError) throw e;
    if (e instanceof PharmacySiteError) {
      if (e.code === 'IDEMPOTENCY_MISMATCH') throw new AdapterError('IDEMPOTENCY_MISMATCH', e.message);
      if (e.code === 'UNSUPPORTED') throw new AdapterError('UNSUPPORTED', e.message, { code: e.code });
      throw new AdapterError('ADAPTER_FAILED', e.message, { code: e.code, ...(e.detail ?? {}) });
    }
    throw e;
  });
}

export class PharmacySiteAdapter implements VerticalAdapter {
  readonly product = 'PHARMACY' as const;
  readonly contractVersion = 'v1' as const;
  readonly operations: OperationMap = PHARMACY_OPERATIONS;
  constructor(private readonly svc: PharmacySiteService) {}

  catalog = (ctx: CallContext, q: { search?: string; category?: string; cursor?: string }) => wrap(() => this.svc.catalog(ctx, q));
  serviceDetail = (ctx: CallContext, ref: string) => wrap(() => this.svc.serviceDetail(ctx, ref));
  resources = (ctx: CallContext, q: { serviceRef: string; from: string; to: string }) => wrap(() => this.svc.resources(ctx, q));
  quote = (ctx: CallContext, input: { serviceRefs: string[]; resourceRef?: string }) => wrap(() => this.svc.quote(ctx, input as QuoteInput));
  request = (ctx: CallContext, input: { quoteId: string; contact?: Record<string, string>; payload?: Record<string, unknown> }) => wrap(() => this.svc.request(ctx, input));
  status = (ctx: CallContext, requestId: string): Promise<StatusView | null> => wrap(() => this.svc.status(ctx, requestId));
  cancel = (ctx: CallContext, input: { requestId: string; reason?: string }): Promise<StatusView> => wrap(() => this.svc.cancel(ctx, input));
  fulfillment = (ctx: CallContext, input: { requestId: string; step: string }): Promise<StatusView> => wrap(() => {
    const x = input as { requestId: string; step: string; payload?: Record<string, unknown> };
    return this.svc.step(ctx, x);
  });
  paymentReference = (ctx: CallContext, input: { requestId: string }) => wrap(() => this.svc.paymentReference(ctx, input));
  portalHandoff = (ctx: CallContext, input: { requestId?: string }): Promise<Handoff> => wrap(() => this.svc.portalHandoff(ctx, input));
}
