import { AdapterError, OPERATIONS, type CallContext, type Handoff, type OperationMap, type StatusView, type VerticalAdapter } from '../provider-sites/provider-sites-public';
import { ClinicSiteError, type ClinicSiteService } from './clinic-site.service';

/**
 * Declared support of the Clinic adapter (contract v1). Nothing is faked: what the Clinic marketplace API cannot do is declared, with the reason.
 *  - FULFILLMENT is a patient-side step only (arrival notice, reschedule, branch transfer). Fulfillment states themselves (checked in, completed) are set by reception and the Clinic.
 */
export const CLINIC_OPERATIONS: OperationMap = Object.fromEntries(OPERATIONS.map((op) => [op, { support: 'SUPPORTED' }])) as OperationMap;

export const FULFILLMENT_STEPS = ['CHECK_IN', 'RESCHEDULE', 'TRANSFER'] as const;

/** Errors become typed contract errors with a stable `detail.code`; unknown failures stay ADAPTER_FAILED without leaking internals. */
function wrap<T>(fn: () => Promise<T>): Promise<T> {
  return fn().catch((e) => {
    if (e instanceof AdapterError) throw e;
    if (e instanceof ClinicSiteError) {
      if (e.code === 'IDEMPOTENCY_MISMATCH') throw new AdapterError('IDEMPOTENCY_MISMATCH', e.message);
      throw new AdapterError('ADAPTER_FAILED', e.message, { code: e.code, ...(e.detail ?? {}) });
    }
    const code = (e as { code?: unknown } | null)?.code;
    // Errors of the booking system (BookingService ApiError) carry their own stable code; pass the code through, never the internals.
    if (typeof code === 'string') {
      const body = typeof (e as { getResponse?: unknown }).getResponse === 'function' ? ((e as { getResponse(): unknown }).getResponse() as Record<string, unknown>) : {};
      const { code: _c, message: _m, ...extra } = body ?? {};
      throw new AdapterError('ADAPTER_FAILED', (e as Error).message, { code, ...extra });
    }
    throw e;
  });
}

export class ClinicSiteAdapter implements VerticalAdapter {
  readonly product = 'CLINIC' as const;
  readonly contractVersion = 'v1' as const;
  readonly operations: OperationMap = CLINIC_OPERATIONS;
  constructor(private readonly svc: ClinicSiteService) {}

  catalog = (ctx: CallContext, q: { search?: string; category?: string; cursor?: string }) => wrap(() => this.svc.catalog(ctx, q));
  serviceDetail = (ctx: CallContext, ref: string) => wrap(() => this.svc.serviceDetail(ctx, ref));
  resources = (ctx: CallContext, q: { serviceRef: string; from: string; to: string }) => wrap(() => this.svc.resources(ctx, q));
  quote = (ctx: CallContext, input: { serviceRefs: string[]; resourceRef?: string }) => wrap(() => this.svc.quote(ctx, input));
  request = (ctx: CallContext, input: { quoteId: string; contact?: Record<string, string>; payload?: Record<string, unknown> }) => wrap(() => this.svc.request(ctx, input, input.payload?.rebookOf && typeof input.payload.rebookOf === 'string' ? { rebookOf: input.payload.rebookOf } : {}));
  confirm = (ctx: CallContext, input: { requestId: string }) => wrap(() => this.svc.confirm(ctx, input));
  status = (ctx: CallContext, requestId: string): Promise<StatusView | null> => wrap(() => this.svc.status(ctx, requestId));
  cancel = (ctx: CallContext, input: { requestId: string; reason?: string }): Promise<StatusView> => wrap(() => this.svc.cancel(ctx, input));
  /** Steps: CHECK_IN (arrival notice), RESCHEDULE and TRANSFER (both need a `quoteId` from a fresh QUOTE; the extra field rides on the input object). */
  fulfillment = (ctx: CallContext, input: { requestId: string; step: string }): Promise<StatusView> => wrap(async () => {
    const x = input as { requestId: string; step: string; quoteId?: string; payload?: Record<string, unknown> };
    if (x.step === 'CHECK_IN') return this.svc.checkIn(ctx, x.requestId);
    if (x.step === 'RESCHEDULE') return this.svc.reschedule(ctx, { requestId: x.requestId, quoteId: String(x.quoteId ?? '') });
    if (x.step === 'TRANSFER') {
      const ack = await this.svc.transfer(ctx, { requestId: x.requestId, quoteId: String(x.quoteId ?? ''), ...(x.payload ? { payload: x.payload } : {}) });
      // The answer of a transfer is the status of the NEW request; the old one is cancelled with reason BRANCH_TRANSFER.
      return (await this.svc.status(ctx, ack.requestId))!;
    }
    throw new ClinicSiteError('STEP_UNKNOWN', 'Unknown step', { allowed: FULFILLMENT_STEPS });
  });
  paymentReference = (ctx: CallContext, input: { requestId: string }) => wrap(() => this.svc.paymentReference(ctx, input));
  portalHandoff = (ctx: CallContext, input: { requestId?: string }): Promise<Handoff> => wrap(() => this.svc.portalHandoff(ctx, input));
}
