import { AdapterError, OPERATIONS, type CallContext, type Handoff, type OperationMap, type StatusView, type VerticalAdapter } from '../provider-sites/provider-sites-public';
import type { HomeAddress } from './lab-site-core';
import { LabSiteError, type LabSiteService } from './lab-site.service';

/**
 * Declared support of the Laboratory adapter (contract v1). Nothing is faked; what the lab system does on its own is declared with the reason.
 *  - CONFIRM: the laboratory confirms an order itself after payment (request CONFIRMED comes from the lab system), so the patient has no confirm step.
 *  - FULFILLMENT: collection, transport, receipt, rejection and release are performed by the laboratory; the patient's own actions are pay and cancel.
 *  - REQUEST carries two intents: an order (`quoteId`) or a service request to be reviewed (`payload.serviceRequest`). Both answer with a typed ack.
 */
export const LAB_OPERATIONS: OperationMap = {
  ...(Object.fromEntries(OPERATIONS.map((op) => [op, { support: 'SUPPORTED' }])) as OperationMap),
  CONFIRM: { support: 'UNSUPPORTED', reason: 'The laboratory confirms the order after payment; there is no separate patient confirmation step' },
  FULFILLMENT: { support: 'UNSUPPORTED', reason: 'Collection, transport, receipt, rejection and release are performed by the laboratory; the patient can pay or cancel' },
};

/** Errors become typed contract errors with a stable `detail.code`; unknown failures stay ADAPTER_FAILED without leaking internals. */
function wrap<T>(fn: () => Promise<T>): Promise<T> {
  return fn().catch((e) => {
    if (e instanceof AdapterError) throw e;
    if (e instanceof LabSiteError) {
      if (e.code === 'IDEMPOTENCY_MISMATCH') throw new AdapterError('IDEMPOTENCY_MISMATCH', e.message);
      throw new AdapterError('ADAPTER_FAILED', e.message, { code: e.code, ...(e.detail ?? {}) });
    }
    const code = (e as { code?: unknown } | null)?.code;
    // Errors of the lab and booking systems (ApiError) carry their own stable code; pass the code through, never the internals.
    if (typeof code === 'string') {
      const body = typeof (e as { getResponse?: unknown }).getResponse === 'function' ? ((e as { getResponse(): unknown }).getResponse() as Record<string, unknown>) : {};
      const { code: _c, message: _m, ...extra } = body ?? {};
      throw new AdapterError('ADAPTER_FAILED', (e as Error).message, { code, ...extra });
    }
    throw e;
  });
}

export class LabSiteAdapter implements VerticalAdapter {
  readonly product = 'LAB' as const;
  readonly contractVersion = 'v1' as const;
  readonly operations: OperationMap = LAB_OPERATIONS;
  constructor(private readonly svc: LabSiteService) {}

  catalog = (ctx: CallContext, q: { search?: string; category?: string; cursor?: string }) => wrap(() => this.svc.catalog(ctx, q));
  serviceDetail = (ctx: CallContext, ref: string) => wrap(() => this.svc.serviceDetail(ctx, ref));
  /** `collectionType` (HOME or WALK_IN) rides on the query object. */
  resources = (ctx: CallContext, q: { serviceRef: string; from: string; to: string }) => wrap(() => this.svc.resources(ctx, q as { serviceRef: string; from: string; to: string; collectionType?: string }));
  /** A home collection address rides on the input object as `address`; it is checked against the lab's service area and bound to the quote. */
  quote = (ctx: CallContext, input: { serviceRefs: string[]; resourceRef?: string }) => wrap(() => this.svc.quote(ctx, input as { serviceRefs: string[]; resourceRef?: string; address?: HomeAddress }));
  request = (ctx: CallContext, input: { quoteId: string; contact?: Record<string, string>; payload?: Record<string, unknown> }) => wrap(() => this.svc.request(ctx, input));
  status = (ctx: CallContext, requestId: string): Promise<StatusView | null> => wrap(() => this.svc.status(ctx, requestId));
  cancel = (ctx: CallContext, input: { requestId: string; reason?: string }): Promise<StatusView> => wrap(() => this.svc.cancel(ctx, input));
  paymentReference = (ctx: CallContext, input: { requestId: string }) => wrap(() => this.svc.paymentReference(ctx, input));
  portalHandoff = (ctx: CallContext, input: { requestId?: string }): Promise<Handoff> => wrap(() => this.svc.portalHandoff(ctx, input));
}
