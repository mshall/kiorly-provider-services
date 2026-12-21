import { AdapterError, OPERATIONS, type CallContext, type Handoff, type OperationMap, type StatusView, type VerticalAdapter } from '../provider-sites/provider-sites-public';
import { DentalBackendError } from './dental-site.ports';
import { DentalSiteError, type DentalSiteService } from './dental-site.service';

/**
 * Declared support of the Dental adapter (contract v1). Nothing is faked.
 *  - FULFILLMENT is UNSUPPORTED: a dental visit is performed and completed by the practice's staff; the site only reports the state (STATUS) and never drives it.
 *  - Treatment sessions are not bookable from the site (QUOTE refuses NOT_BOOKABLE_ONLINE): the practice schedules them from the authorised plan.
 */
export const DENTAL_OPERATIONS: OperationMap = {
  ...(Object.fromEntries(OPERATIONS.map((op) => [op, { support: 'SUPPORTED' }])) as OperationMap),
  FULFILLMENT: { support: 'UNSUPPORTED', reason: 'Dental visits are performed and completed by the practice; the site reports status only' },
};

/** Typed contract errors with a stable `detail.code`; unknown failures stay ADAPTER_FAILED without leaking internals. */
function wrap<T>(fn: () => Promise<T>): Promise<T> {
  return fn().catch((e) => {
    if (e instanceof AdapterError) throw e;
    if (e instanceof DentalSiteError) {
      if (e.code === 'IDEMPOTENCY_MISMATCH') throw new AdapterError('IDEMPOTENCY_MISMATCH', e.message);
      throw new AdapterError('ADAPTER_FAILED', e.message, { code: e.code, ...(e.detail ?? {}) });
    }
    if (e instanceof DentalBackendError) throw new AdapterError('ADAPTER_FAILED', e.message, { code: e.code === 'NOT_WIRED' ? 'PRACTICE_SYSTEM_NOT_WIRED' : e.code, ...(e.detail ?? {}) });
    throw e;
  });
}

export class DentalSiteAdapter implements VerticalAdapter {
  readonly product = 'DENTAL' as const;
  readonly contractVersion = 'v1' as const;
  readonly operations: OperationMap = DENTAL_OPERATIONS;
  constructor(private readonly svc: DentalSiteService) {}

  catalog = (ctx: CallContext, q: { search?: string; category?: string; cursor?: string }) => wrap(() => this.svc.catalog(ctx, q));
  serviceDetail = (ctx: CallContext, ref: string) => wrap(() => this.svc.serviceDetail(ctx, ref));
  resources = (ctx: CallContext, q: { serviceRef: string; from: string; to: string }) => wrap(() => this.svc.resources(ctx, q));
  quote = (ctx: CallContext, input: { serviceRefs: string[]; resourceRef?: string }) => wrap(() => this.svc.quote(ctx, input));
  request = (ctx: CallContext, input: { quoteId: string; contact?: Record<string, string>; payload?: Record<string, unknown> }) => wrap(() => this.svc.request(ctx, input));
  confirm = (ctx: CallContext, input: { requestId: string }) => wrap(() => this.svc.confirm(ctx, input));
  status = (ctx: CallContext, requestId: string): Promise<StatusView | null> => wrap(() => this.svc.status(ctx, requestId));
  cancel = (ctx: CallContext, input: { requestId: string; reason?: string }): Promise<StatusView> => wrap(() => this.svc.cancel(ctx, input));
  paymentReference = (ctx: CallContext, input: { requestId: string }) => wrap(() => this.svc.paymentReference(ctx, input));
  portalHandoff = (ctx: CallContext, input: { requestId?: string }): Promise<Handoff> => wrap(() => this.svc.portalHandoff(ctx, input));
}
