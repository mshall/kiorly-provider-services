import { AdapterError, OPERATIONS, type CallContext, type Handoff, type OperationMap, type StatusView, type VerticalAdapter } from '../provider-sites/provider-sites-public';
import { NursingSiteError, FULFILLMENT_STEPS, type NursingSiteService } from './nursing-site.service';

/**
 * Declared support of the Nursing adapter (contract v1). Every operation is supported; nothing is faked.
 *  - REQUEST creates a REQUESTED visit (state RECEIVED). Assignment, acceptance and replacement are staff actions on the service, never the patient's.
 *  - CONFIRM is the requester accepting a schedule a nurse has already accepted; it is refused before that.
 *  - FULFILLMENT is a patient-side step only (cancel or move one visit, feedback). Visit states (started, completed, missed) are set by the nursing team.
 */
export const NURSING_OPERATIONS: OperationMap = Object.fromEntries(OPERATIONS.map((op) => [op, { support: 'SUPPORTED' }])) as OperationMap;

/** Errors become typed contract errors with a stable `detail.code`; unknown failures stay ADAPTER_FAILED without leaking internals. */
function wrap<T>(fn: () => Promise<T>): Promise<T> {
  return fn().catch((e) => {
    if (e instanceof AdapterError) throw e;
    if (e instanceof NursingSiteError) {
      if (e.code === 'IDEMPOTENCY_MISMATCH') throw new AdapterError('IDEMPOTENCY_MISMATCH', e.message);
      throw new AdapterError('ADAPTER_FAILED', e.message, { code: e.code, ...(e.detail ?? {}) });
    }
    throw e;
  });
}

export class NursingSiteAdapter implements VerticalAdapter {
  readonly product = 'NURSING' as const;
  readonly contractVersion = 'v1' as const;
  readonly operations: OperationMap = NURSING_OPERATIONS;
  constructor(private readonly svc: NursingSiteService) {}

  catalog = (ctx: CallContext, q: { search?: string; category?: string; cursor?: string }) => wrap(() => this.svc.catalog(ctx, q));
  serviceDetail = (ctx: CallContext, ref: string) => wrap(() => this.svc.serviceDetail(ctx, ref));
  /** `district` rides on the query object: the approximate area is asked first, before any availability is shown. */
  resources = (ctx: CallContext, q: { serviceRef: string; from: string; to: string }) => wrap(() => this.svc.resources(ctx, q as { serviceRef: string; from: string; to: string; district?: string }));
  quote = (ctx: CallContext, input: { serviceRefs: string[]; resourceRef?: string }) => wrap(() => this.svc.quote(ctx, input as Parameters<NursingSiteService['quote']>[1]));
  request = (ctx: CallContext, input: { quoteId: string; contact?: Record<string, string>; payload?: Record<string, unknown> }) => wrap(() => this.svc.request(ctx, input));
  confirm = (ctx: CallContext, input: { requestId: string }) => wrap(() => this.svc.confirm(ctx, input));
  status = (ctx: CallContext, requestId: string): Promise<StatusView | null> => wrap(() => this.svc.status(ctx, requestId));
  cancel = (ctx: CallContext, input: { requestId: string; reason?: string }): Promise<StatusView> => wrap(() => this.svc.cancel(ctx, input));
  /** Steps: CANCEL_VISIT, RESCHEDULE_VISIT (needs a new window) and FEEDBACK (score and closed tags). The extra fields ride on the input object. */
  fulfillment = (ctx: CallContext, input: { requestId: string; step: string }): Promise<StatusView> => wrap(() => {
    if (!(FULFILLMENT_STEPS as readonly string[]).includes(input.step)) throw new NursingSiteError('STEP_UNKNOWN', 'Unknown step', { allowed: FULFILLMENT_STEPS });
    return this.svc.fulfillment(ctx, input as Parameters<NursingSiteService['fulfillment']>[1]);
  });
  paymentReference = (ctx: CallContext, input: { requestId: string }) => wrap(() => this.svc.paymentReference(ctx, input));
  portalHandoff = (ctx: CallContext, input: { requestId?: string }): Promise<Handoff> => wrap(() => this.svc.portalHandoff(ctx, input));
}
