import { createHash } from 'node:crypto';
import { badRequest } from '@kiorly/platform/common/errors';

/**
 * ADR-212 rule 2 (D-G): provider approval of material pricing or commercial-term changes. PURE rules (no I/O) so they are table-testable.
 * An offer changes a contract only through an ACCEPT decision; reject, expiry, withdrawal and silence all keep the accepted terms; nothing is retroactive.
 */
export const OFFER_FLAG = 'kiorly.commercial_offers';
export const MIN_NOTICE_DAYS = 30;
export const MAX_VALIDITY_DAYS = 90;
export const DAY_MS = 86_400_000;

export type OfferStatus = 'DRAFT' | 'SENT' | 'ACCEPTED' | 'REJECTED' | 'EXPIRED' | 'WITHDRAWN';
export type OfferKind = 'PRICE_CHANGE' | 'TERMS_CHANGE' | 'BASELINE';
export const TERMINAL: readonly OfferStatus[] = ['ACCEPTED', 'REJECTED', 'EXPIRED', 'WITHDRAWN'];
/** The only lawful moves (mirrored by the DB trigger `commercial_offer_guard`). */
export const TRANSITIONS: Record<OfferStatus, readonly OfferStatus[]> = {
  DRAFT: ['SENT', 'WITHDRAWN'],
  SENT: ['ACCEPTED', 'REJECTED', 'EXPIRED', 'WITHDRAWN'],
  ACCEPTED: [], REJECTED: [], EXPIRED: [], WITHDRAWN: [],
};
export const canMove = (from: OfferStatus, to: OfferStatus) => TRANSITIONS[from].includes(to);

export interface PriceChange { planRef: string; marketCode: string; interval: 'MONTHLY' | 'ANNUAL'; currency: string; amount: string; previousAmount?: string }
export interface RenewalConditions { autoRenews: boolean; cancelNoticeDays: number; priceLockMonths?: number }
export interface OfferTerms { priceChange?: PriceChange; changes?: Array<{ term: string; from?: string; to: string }>; renewalConditions: RenewalConditions }
export interface OfferInput { contractRef: string; kind: 'PRICE_CHANGE' | 'TERMS_CHANGE'; counterpartySub: string; terms: OfferTerms; effectiveFrom: Date; renewalDate: Date | null; expiresAt: Date }

const str = (v: unknown, name: string, min = 1, max = 200): string => {
  if (typeof v !== 'string' || v.trim().length < min || v.length > max) throw badRequest('INVALID_OFFER', `${name} is required (${min}-${max} characters)`);
  return v.trim();
};
const date = (v: unknown, name: string): Date => {
  const d = typeof v === 'string' ? new Date(v) : null;
  if (!d || Number.isNaN(d.getTime()) || !/^\d{4}-\d{2}-\d{2}T/.test(v as string)) throw badRequest('INVALID_OFFER', `${name} must be an ISO date-time with an explicit offset`);
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(v as string)) throw badRequest('INVALID_OFFER', `${name} must carry a time-zone offset (Z or +hh:mm)`);
  return d;
};
const money = (v: unknown, name: string): string => {
  if (typeof v !== 'string' || !/^(0|[1-9]\d{0,11})(\.\d{1,2})?$/.test(v) || Number(v) <= 0) throw badRequest('INVALID_OFFER', `${name} must be a positive decimal text with at most 2 decimals`);
  return v;
};

/** Validates and normalises a create body. Dates are never defaulted: an offer without an effective date and an expiry is refused. */
export function parseOfferInput(b: any): OfferInput {
  if (!b || typeof b !== 'object') throw badRequest('INVALID_OFFER', 'A body is required');
  const kind = b.kind === 'TERMS_CHANGE' ? 'TERMS_CHANGE' : b.kind === 'PRICE_CHANGE' ? 'PRICE_CHANGE' : null;
  if (!kind) throw badRequest('INVALID_OFFER', 'kind must be PRICE_CHANGE or TERMS_CHANGE');
  const t = b.terms;
  if (!t || typeof t !== 'object') throw badRequest('INVALID_OFFER', 'terms are required');
  const rc = t.renewalConditions;
  if (!rc || typeof rc.autoRenews !== 'boolean' || !Number.isInteger(rc.cancelNoticeDays) || rc.cancelNoticeDays < 0 || rc.cancelNoticeDays > 365) throw badRequest('INVALID_OFFER', 'renewalConditions need autoRenews and cancelNoticeDays (0-365)');
  const terms: OfferTerms = { renewalConditions: { autoRenews: rc.autoRenews, cancelNoticeDays: rc.cancelNoticeDays, ...(rc.priceLockMonths !== undefined ? { priceLockMonths: Number.isInteger(rc.priceLockMonths) && rc.priceLockMonths >= 0 && rc.priceLockMonths <= 60 ? rc.priceLockMonths : (() => { throw badRequest('INVALID_OFFER', 'priceLockMonths must be 0-60'); })() } : {}) } };
  if (kind === 'PRICE_CHANGE') {
    const p = t.priceChange;
    if (!p || typeof p !== 'object') throw badRequest('INVALID_OFFER', 'a PRICE_CHANGE needs terms.priceChange');
    if (p.interval !== 'MONTHLY' && p.interval !== 'ANNUAL') throw badRequest('INVALID_OFFER', 'interval must be MONTHLY or ANNUAL');
    if (typeof p.currency !== 'string' || !/^[A-Z]{3}$/.test(p.currency)) throw badRequest('INVALID_OFFER', 'currency must be an ISO 4217 code');
    terms.priceChange = { planRef: str(p.planRef, 'planRef', 1, 64), marketCode: str(p.marketCode, 'marketCode', 2, 8).toUpperCase(), interval: p.interval, currency: p.currency, amount: money(p.amount, 'amount'), ...(p.previousAmount !== undefined ? { previousAmount: money(p.previousAmount, 'previousAmount') } : {}) };
  } else {
    if (!Array.isArray(t.changes) || t.changes.length < 1 || t.changes.length > 50) throw badRequest('INVALID_OFFER', 'a TERMS_CHANGE needs 1-50 changes');
    terms.changes = t.changes.map((c: any) => ({ term: str(c?.term, 'change.term', 1, 100), ...(c?.from !== undefined ? { from: str(c.from, 'change.from', 0, 500) } : {}), to: str(c?.to, 'change.to', 1, 500) }));
  }
  return { contractRef: str(b.contractRef, 'contractRef', 3, 100), kind, counterpartySub: str(b.counterpartySub, 'counterpartySub', 1, 200), terms, effectiveFrom: date(b.effectiveFrom, 'effectiveFrom'), renewalDate: b.renewalDate == null ? null : date(b.renewalDate, 'renewalDate'), expiresAt: date(b.expiresAt, 'expiresAt') };
}

/** Canonical JSON (sorted keys) so a hash never depends on key order. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const hashTerms = (kind: string, effectiveFrom: Date, renewalDate: Date | null, terms: OfferTerms) => sha256(canonical({ kind, effectiveFrom: effectiveFrom.toISOString(), renewalDate: renewalDate?.toISOString() ?? null, terms }));
export const requestHash = (payload: unknown) => sha256(canonical(payload));

/** Send-time rules: enough notice, an expiry that is after sending and not absurdly long, and the change not before the provider can see it. */
export function checkSendable(o: { effectiveFrom: Date; expiresAt: Date | null; renewalDate: Date | null }, now: Date): void {
  if (!o.expiresAt) throw badRequest('OFFER_NEEDS_EXPIRY', 'An offer needs an expiry date');
  if (o.expiresAt.getTime() <= now.getTime()) throw badRequest('OFFER_EXPIRY_IN_PAST', 'The expiry date has passed');
  if (o.expiresAt.getTime() - now.getTime() > MAX_VALIDITY_DAYS * DAY_MS) throw badRequest('OFFER_EXPIRY_TOO_LONG', `An offer is open for at most ${MAX_VALIDITY_DAYS} days`);
  if (o.effectiveFrom.getTime() < now.getTime() + MIN_NOTICE_DAYS * DAY_MS) throw badRequest('OFFER_NOTICE_TOO_SHORT', `A change takes effect at least ${MIN_NOTICE_DAYS} days after it is sent`);
  if (o.effectiveFrom.getTime() < o.expiresAt.getTime()) throw badRequest('OFFER_EFFECTIVE_BEFORE_EXPIRY', 'A change cannot take effect before the offer can no longer be accepted');
}

/** True when the change would apply before the contract renews: it then needs the explicit acceptance on top of the notice (it always does; the flag is shown to the provider). */
export const isEarlyApplication = (o: { effectiveFrom: Date; renewalDate: Date | null }) => !!o.renewalDate && o.effectiveFrom.getTime() < o.renewalDate.getTime();

export const evidenceHash = (e: { offerId: string; version: number; termsHash: string; decision: string; decidedBy: string; channel: string; sessionHash: string | null; decidedAt: Date }) =>
  sha256(canonical({ ...e, decidedAt: e.decidedAt.toISOString() }));

export interface InForceOffer { id: string; version: number; status: OfferStatus; effectiveFrom: Date; terms: unknown }
/**
 * The terms that bind a contract at `at`: the highest-version ACCEPTED offer whose effective date has come. A SENT, REJECTED, EXPIRED or WITHDRAWN offer NEVER applies,
 * so an unapproved charge cannot be imposed and a rejection keeps the old terms. Returns null when nothing was ever accepted (the caller must not invent terms).
 */
export function termsInForce<T extends InForceOffer>(offers: readonly T[], at: Date): T | null {
  const live = offers.filter((o) => o.status === 'ACCEPTED' && o.effectiveFrom.getTime() <= at.getTime());
  if (!live.length) return null;
  // The highest version wins, never the latest effective date: an older accepted version must not re-emerge when its own (later) start date arrives after a newer version took over.
  return live.reduce((a, b) => (b.version > a.version ? b : a));
}

/** An offer past its expiry that nobody decided is EXPIRED; the old terms stay. */
export const isExpired = (o: { status: string; expiresAt: Date | null }, now: Date) => o.status === 'SENT' && !!o.expiresAt && o.expiresAt.getTime() <= now.getTime();

export const MAX_EXCEPTION_HOURS = 72;
export function checkException(b: { reason?: unknown; evidenceRef?: unknown; expiresAt?: unknown }, now: Date): { reason: string; evidenceRef: string; expiresAt: Date } {
  const reason = str(b.reason, 'reason', 20, 1000); const evidenceRef = str(b.evidenceRef, 'evidenceRef', 3, 300); const expiresAt = date(b.expiresAt, 'expiresAt');
  if (expiresAt.getTime() <= now.getTime()) throw badRequest('EXCEPTION_EXPIRY_IN_PAST', 'The exception must expire in the future');
  if (expiresAt.getTime() - now.getTime() > MAX_EXCEPTION_HOURS * 3_600_000) throw badRequest('EXCEPTION_TOO_LONG', `An exception lasts at most ${MAX_EXCEPTION_HOURS} hours`);
  return { reason, evidenceRef, expiresAt };
}
