import { AdapterError, OPERATIONS, type CallContext, type Handoff, type OperationMap, type Quote, type RequestAck, type StatusView, type VerticalAdapter } from '../provider-sites/provider-sites-public';
import { createHash } from 'node:crypto';
import { RadiologySiteError, type DeviceClass } from './radiology-site-core';
import type { RadiologySiteStore } from './radiology-site.ports';
import { RadiologySiteService, type RadiologyStatus } from './radiology-site.service';

/** All eleven operations are declared. REQUEST needs QUOTE (contract rule); documents ride on FULFILLMENT steps; staff actions are NOT public operations (they live on RadiologySiteService). */
const SUPPORTED = Object.fromEntries(OPERATIONS.map((op) => [op, { support: 'SUPPORTED' as const }])) as OperationMap;
export const RADIOLOGY_FULFILLMENT_STEPS = ['SUBMIT_DOCUMENT', 'SHARE_REPORT', 'REVOKE_SHARE'] as const;

/** Maps domain errors to the gateway's AdapterError; the domain code travels in `detail.code` so the page can say the right thing. */
async function mapped<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (e) {
    if (e instanceof AdapterError) throw e;
    if (e instanceof RadiologySiteError) throw new AdapterError(e.code === 'SCOPE_MISMATCH' ? 'SCOPE_MISMATCH' : 'ADAPTER_FAILED', e.message, { code: e.code, ...(e.detail ?? {}) });
    throw e;
  }
}
export type RadiologyStatusView = StatusView & RadiologyStatus;
const asView = (s: RadiologyStatus): RadiologyStatusView => s as unknown as RadiologyStatusView;

const stable = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Record<string, unknown>)[k]])) : x));
interface IdemRow { fingerprint: string; state: 'RUNNING' | 'DONE' | 'FAILED'; result: unknown }

export class RadiologyAdapter implements VerticalAdapter {
  readonly product = 'RADIOLOGY' as const; readonly contractVersion = 'v1' as const; readonly operations: OperationMap = SUPPORTED;
  constructor(private readonly svc: RadiologySiteService, private readonly store: RadiologySiteStore) {}
  /**
   * Durable idempotency (the gateway's own store is in memory and per instance): the first caller claims the key in the database, a replay with the same input returns the stored
   * result, the same key with different input is refused, a call still running answers IN_PROGRESS, and a failed call can be retried with the same key.
   */
  private async once<T>(ctx: CallContext, op: string, input: unknown, run: () => Promise<T>): Promise<T> {
    if (!ctx.idempotencyKey) throw new AdapterError('IDEMPOTENCY_KEY_REQUIRED', `${op} needs an idempotency key`);
    const key = `${op}|${ctx.idempotencyKey}`; const fp = createHash('sha256').update(`${op}|${stable(input)}`).digest('hex');
    const claim: IdemRow = { fingerprint: fp, state: 'RUNNING', result: null };
    if (!(await this.store.create('IDEM', ctx.siteId, key, claim))) {
      const cur = await this.store.read<IdemRow>('IDEM', ctx.siteId, key);
      if (!cur) throw new AdapterError('ADAPTER_FAILED', 'try again', { code: 'IN_PROGRESS' });
      if (cur.data.fingerprint !== fp) throw new AdapterError('IDEMPOTENCY_MISMATCH', 'key reused with different input');
      if (cur.data.state === 'DONE') return cur.data.result as T;
      if (cur.data.state === 'RUNNING' || !(await this.store.update('IDEM', ctx.siteId, key, claim, cur.version))) throw new AdapterError('ADAPTER_FAILED', 'the first call is still running', { code: 'IN_PROGRESS' });
    }
    try {
      const result = await run();
      const row = await this.store.read<IdemRow>('IDEM', ctx.siteId, key);
      if (row) await this.store.update('IDEM', ctx.siteId, key, { fingerprint: fp, state: 'DONE', result } satisfies IdemRow, row.version);
      return result;
    } catch (e) {
      const row = await this.store.read<IdemRow>('IDEM', ctx.siteId, key);
      if (row) await this.store.update('IDEM', ctx.siteId, key, { fingerprint: fp, state: 'FAILED', result: null } satisfies IdemRow, row.version);
      throw e;
    }
  }
  catalog = (ctx: CallContext, q: { search?: string; category?: string; cursor?: string }) => mapped(() => this.svc.catalog(ctx, q));
  serviceDetail = (ctx: CallContext, ref: string) => mapped(() => this.svc.serviceDetail(ctx, ref));
  resources = (ctx: CallContext, q: { serviceRef: string; from: string; to: string; branchId?: string }) => mapped(() => this.svc.resources(ctx, q));
  quote = (ctx: CallContext, i: { serviceRefs: string[]; resourceRef?: string; payer?: string; branchId?: string }): Promise<Quote> => mapped(() => this.svc.quote(ctx, i));
  request = (ctx: CallContext, i: { quoteId: string; contact?: Record<string, string>; payload?: Record<string, unknown> }): Promise<RequestAck> => mapped(() => this.once(ctx, 'REQUEST', i, () => this.svc.request(ctx, i)));
  confirm = (ctx: CallContext, i: { requestId: string }): Promise<RequestAck> => mapped(() => this.once(ctx, 'CONFIRM', i, () => this.svc.confirm(ctx, i)));
  status = (ctx: CallContext, requestId: string): Promise<RadiologyStatusView | null> => mapped(async () => { const s = await this.svc.status(ctx, requestId); return s ? asView(s) : null; });
  cancel = (ctx: CallContext, i: { requestId: string; reason?: string }): Promise<RadiologyStatusView> => mapped(() => this.once(ctx, 'CANCEL', i, async () => asView(await this.svc.cancel(ctx, i))));
  /** Steps: SUBMIT_DOCUMENT (secure referral / insurance upload), SHARE_REPORT and REVOKE_SHARE (patient-authorised sharing). */
  fulfillment = (ctx: CallContext, i: { requestId: string; step: string; [k: string]: unknown }): Promise<RadiologyStatusView> => mapped(() => this.once(ctx, 'FULFILLMENT', i, async () => {
    if (i.step === 'SUBMIT_DOCUMENT') return asView(await this.svc.submitDocument(ctx, { requestId: i.requestId, document: i.document as { kind: unknown; mime: unknown; contentBase64: unknown } }));
    if (i.step === 'SHARE_REPORT') { const g = await this.svc.shareReport(ctx, { requestId: i.requestId, audience: i.audience as 'REFERRER', expiresInHours: i.expiresInHours as number }); return { ...asView((await this.svc.status(ctx, i.requestId))!), share: g } as RadiologyStatusView; }
    if (i.step === 'REVOKE_SHARE') { await this.svc.revokeShare(ctx, { requestId: i.requestId, shareId: String(i.shareId) }); return asView((await this.svc.status(ctx, i.requestId))!); }
    throw new AdapterError('ADAPTER_FAILED', 'unknown step', { code: 'STEP_UNKNOWN', steps: RADIOLOGY_FULFILLMENT_STEPS });
  }));
  paymentReference = (ctx: CallContext, i: { requestId: string }) => mapped(() => this.once(ctx, 'PAYMENT_REFERENCE', i, () => this.svc.paymentReference(ctx, i)));
  portalHandoff = (ctx: CallContext, i: { requestId?: string; device?: DeviceClass }): Promise<Handoff> => mapped(() => this.svc.portalHandoff(ctx, i));
}
