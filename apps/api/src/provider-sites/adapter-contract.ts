import { createHash } from 'node:crypto';
import type { ProductKey } from './site-model';

/**
 * V6-B vertical adapter contract (v1). One typed interface per product; the shared engine talks to products ONLY through it.
 * The product system owns live prices, stock, eligibility, appointments, orders, results and balances. The adapter returns them at request time; the engine never stores them.
 *
 * Rules the gateway enforces for every adapter call (so lanes V6-C..I cannot forget them):
 *  - tenant scope (site, organisation, branch) comes from the verified site and resolver, never from the client body;
 *  - an operation not declared SUPPORTED answers UNSUPPORTED with the declared reason (no silent no-op, no fake success);
 *  - mutating operations need an idempotency key; same key and same input returns the first result, same key with different input is refused;
 *  - client-supplied money fields are rejected: the client sends a `quoteId`, the adapter prices on the server;
 *  - every call carries the correlation id across channels.
 */
export const ADAPTER_CONTRACT_VERSION = 'v1';
export const OPERATIONS = ['PUBLIC_CATALOG', 'SERVICE_DETAIL', 'AVAILABLE_RESOURCES', 'QUOTE', 'REQUEST', 'CONFIRM', 'STATUS', 'CANCEL', 'FULFILLMENT', 'PAYMENT_REFERENCE', 'PORTAL_HANDOFF'] as const;
export type Operation = (typeof OPERATIONS)[number];
export const MUTATING: readonly Operation[] = ['REQUEST', 'CONFIRM', 'CANCEL', 'FULFILLMENT', 'PAYMENT_REFERENCE'];

export type Support = { support: 'SUPPORTED' } | { support: 'UNSUPPORTED'; reason: string } | { support: 'NOT_YET'; reason: string; lane: string };
export type OperationMap = Record<Operation, Support>;

export interface CallContext {
  siteId: string;
  organizationId: string;
  branchId: string | null;
  product: ProductKey;
  locale: string;
  /** Stable id across web, app, staff worklist, payment callback and notification. Created by the gateway when absent. */
  correlationId: string;
  /** Required for mutating operations. */
  idempotencyKey?: string;
  /** Opaque attribution: DIRECT for the provider site. Set by the gateway from the resolution, never from the body. */
  source: 'DIRECT' | 'MARKETPLACE';
  actor: { kind: 'GUEST' | 'PASSPORT' | 'DELEGATE'; subjectId?: string };
}

export interface Money { amountMinor: number; currency: string }
export interface Quote {
  quoteId: string;
  /** Server computed. mandatoryFees must be included in `total` and listed so the patient sees them before commitment. */
  total: Money; mandatoryFees: Array<{ code: string; amount: Money }>; durationMinutes: number | null;
  validUntil: string; estimate: boolean; cancellationTerms: string | null;
}
export interface RequestAck {
  requestId: string; correlationId: string;
  /** Always RECEIVED or UNDER_REVIEW or CONFIRMED as the product states it; the engine never upgrades it. */
  state: 'RECEIVED' | 'UNDER_REVIEW' | 'CONFIRMED';
  expectedResponse: string | null; paymentRequired: boolean; reservationExpiresAt: string | null;
}
export interface StatusView { requestId: string; request: string; payment: string; fulfillment: string; release: string; updatedAt: string }
export interface Handoff { url: string; expiresAt: string; /** Single use, bound to site, patient and branch; on a trusted Kiorly origin. */ audience: { siteId: string; branchId: string | null } }

export interface VerticalAdapter {
  readonly product: ProductKey;
  readonly contractVersion: typeof ADAPTER_CONTRACT_VERSION;
  readonly operations: OperationMap;
  catalog?(ctx: CallContext, q: { search?: string; category?: string; cursor?: string }): Promise<{ items: Array<Record<string, unknown>>; nextCursor: string | null }>;
  serviceDetail?(ctx: CallContext, ref: string): Promise<Record<string, unknown> | null>;
  resources?(ctx: CallContext, q: { serviceRef: string; from: string; to: string }): Promise<{ options: Array<Record<string, unknown>>; emptyReason: 'NONE' | 'NO_AVAILABILITY' | 'BRANCH_CLOSED' | 'SERVICE_PAUSED' }>;
  quote?(ctx: CallContext, input: { serviceRefs: string[]; resourceRef?: string }): Promise<Quote>;
  request?(ctx: CallContext, input: { quoteId: string; contact?: Record<string, string>; payload?: Record<string, unknown> }): Promise<RequestAck>;
  confirm?(ctx: CallContext, input: { requestId: string }): Promise<RequestAck>;
  status?(ctx: CallContext, requestId: string): Promise<StatusView | null>;
  cancel?(ctx: CallContext, input: { requestId: string; reason?: string }): Promise<StatusView>;
  fulfillment?(ctx: CallContext, input: { requestId: string; step: string }): Promise<StatusView>;
  paymentReference?(ctx: CallContext, input: { requestId: string }): Promise<{ reference: string; expiresAt: string; provider: string }>;
  portalHandoff?(ctx: CallContext, input: { requestId?: string }): Promise<Handoff>;
}

export class AdapterError extends Error {
  constructor(public readonly code: 'UNSUPPORTED' | 'NOT_YET' | 'IDEMPOTENCY_KEY_REQUIRED' | 'IDEMPOTENCY_MISMATCH' | 'CLIENT_PRICE_REJECTED' | 'SCOPE_MISMATCH' | 'ADAPTER_FAILED' | 'CONTRACT_VIOLATION' | 'NO_ADAPTER', message: string, public readonly detail?: Record<string, unknown>) { super(message); }
}

const MONEY_KEY = /^(price|amount|total|fee|fees|cost|discount|subtotal|tax|currency|unitprice|amountminor)$/i;
/** Reject money fields anywhere in client input (deep). The client names things by reference; the server prices them. */
export function rejectClientPrice(input: unknown, path = '$'): void {
  if (Array.isArray(input)) { input.forEach((v, i) => rejectClientPrice(v, `${path}[${i}]`)); return; }
  if (typeof input === 'object' && input !== null) for (const [k, v] of Object.entries(input)) { if (MONEY_KEY.test(k)) throw new AdapterError('CLIENT_PRICE_REJECTED', `client may not send ${k}`, { path: `${path}.${k}` }); rejectClientPrice(v, `${path}.${k}`); }
}

/** Idempotency store port: first writer wins; the value is the fingerprint of the input and the stored result. */
export interface IdempotencyStore {
  get(scope: string, key: string): Promise<{ fingerprint: string; result: unknown } | null>;
  /** Atomic insert-if-absent. Returns false when another caller stored first. */
  put(scope: string, key: string, rec: { fingerprint: string; result: unknown }): Promise<boolean>;
}
export class MemoryAdapterIdempotencyStore implements IdempotencyStore {
  private readonly m = new Map<string, { fingerprint: string; result: unknown }>();
  async get(scope: string, key: string) { return this.m.get(`${scope}|${key}`) ?? null; }
  async put(scope: string, key: string, rec: { fingerprint: string; result: unknown }) { const k = `${scope}|${key}`; if (this.m.has(k)) return false; this.m.set(k, rec); return true; }
}
const fingerprint = (op: string, input: unknown): string => createHash('sha256').update(op + '|' + JSON.stringify(input, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v))).digest('hex');

/** Validate the declaration and shape of an adapter at registration time. */
export function checkAdapterDeclaration(a: VerticalAdapter): string[] {
  const issues: string[] = [];
  if (a.contractVersion !== ADAPTER_CONTRACT_VERSION) issues.push('CONTRACT_VERSION');
  const impl: Record<Operation, keyof VerticalAdapter> = { PUBLIC_CATALOG: 'catalog', SERVICE_DETAIL: 'serviceDetail', AVAILABLE_RESOURCES: 'resources', QUOTE: 'quote', REQUEST: 'request', CONFIRM: 'confirm', STATUS: 'status', CANCEL: 'cancel', FULFILLMENT: 'fulfillment', PAYMENT_REFERENCE: 'paymentReference', PORTAL_HANDOFF: 'portalHandoff' };
  for (const op of OPERATIONS) {
    const d = a.operations?.[op];
    if (!d) { issues.push(`UNDECLARED:${op}`); continue; }
    const has = typeof a[impl[op]] === 'function';
    if (d.support === 'SUPPORTED' && !has) issues.push(`DECLARED_BUT_MISSING:${op}`);
    if (d.support !== 'SUPPORTED' && has) issues.push(`IMPLEMENTED_BUT_UNDECLARED:${op}`);
    if (d.support !== 'SUPPORTED' && !d.reason?.trim()) issues.push(`REASON_REQUIRED:${op}`);
  }
  if (a.operations.REQUEST?.support === 'SUPPORTED' && a.operations.QUOTE?.support !== 'SUPPORTED') issues.push('REQUEST_NEEDS_QUOTE');
  return issues;
}

/**
 * The only way the engine and renderer call an adapter. Binds scope from the verified site, applies idempotency and the client-price rule, and checks result shape.
 */
export class AdapterGateway {
  private readonly adapters = new Map<ProductKey, VerticalAdapter>();
  constructor(private readonly idem: IdempotencyStore = new MemoryAdapterIdempotencyStore(), private readonly newId: () => string = () => globalThis.crypto.randomUUID()) {}
  register(a: VerticalAdapter): void {
    const issues = checkAdapterDeclaration(a);
    if (issues.length) throw new AdapterError('CONTRACT_VIOLATION', `adapter ${a.product} violates contract`, { issues });
    if (this.adapters.has(a.product)) throw new AdapterError('CONTRACT_VIOLATION', `adapter ${a.product} registered twice`);
    this.adapters.set(a.product, a);
  }
  has(product: ProductKey): boolean { return this.adapters.has(product); }
  declared(product: ProductKey): OperationMap | null { return this.adapters.get(product)?.operations ?? null; }

  /** `scope` is what the server knows about the site; `ctx` fields the caller may influence are limited to locale, idempotency key, correlation id and actor. */
  async call<T>(scope: { siteId: string; organizationId: string; branchId: string | null; product: ProductKey; source: 'DIRECT' | 'MARKETPLACE' }, op: Operation, ctxIn: { locale: string; correlationId?: string; idempotencyKey?: string; actor: CallContext['actor'] }, input: unknown): Promise<T> {
    const a = this.adapters.get(scope.product);
    if (!a) throw new AdapterError('NO_ADAPTER', `no adapter for ${scope.product}`);
    const d = a.operations[op];
    if (d.support === 'UNSUPPORTED') throw new AdapterError('UNSUPPORTED', d.reason, { op });
    if (d.support === 'NOT_YET') throw new AdapterError('NOT_YET', d.reason, { op, lane: d.lane });
    rejectClientPrice(input);
    const ctx: CallContext = { ...scope, locale: ctxIn.locale, correlationId: ctxIn.correlationId ?? this.newId(), actor: ctxIn.actor, ...(ctxIn.idempotencyKey ? { idempotencyKey: ctxIn.idempotencyKey } : {}) };
    const fn = METHOD[op];
    const arg: unknown = op === 'SERVICE_DETAIL' ? (input as { ref: string }).ref : op === 'STATUS' ? (input as { requestId: string }).requestId : input;
    const run = () => (a[fn] as unknown as (c: CallContext, i: unknown) => Promise<T>).call(a, ctx, arg);
    let result: T;
    if (MUTATING.includes(op)) {
      if (!ctx.idempotencyKey) throw new AdapterError('IDEMPOTENCY_KEY_REQUIRED', `${op} needs an idempotency key`);
      const idScope = `${scope.siteId}|${op}`; const fp = fingerprint(op, input);
      const prior = await this.idem.get(idScope, ctx.idempotencyKey);
      if (prior) { if (prior.fingerprint !== fp) throw new AdapterError('IDEMPOTENCY_MISMATCH', 'key reused with different input'); return prior.result as T; }
      try { result = await run(); } catch (e) { if (e instanceof AdapterError) throw e; throw new AdapterError('ADAPTER_FAILED', e instanceof Error ? e.message : 'adapter failed'); }
      const won = await this.idem.put(idScope, ctx.idempotencyKey, { fingerprint: fp, result });
      if (!won) { const w = await this.idem.get(idScope, ctx.idempotencyKey); if (w && w.fingerprint === fp) return w.result as T; throw new AdapterError('IDEMPOTENCY_MISMATCH', 'key reused with different input'); }
    } else {
      try { result = await run(); } catch (e) { if (e instanceof AdapterError) throw e; throw new AdapterError('ADAPTER_FAILED', e instanceof Error ? e.message : 'adapter failed'); }
    }
    this.checkShape(op, result);
    return result;
  }
  private checkShape(op: Operation, r: unknown): void {
    if (op === 'QUOTE') {
      const q = r as Quote;
      if (!q?.quoteId || !q.validUntil || typeof q.total?.amountMinor !== 'number' || !q.total.currency) throw new AdapterError('CONTRACT_VIOLATION', 'quote must carry quoteId, total, validUntil');
      const feeSum = (q.mandatoryFees ?? []).reduce((s, f) => s + f.amount.amountMinor, 0);
      if (feeSum > q.total.amountMinor) throw new AdapterError('CONTRACT_VIOLATION', 'mandatory fees must be included in total');
    }
    if (op === 'REQUEST' || op === 'CONFIRM') { const a = r as RequestAck; if (!a?.requestId || !a.correlationId || !['RECEIVED', 'UNDER_REVIEW', 'CONFIRMED'].includes(a.state)) throw new AdapterError('CONTRACT_VIOLATION', 'request ack must carry requestId, correlationId and a typed state'); }
    if (op === 'PORTAL_HANDOFF') { const h = r as Handoff; let https = false; try { https = new URL(h.url).protocol === 'https:'; } catch { https = false; } if (!https || !h.expiresAt || !h.audience?.siteId) throw new AdapterError('CONTRACT_VIOLATION', 'handoff must be https with expiry and audience'); }
  }
}
const METHOD: Record<Operation, 'catalog' | 'serviceDetail' | 'resources' | 'quote' | 'request' | 'confirm' | 'status' | 'cancel' | 'fulfillment' | 'paymentReference' | 'portalHandoff'> = {
  PUBLIC_CATALOG: 'catalog', SERVICE_DETAIL: 'serviceDetail', AVAILABLE_RESOURCES: 'resources', QUOTE: 'quote', REQUEST: 'request', CONFIRM: 'confirm', STATUS: 'status', CANCEL: 'cancel', FULFILLMENT: 'fulfillment', PAYMENT_REFERENCE: 'paymentReference', PORTAL_HANDOFF: 'portalHandoff',
};
