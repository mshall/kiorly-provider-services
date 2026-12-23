import { ApiError } from '@kiorly/platform/common/errors';
import { parseLabRef } from '../provider-site-lab/provider-site-lab-public';
import type { ProductKey } from '../provider-sites/provider-sites-public';

/** Strict allowlists for anonymous input. A field that is not named here is refused: it can never reach an adapter. Pure. */
export const LOCALES = ['ar', 'en', 'fr', 'es'] as const;
export const CANCEL_REASONS = ['CHANGED_PLANS', 'BOOKED_ELSEWHERE', 'OTHER'] as const;

const bad = (field: string, code = 'INPUT_INVALID'): never => { throw new ApiError(400, code, 'The request is not valid', { field }); };
type Obj = Record<string, unknown>;

function object(v: unknown, field: string, keys: readonly string[]): Obj {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) return bad(field);
  for (const k of Object.keys(v)) if (!keys.includes(k)) return bad(field === 'body' ? k.slice(0, 40) : `${field}.${k.slice(0, 40)}`, 'FIELD_NOT_ALLOWED');
  return v as Obj;
}
function str(v: unknown, field: string, max: number, min = 1): string {
  if (typeof v !== 'string' || v.length < min || v.length > max || /[\u0000-\u001f<>]/.test(v)) return bad(field);
  return v;
}
const optStr = (o: Obj, k: string, max: number): Record<string, string> => (o[k] === undefined ? {} : { [k]: str(o[k], k, max) });
function int(v: unknown, field: string, min: number, max: number): number {
  return Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? (v as number) : bad(field);
}
const optInt = (o: Obj, k: string, max: number): Record<string, number> => (o[k] === undefined ? {} : { [k]: int(o[k], k, 1, max) });
function instant(v: unknown, field: string): string {
  const s = str(v, field, 40);
  return /^\d{4}-\d{2}-\d{2}(T[0-9:.]+(Z|[+-]\d{2}:\d{2})?)?$/.test(s) && !Number.isNaN(Date.parse(s)) ? s : bad(field);
}
const only = (product: ProductKey, p: ProductKey, keys: string[]): string[] => (product === p ? keys : []);

export interface Parsed<T> { locale: string | null; input: T }
function withLocale<T>(o: Obj, input: T): Parsed<T> {
  if (o.locale === undefined) return { locale: null, input };
  return (LOCALES as readonly unknown[]).includes(o.locale) ? { locale: o.locale as string, input } : bad('locale');
}

export function parseCatalog(body: unknown): Parsed<{ search?: string; category?: string; cursor?: string }> {
  const o = object(body, 'body', ['locale', 'search', 'category', 'cursor']);
  if (o.cursor !== undefined && !/^\d{1,5}$/.test(str(o.cursor, 'cursor', 5))) bad('cursor');
  return withLocale(o, { ...optStr(o, 'search', 80), ...optStr(o, 'category', 40), ...optStr(o, 'cursor', 5) });
}
export function parseDetail(body: unknown): Parsed<{ ref: string }> {
  const o = object(body, 'body', ['locale', 'ref']);
  return withLocale(o, { ref: str(o.ref, 'ref', 400) });
}
export function parseAvailability(product: ProductKey, body: unknown): Parsed<Obj> {
  const o = object(body, 'body', ['locale', 'serviceRef', 'from', 'to', ...only(product, 'NURSING', ['district']), ...only(product, 'RADIOLOGY', ['branchId'])]);
  const from = instant(o.from, 'from'); const to = instant(o.to, 'to');
  const span = Date.parse(to) - Date.parse(from);
  if (!(span > 0 && span <= 31 * 86_400_000)) bad('to', 'WINDOW_INVALID');
  return withLocale(o, { serviceRef: str(o.serviceRef, 'serviceRef', 400), from, to, ...optStr(o, 'district', 60), ...optStr(o, 'branchId', 80) });
}
export function parseQuote(product: ProductKey, body: unknown): Parsed<Obj> {
  const o = object(body, 'body', ['locale', 'serviceRefs', 'resourceRef', ...only(product, 'PHARMACY', ['lines', 'scheduledFor']), ...only(product, 'NURSING', ['district', 'visits', 'perWeek', 'durationMinutes']), ...only(product, 'RADIOLOGY', ['branchId'])]);
  const refs = o.serviceRefs === undefined && product === 'PHARMACY' ? [] : o.serviceRefs;
  if (!Array.isArray(refs) || refs.length > 20) return bad('serviceRefs');
  let lines: Array<{ ref: string; qty: number }> | undefined;
  if (o.lines !== undefined) {
    if (!Array.isArray(o.lines) || o.lines.length > 20) return bad('lines');
    lines = o.lines.map((l) => { const x = object(l, 'lines', ['ref', 'qty']); return { ref: str(x.ref, 'lines.ref', 400), qty: int(x.qty, 'lines.qty', 1, 99) }; });
  }
  if (!refs.length && !lines?.length) bad('serviceRefs');
  const resourceRef = o.resourceRef === undefined ? undefined : str(o.resourceRef, 'resourceRef', 600);
  if (product === 'LAB' && resourceRef) {
    const slot = parseLabRef(resourceRef);
    // Home collection needs a home address, which this anonymous surface does not collect.
    if (slot?.kind === 'SLOT' && slot.collectionType === 'HOME') throw new ApiError(409, 'HOME_COLLECTION_NOT_AVAILABLE_HERE', 'Home collection cannot be booked on this page');
  }
  return withLocale(o, {
    serviceRefs: refs.map((r) => str(r, 'serviceRefs', 400)), ...(resourceRef ? { resourceRef } : {}), ...(lines ? { lines } : {}),
    // Pickup only: delivery needs an address, which this surface does not collect.
    ...(product === 'PHARMACY' ? { fulfilment: { method: 'PICKUP', ...(o.scheduledFor === undefined ? {} : { scheduledFor: instant(o.scheduledFor, 'scheduledFor') }) } } : {}),
    ...optStr(o, 'district', 60), ...optStr(o, 'branchId', 80), ...optInt(o, 'visits', 60), ...optInt(o, 'perWeek', 7), ...optInt(o, 'durationMinutes', 720),
  });
}
export interface RequestInput { quoteId: string; contact: { name: string; phone: string }; payload: Obj }
export function parseRequest(product: ProductKey, body: unknown): Parsed<RequestInput> {
  const o = object(body, 'body', ['locale', 'quoteId', 'consent', 'contact', ...only(product, 'RADIOLOGY', ['slotRef', 'startsAt']), ...only(product, 'NURSING', ['careNeed', 'preferredFrom', 'preferredTo'])]);
  if (o.consent !== true) bad('consent', 'CONSENT_REQUIRED');
  const c = object(o.contact, 'contact', ['name', 'phone']);
  const name = str(c.name, 'contact.name', 80, 2).trim(); const phone = str(c.phone, 'contact.phone', 24, 7);
  if (name.length < 2) bad('contact.name');
  if (!/^\+?[0-9 ()-]+$/.test(phone) || phone.replace(/\D/g, '').length < 7) bad('contact.phone');
  const payload: Obj = { consent: true };
  if (product === 'RADIOLOGY') Object.assign(payload, { slotRef: str(o.slotRef, 'slotRef', 600), startsAt: instant(o.startsAt, 'startsAt') });
  if (product === 'NURSING') Object.assign(payload, { careNeed: str(o.careNeed, 'careNeed', 40), preferredFrom: instant(o.preferredFrom, 'preferredFrom'), preferredTo: instant(o.preferredTo, 'preferredTo') });
  return withLocale(o, { quoteId: str(o.quoteId, 'quoteId', 100), contact: { name, phone }, payload });
}
export function parseCancel(body: unknown): Parsed<{ reason?: string }> {
  const o = object(body, 'body', ['locale', 'reason']);
  if (o.reason !== undefined && !(CANCEL_REASONS as readonly unknown[]).includes(o.reason)) bad('reason');
  return withLocale(o, o.reason === undefined ? {} : { reason: o.reason as string });
}
export const parseRequestId = (v: unknown): string | null => (typeof v === 'string' && /^[A-Za-z0-9_-]{4,80}$/.test(v) ? v : null);
export const parseIdempotencyKey = (v: unknown): string => (typeof v === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(v) ? v : bad('Idempotency-Key', 'IDEMPOTENCY_KEY_REQUIRED'));
